/**
 * Work of live chat sessions: what each session's agent is doing, read from
 * the session itself, and the commands a call has over it. Every change is an
 * event in the session's sequence.
 *
 * A stop cancels the turn, drops the queued inputs and kills the session's
 * background jobs, repeats that while anything is left, and is reported as
 * done only once the session shows no running turn, no queued input and no
 * running job. A killed job's completion notice opens a turn on its idle
 * owner; a turn that opens right after a confirmed stop is cancelled too.
 */
import type { WorkEvent, WorkEventKind, WorkOutcome, WorkPhase, WorkSnapshot } from './protocol.ts'

/** A command the session did not take. */
export class WorkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkError'
  }
}

/** One read of a session's live state. */
export interface SessionReading {
  /** A turn runs. */
  readonly running: boolean
  /** Inputs waiting for a turn or a step. */
  readonly queued: number
  /** Kinds of on-screen requests the turn waits for. */
  readonly pending: readonly string[]
  /** Background jobs of the session that have not settled. */
  readonly jobs: number
}

/** A durable session event, reduced to the fields work reads. */
export interface SessionEvent {
  readonly type: string
  readonly data?: unknown
}

/** Model a task runs on. */
export interface WorkModel {
  readonly provider: string
  readonly model: string
}

export interface WorkDeps {
  /** Read the session's live state. */
  read(sessionId: string): Promise<SessionReading>
  /** Hand a user input to the session: `queue` for a turn of its own, `steer` for the running turn. */
  prompt(sessionId: string, requestId: string, text: string, mode: 'queue' | 'steer'): Promise<void>
  /** Cancel the running turn, drop the queued inputs and kill the session's background jobs. */
  cancel(sessionId: string): Promise<void>
  /** Select the session's model. */
  selectModel(sessionId: string, model: WorkModel): Promise<void>
  /** Current Unix milliseconds. */
  now(): number
  /** Run a callback after a delay; the returned function cancels it. */
  later(ms: number, run: () => void): () => void
  /** A new request id. */
  id(): string
}

/** Interval of the state reads while work runs. */
export const POLL_MS = 1000
/** Interval of the state reads while a stop is unconfirmed. */
export const STOP_POLL_MS = 250
/** Interval at which an unconfirmed stop sends its cancellation again. */
export const STOP_RETRY_MS = 1000
/** Time after a stop request at which the stop counts as failed. */
export const STOP_GIVE_UP_MS = 10_000
/** Time after a confirmed stop during which a turn that opens by itself is cancelled. */
export const STOP_AFTERMATH_MS = 3000
/** Delay between a turn's end and the read that decides whether the work is over. */
const SETTLE_DELAY_MS = 100
/** Events kept per session. */
const MAX_EVENTS = 200
/** Sessions kept; idle ones without a reader are dropped first. */
const MAX_SESSIONS = 50
/** Longest result text, in characters. */
export const MAX_RESULT_CHARS = 4000
/** Longest progress text, in characters. */
export const MAX_PROGRESS_CHARS = 400

interface Ending {
  readonly kind: 'done' | 'failed' | 'stopped'
  readonly text: string
}

interface Entry {
  phase: WorkPhase
  instruction: string
  progress: string
  /** Latest assistant text of the current work. */
  output: string
  /** How the latest turn ended; cleared when a turn starts. */
  ending: Ending | undefined
  result: WorkSnapshot['result']
  events: WorkEvent[]
  seq: number
  readonly waiters: Set<() => void>
  /** Cancels the scheduled state read. */
  timer: (() => void) | undefined
  /** Inputs being handed to the session; the work is not judged over meanwhile. */
  submitting: number
  /** Background jobs at the latest state read. */
  jobs: number
  /** Unix milliseconds of the stop request. */
  stopAt: number
  /** Unix milliseconds of the latest cancellation of the stop. */
  cancelAt: number
  /** The stop met a background job; its confirmation needs two quiet reads in a row. */
  stopJobs: boolean
  quietReads: number
  /** Unix milliseconds until which a turn that opens by itself is cancelled. */
  guardUntil: number
  reading: Promise<void> | undefined
  touched: number
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Text of an assistant message event and the names of the tools it calls. */
function assistantSummary(data: unknown): { text: string; tools: string } {
  const content = (data as { message?: { content?: unknown } } | undefined)?.message?.content
  const texts: string[] = []
  const tools: string[] = []
  for (const block of Array.isArray(content) ? content as unknown[] : []) {
    const { type, text, name } = block as { type?: unknown; text?: unknown; name?: unknown }
    if (type === 'text' && typeof text === 'string' && text.trim() !== '') texts.push(text)
    else if (type === 'tool-call' && typeof name === 'string') tools.push(name)
  }
  return { text: texts.join('\n'), tools: tools.join(', ') }
}

function endingOf(data: unknown): Ending {
  const end = (data as { reason?: { kind?: unknown; error?: { message?: unknown } } } | undefined)?.reason
  switch (end?.kind) {
    case 'error': return { kind: 'failed', text: typeof end.error?.message === 'string' ? end.error.message : 'the turn failed' }
    case 'blocked': return { kind: 'failed', text: 'the turn was blocked' }
    case 'aborted':
    case 'interrupted':
    case 'forked': return { kind: 'stopped', text: '' }
    default: return { kind: 'done', text: '' }
  }
}

export class WorkTracker {
  private readonly deps: WorkDeps
  private readonly entries = new Map<string, Entry>()
  private disposed = false

