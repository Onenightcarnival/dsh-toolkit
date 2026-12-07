/**
 * Tasks the live model hands to the session's agent. A task is one queued
 * prompt in the live chat session; its turn is followed through session events
 * and its last assistant text becomes the result.
 */
import { randomUUID } from 'node:crypto'
import type { LiveTask, LiveTaskState } from './protocol.ts'

/** A rejected task request. */
export class TaskError extends Error {
  readonly reason: 'busy' | 'unknown' | 'unavailable'

  constructor(reason: 'busy' | 'unknown' | 'unavailable', message: string) {
    super(message)
    this.name = 'TaskError'
    this.reason = reason
  }
}

/** A durable session event, reduced to the fields a task reads. */
export interface TaskEvent {
  readonly type: string
  readonly data?: unknown
}

/** Model the session runs a task on. */
export interface TaskModel {
  readonly provider: string
  readonly model: string
}

export interface TaskRunnerDeps {
  /** Queue a user prompt in the session under a request id. */
  prompt(sessionId: string, requestId: string, text: string): Promise<void>
  /** Cancel the session's running turn. */
  cancel(sessionId: string): void
  /** Select the session's model. */
  selectModel(sessionId: string, model: TaskModel): Promise<void>
  now(): number
}

/** Longest result text handed back to the live model, in characters. */
export const MAX_RESULT_CHARS = 6000
/** Settled tasks kept for later status reads. */
const MAX_SETTLED = 50

interface Entry {
  task: LiveTask
  readonly requestId: string
  /** Turn that claimed the prompt; undefined until its user message is seen. */
  turn?: number
  waiters: Array<() => void>
}

function clip(text: string): string {
  return text.length <= MAX_RESULT_CHARS ? text : `${text.slice(0, MAX_RESULT_CHARS)}…`
}

/** Text blocks of an assistant message event's data. */
function assistantText(data: unknown): string {
  const content = (data as { message?: { content?: unknown } } | undefined)?.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((block: unknown) => {
      const { type, text } = block as { type?: unknown; text?: unknown }
      return type === 'text' && typeof text === 'string' ? text : ''
    })
    .filter(text => text !== '')
    .join('\n')
}

export class TaskRunner {
  private readonly deps: TaskRunnerDeps
  private readonly entries = new Map<string, Entry>()
  /** Running task id per session. */
  private readonly running = new Map<string, string>()
  /** Latest opened turn per session. */
  private readonly openTurn = new Map<string, number>()

  constructor(deps: TaskRunnerDeps) {
    this.deps = deps
  }

  /**
   * Start a task in a session.
   * @param sessionId - live chat session.
   * @param instruction - what the agent should do, in natural language.
   * @param model - model to select before the prompt; undefined keeps the session's model.
   * @returns the running task.
   * @throws TaskError `busy` while the session already runs a task.
   */
  async start(sessionId: string, instruction: string, model?: TaskModel): Promise<LiveTask> {
    if (this.running.has(sessionId)) throw new TaskError('busy', 'a task is already running in this session')
    const entry: Entry = {
      task: { id: randomUUID(), session: sessionId, instruction, state: 'running', output: '', startedAt: this.deps.now() },
      requestId: randomUUID(),
      waiters: [],
    }
    this.entries.set(entry.task.id, entry)
    this.running.set(sessionId, entry.task.id)
    try {
      if (model !== undefined) await this.deps.selectModel(sessionId, model)
      await this.deps.prompt(sessionId, entry.requestId, instruction)
    } catch (error) {
      this.settle(entry, 'failed', error instanceof Error ? error.message : String(error))
    }
    return entry.task
  }

  /**
   * Read a task.
   * @param id - task id.
   * @returns the task's current snapshot.
   * @throws TaskError `unknown` for an id that was never issued or has been dropped.
   */
  get(id: unknown): LiveTask {
    const entry = typeof id === 'string' ? this.entries.get(id) : undefined
    if (entry === undefined) throw new TaskError('unknown', 'unknown task')
    return entry.task
  }

  /** The task a session is running, if any. */
  runningIn(sessionId: string): LiveTask | undefined {
    const id = this.running.get(sessionId)
    return id === undefined ? undefined : this.entries.get(id)?.task
  }

  /**
   * Wait for a task to settle.
   * @param id - task id.
   * @param timeoutMs - longest wait.
   * @param sleep - resolves after a delay; the returned function cancels it.
   * @returns the task once it settled, or its running snapshot at the timeout.
   */
  async wait(id: unknown, timeoutMs: number, sleep: (ms: number, wake: () => void) => () => void): Promise<LiveTask> {
    const task = this.get(id)
    if (task.state !== 'running') return task
    const entry = this.entries.get(task.id) as Entry
    await new Promise<void>((resolve) => {
      let cancel = (): void => undefined
      const wake = (): void => {
        cancel()
        entry.waiters = entry.waiters.filter(waiter => waiter !== wake)
        resolve()
      }
      cancel = sleep(timeoutMs, wake)
      entry.waiters.push(wake)
    })
    return entry.task
  }

  /**
   * Cancel a running task: the session's turn is cancelled and the task settles when the turn ends.
   * @param id - task id.
   * @returns the task's snapshot at the time of the request.
   */
  cancel(id: unknown): LiveTask {
    const task = this.get(id)
    if (task.state === 'running') this.deps.cancel(task.session)
    return task
  }

  /**
   * Feed one durable event of a session.
   * @param sessionId - session the event belongs to.
   * @param event - the event.
   */
  onEvent(sessionId: string, event: TaskEvent): void {
    const data = (event.data ?? {}) as { turn?: unknown; reason?: { kind?: unknown; error?: { message?: unknown } }; source?: { rpcId?: unknown } }
    if (event.type === 'turn/start' && typeof data.turn === 'number') this.openTurn.set(sessionId, data.turn)
    const id = this.running.get(sessionId)
    const entry = id === undefined ? undefined : this.entries.get(id)
    if (entry === undefined) return
    if (event.type === 'user/message') {
      if (data.source?.rpcId === entry.requestId) entry.turn = this.openTurn.get(sessionId)
      return
    }
    if (entry.turn === undefined || data.turn !== entry.turn) return
    if (event.type === 'assistant/message') {
      const text = assistantText(event.data)
      if (text !== '') entry.task = { ...entry.task, output: clip(text) }
    } else if (event.type === 'turn/end') {
      const kind = data.reason?.kind
      if (kind === 'aborted') this.settle(entry, 'cancelled')
      else if (kind === 'error') this.settle(entry, 'failed', typeof data.reason?.error?.message === 'string' ? data.reason.error.message : 'the turn failed')
      else if (kind === 'blocked') this.settle(entry, 'failed', 'the turn was blocked')
      else this.settle(entry, 'done')
    }
  }

  private settle(entry: Entry, state: Exclude<LiveTaskState, 'running'>, error?: string): void {
    entry.task = { ...entry.task, state, endedAt: this.deps.now(), ...(error === undefined ? {} : { error }) }
    if (this.running.get(entry.task.session) === entry.task.id) this.running.delete(entry.task.session)
    for (const wake of entry.waiters.splice(0)) wake()
    const settled = [...this.entries.values()].filter(other => other.task.state !== 'running')
    for (const old of settled.slice(0, Math.max(0, settled.length - MAX_SETTLED))) this.entries.delete(old.task.id)
  }
}