  constructor(deps: WorkDeps) {
    this.deps = deps
  }

  /**
   * Read a session's work, waiting for an event the caller has not seen.
   * @param sessionId - session.
   * @param after - `seq` of the latest event the caller holds; 0 for none.
   * @param waitMs - longest wait for a newer event; 0 returns at once, after a fresh state read.
   * @returns the snapshot and the events after `after`.
   */
  async wait(sessionId: string, after: number, waitMs: number): Promise<{ work: WorkSnapshot; events: WorkEvent[] }> {
    const entry = waitMs === 0 ? await this.refresh(sessionId) : await this.track(sessionId)
    // A sequence position from an earlier host process restarts the read.
    const from = after > entry.seq ? 0 : after
    if (waitMs > 0 && entry.seq <= from && !this.disposed) {
      await new Promise<void>((resolve) => {
        let cancel = (): void => undefined
        const wake = (): void => {
          cancel()
          entry.waiters.delete(wake)
          resolve()
        }
        cancel = this.deps.later(waitMs, wake)
        entry.waiters.add(wake)
      })
    }
    return { work: this.snapshot(entry), events: entry.events.filter(event => event.seq > from) }
  }

  /**
   * Give the session an instruction: new work when it is idle, otherwise part of the running work.
   * @param sessionId - session.
   * @param instruction - what the agent should do.
   * @param model - model selected before new work; undefined keeps the session's model.
   * @returns `started`, `merged`, or `stopping` / `stuck` when a stop is unconfirmed and nothing is taken.
   */
  async start(sessionId: string, instruction: string, model?: WorkModel): Promise<{ outcome: WorkOutcome; work: WorkSnapshot }> {
    const entry = await this.refresh(sessionId)
    if (entry.phase === 'stopping' || entry.phase === 'stuck') return { outcome: entry.phase, work: this.snapshot(entry) }
    if (entry.phase !== 'idle') return { outcome: await this.merge(sessionId, entry, instruction), work: this.snapshot(entry) }
    entry.phase = 'running'
    entry.instruction = instruction
    entry.progress = ''
    entry.output = ''
    entry.ending = undefined
    entry.result = undefined
    this.emit(entry, 'started', instruction)
    entry.submitting += 1
    try {
      if (model !== undefined) await this.deps.selectModel(sessionId, model)
      await this.deps.prompt(sessionId, this.deps.id(), instruction, 'queue')
    } catch (error) {
      entry.ending = { kind: 'failed', text: reason(error) }
    } finally {
      entry.submitting -= 1
    }
    if (entry.ending?.kind === 'failed') this.settle(entry)
    else this.schedule(sessionId, entry, POLL_MS)
    return { outcome: 'started', work: this.snapshot(entry) }
  }

  /**
   * Add an instruction to the running work.
   * @param sessionId - session.
   * @param instruction - what to add.
   * @returns `merged`, `none` when nothing runs, or `stopping` / `stuck` when a stop is unconfirmed.
   */
  async add(sessionId: string, instruction: string): Promise<{ outcome: WorkOutcome; work: WorkSnapshot }> {
    const entry = await this.refresh(sessionId)
    if (entry.phase === 'idle') return { outcome: 'none', work: this.snapshot(entry) }
    if (entry.phase === 'stopping' || entry.phase === 'stuck') return { outcome: entry.phase, work: this.snapshot(entry) }
    return { outcome: await this.merge(sessionId, entry, instruction), work: this.snapshot(entry) }
  }

  /**
   * Stop the session's work: cancel the turn, drop queued inputs, kill background jobs, and confirm against the session.
   * The cancellation is sent again every {@link STOP_RETRY_MS}; without confirmation by {@link STOP_GIVE_UP_MS} the work is `stuck`.
   * @param sessionId - session.
   * @returns `none` when nothing runs, else `stopping`; the snapshot is already `idle` when the stop was confirmed at once.
   */
  async stop(sessionId: string): Promise<{ outcome: WorkOutcome; work: WorkSnapshot }> {
    const entry = await this.refresh(sessionId)
    if (entry.phase === 'idle' && entry.jobs === 0) return { outcome: 'none', work: this.snapshot(entry) }
    if (entry.phase !== 'stopping') {
      entry.phase = 'stopping'
      entry.stopAt = this.deps.now()
      entry.stopJobs = false
      entry.quietReads = 0
      this.emit(entry, 'stopping')
    }
    if (entry.jobs > 0) entry.stopJobs = true
    entry.cancelAt = this.deps.now()
    await this.deps.cancel(sessionId).catch(() => undefined)
    await this.read(sessionId, entry)
    return { outcome: 'stopping', work: this.snapshot(entry) }
  }

  /**
   * Feed one durable event of a session; events of sessions nobody reads are ignored.
   * @param sessionId - session the event belongs to.
   * @param event - the event.
   */
  onEvent(sessionId: string, event: SessionEvent): void {
    const entry = this.entries.get(sessionId)
    if (entry === undefined) return
    if (event.type === 'turn/start') {
      entry.ending = undefined
      if (entry.phase === 'idle' && entry.submitting === 0 && !this.guard(sessionId, entry)) this.begin(sessionId, entry)
    } else if (event.type === 'assistant/message') {
      if (entry.phase === 'idle' || (event.data as { interrupted?: unknown } | undefined)?.interrupted === true) return
      const { text, tools } = assistantSummary(event.data)
      if (text !== '') entry.output = clip(text, MAX_RESULT_CHARS)
      // A message without a tool call ends the turn: its text is the result, not progress.
      if (tools === '') return
      const progress = clip(text === '' ? tools : text, MAX_PROGRESS_CHARS)
      entry.progress = progress
      this.emit(entry, 'progress', progress)
    } else if (event.type === 'turn/end') {
      entry.ending = endingOf(event.data)
      if (entry.phase !== 'idle') this.schedule(sessionId, entry, SETTLE_DELAY_MS)
    }
  }

  /** Release every timer and held read. */
  dispose(): void {
    this.disposed = true
    for (const entry of this.entries.values()) {
      entry.timer?.()
      entry.timer = undefined
      for (const wake of [...entry.waiters]) wake()
    }
  }

  private snapshot(entry: Entry): WorkSnapshot {
    return {
      phase: entry.phase,
      instruction: entry.instruction,
      progress: entry.progress,
      ...(entry.result === undefined ? {} : { result: entry.result }),
      jobs: entry.jobs,
      seq: entry.seq,
    }
  }

  /** The session's entry, created from a state read on first use. */
  private async track(sessionId: string): Promise<Entry> {
    let entry = this.entries.get(sessionId)
    if (entry === undefined) {
      entry = {
        phase: 'idle', instruction: '', progress: '', output: '', ending: undefined, result: undefined, events: [], seq: 0,
        waiters: new Set(), timer: undefined, submitting: 0, jobs: 0, stopAt: 0, cancelAt: 0, stopJobs: false, quietReads: 0, guardUntil: 0,
        reading: undefined, touched: this.deps.now(),
      }
      this.entries.set(sessionId, entry)
      this.evict()
      await this.read(sessionId, entry)
    }
    entry.touched = this.deps.now()
    return entry
  }

  /** The session's entry after a fresh state read. */
  private async refresh(sessionId: string): Promise<Entry> {
    const known = this.entries.has(sessionId)
    const entry = await this.track(sessionId)
    if (known) await this.read(sessionId, entry)
    return entry
  }

  private evict(): void {
    if (this.entries.size <= MAX_SESSIONS) return
    const idle = [...this.entries].filter(([, entry]) => entry.phase === 'idle' && entry.waiters.size === 0 && entry.submitting === 0)
    idle.sort(([, a], [, b]) => a.touched - b.touched)
    for (const [sessionId] of idle.slice(0, this.entries.size - MAX_SESSIONS)) this.entries.delete(sessionId)
  }

  private emit(entry: Entry, kind: WorkEventKind, text?: string): void {
    entry.seq += 1
    entry.events.push({ seq: entry.seq, kind, time: this.deps.now(), ...(text === undefined || text === '' ? {} : { text }) })
    if (entry.events.length > MAX_EVENTS) entry.events.splice(0, entry.events.length - MAX_EVENTS)
    for (const wake of [...entry.waiters]) wake()
  }

  /**
   * Cancel a turn that opened by itself right after a confirmed stop.
   * @returns whether the turn was taken as the stop's aftermath.
   */
  private guard(sessionId: string, entry: Entry): boolean {
    if (this.deps.now() >= entry.guardUntil) return false
    void this.deps.cancel(sessionId).catch(() => undefined)
    this.schedule(sessionId, entry, STOP_POLL_MS)
    return true
  }

  /** Work that began outside a call's command. */
  private begin(sessionId: string, entry: Entry): void {
    entry.phase = 'running'
    entry.instruction = ''
    entry.progress = ''
    entry.output = ''
    entry.result = undefined
    this.emit(entry, 'started')
    this.schedule(sessionId, entry, POLL_MS)
  }

  private async merge(sessionId: string, entry: Entry, instruction: string): Promise<WorkOutcome> {
    entry.submitting += 1
    try {
      await this.deps.prompt(sessionId, this.deps.id(), instruction, 'steer')
    } catch (error) {
      throw new WorkError(reason(error))
    } finally {
      entry.submitting -= 1
    }
    entry.instruction = entry.instruction === '' ? instruction : `${entry.instruction}\n${instruction}`
    this.emit(entry, 'merged', instruction)
    return 'merged'
  }

  /** The work is over: record how it ended and return to `idle`. */
  private settle(entry: Entry): void {
    const stopRequested = entry.phase === 'stopping' || entry.phase === 'stuck'
    const ending = entry.ending ?? { kind: stopRequested ? 'stopped' : 'done', text: '' }
    if (stopRequested && entry.stopJobs) entry.guardUntil = this.deps.now() + STOP_AFTERMATH_MS
    const text = ending.kind === 'done' ? entry.output : ending.text
    entry.timer?.()
    entry.timer = undefined
    entry.phase = 'idle'
    entry.progress = ''
    entry.output = ''
    entry.ending = undefined
    entry.result = { kind: ending.kind, text, time: this.deps.now() }
    this.emit(entry, ending.kind, text)
  }

  private schedule(sessionId: string, entry: Entry, ms: number): void {
    if (this.disposed) return
    entry.timer?.()
    entry.timer = this.deps.later(ms, () => {
      entry.timer = undefined
      void this.read(sessionId, entry)
    })
  }

  /** Read the session's state once and bring the entry in line with it; concurrent calls share one read. */
  private async read(sessionId: string, entry: Entry): Promise<void> {
    entry.reading ??= this.reconcile(sessionId, entry).finally(() => { entry.reading = undefined })
    await entry.reading
  }

  private async reconcile(sessionId: string, entry: Entry): Promise<void> {
    const reading = await this.deps.read(sessionId).catch(() => undefined)
    if (this.disposed) return
    if (reading !== undefined) this.apply(sessionId, entry, reading)
    if (entry.phase !== 'idle') this.schedule(sessionId, entry, entry.phase === 'stopping' ? STOP_POLL_MS : POLL_MS)
    else if (this.deps.now() < entry.guardUntil && entry.timer === undefined) this.schedule(sessionId, entry, STOP_POLL_MS)
  }

  private apply(sessionId: string, entry: Entry, reading: SessionReading): void {
    const active = reading.running || reading.queued > 0
    entry.jobs = reading.jobs
    if (entry.phase === 'idle') {
      if (active && entry.submitting === 0 && !this.guard(sessionId, entry)) this.begin(sessionId, entry)
      return
    }
    if (entry.phase === 'stopping') {
      this.confirmStop(sessionId, entry, active)
      return
    }
    if (!active) {
      if (entry.submitting === 0) this.settle(entry)
    } else if (entry.phase === 'running' && reading.pending.length > 0) {
      entry.phase = 'waiting'
      this.emit(entry, 'waiting', reading.pending.join(', '))
    } else if (entry.phase === 'waiting' && reading.pending.length === 0) {
      entry.phase = 'running'
      this.emit(entry, 'resumed')
    }
  }

  /** One state read of an unconfirmed stop: settle, send the cancellation again, or give up. */
  private confirmStop(sessionId: string, entry: Entry, active: boolean): void {
    const now = this.deps.now()
    if (entry.jobs > 0) entry.stopJobs = true
    if (!active && entry.jobs === 0) {
      entry.quietReads += 1
      if (entry.submitting === 0 && (!entry.stopJobs || entry.quietReads >= 2)) this.settle(entry)
      return
    }
    entry.quietReads = 0
    if (now - entry.stopAt >= STOP_GIVE_UP_MS) {
      entry.phase = 'stuck'
      this.emit(entry, 'stuck')
    } else if (now - entry.cancelAt >= STOP_RETRY_MS) {
      entry.cancelAt = now
      void this.deps.cancel(sessionId).catch(() => undefined)
    }
  }
}
