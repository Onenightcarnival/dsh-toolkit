/**
 * Work of the sessions a voice assistant is open for: what each session's
 * agent is doing, read from the session itself, and the commands a call has
 * over it. Every change is an event in the session's sequence; the changes
 * that alter the state of the work also enter the session's voice record.
 *
 * Each turn has an origin: the voice assistant's once it gave an instruction
 * to the turn, the user's when a message typed on screen opened it, and the
 * previous turn's when no message opened it. The outcome of every turn is
 * reported with its own origin, also when the next queued input follows at
 * once. The assistant speaks of the outcome of its own turns and of a stop
 * asked by voice; everything else it only takes note of.
 *
 * An instruction of the voice assistant begins work on an idle session. While
 * work runs it joins the running turn, waits in the session's queue for a turn
 * of its own, or replaces the work: it is held here until the stop of the work
 * is confirmed, and dropped when the stop fails or another stop is asked for.
 *
 * A stop cancels the turn, drops the queued inputs and kills the session's
 * background jobs, repeats that while anything is left, and is reported as
 * done only once the session shows no running turn, no queued input and no
 * running job. A killed job's completion notice opens a turn on its idle
 * owner; a turn that opens right after a confirmed stop is cancelled too. A
 * held instruction waits until no such turn is left to open.
 */
import {
  ADDED_MARK, REQUEST_PREFIX,
  type ActionEntry, type NoticeEntry, type NoticeKind, type OpeningAction, type SendMode, type WorkAction, type WorkEvent, type WorkEventKind, type WorkOrigin, type WorkOutcome,
  type WorkPhase, type WorkSnapshot,
} from './protocol.ts'
import { plainText } from './text.ts'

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

export interface WorkDeps {
  /** Read the session's live state. */
  read(sessionId: string): Promise<SessionReading>
  /** Hand a user input to the session: `queue` for a turn of its own, `steer` for the running turn. */
  prompt(sessionId: string, requestId: string, text: string, mode: 'queue' | 'steer'): Promise<void>
  /** Cancel the running turn, drop the queued inputs and kill the session's background jobs. */
  cancel(sessionId: string): Promise<void>
  /** Add an entry to the session's voice record. */
  record(sessionId: string, entry: ActionEntry | NoticeEntry): void
  /** Current Unix milliseconds. */
  now(): number
  /** Run a callback after a delay; the returned function cancels it. */
  later(ms: number, run: () => void): () => void
  /** A new record entry id. */
  id(): string
  /** A new request id for an input of the voice assistant, starting with {@link REQUEST_PREFIX} and naming how it opens its turn. */
  requestId(action: OpeningAction): string
}

/** Interval of the state reads while work runs. */
export const POLL_MS = 1000
/** Interval of the state reads while a stop is unconfirmed. */
export const STOP_POLL_MS = 250
/** Interval at which an unconfirmed stop sends its cancellation again. */
export const STOP_RETRY_MS = 1000
/** Time after a stop request at which the stop counts as failed. */
export const STOP_GIVE_UP_MS = 10_000
/** Time after a confirmed stop during which a turn that opens by itself is cancelled; a held instruction waits it out when the stop met a job. */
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
/** Longest text of a record entry, in characters. */
export const MAX_RECORD_CHARS = 1500

interface Ending {
  readonly kind: 'done' | 'failed' | 'stopped'
  readonly text: string
}

/** An instruction with the request id its message carries. */
interface Pending {
  readonly request: string
  readonly instruction: string
}

interface Entry {
  phase: WorkPhase
  /** Origin of the current turn. */
  origin: WorkOrigin
  /** Request id of the conversation message that began the current turn, when the voice assistant sent it. */
  request: string | undefined
  /** User messages the current turn has taken. */
  turnMessages: number
  /** Who asked for the stop under way. */
  stopBy: WorkOrigin | undefined
  instruction: string
  progress: string
  /** Latest assistant text of the current work. */
  output: string
  /** How the latest turn ended; cleared when a turn starts. */
  ending: Ending | undefined
  result: WorkSnapshot['result']
  /** Instructions of the voice assistant in the session's queue, each for a turn of its own. */
  upcoming: Pending[]
  /** Instruction that begins once the stop under way is confirmed. */
  held: Pending | undefined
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
  /** Unix milliseconds of the first of the latest quiet reads in a row. */
  quietAt: number | undefined
  /** Unix milliseconds until which a turn that opens by itself is cancelled. */
  guardUntil: number
  reading: Promise<void> | undefined
  touched: number
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

/** Text for the voice record: Markdown without its marks. */
function plain(text: string): string {
  return clip(plainText(text), MAX_RECORD_CHARS)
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

/**
 * A user message of a session event: its text, and its request id when the voice assistant sent it.
 * @returns undefined for a message of another source, such as a background job's notice.
 */
function userMessage(data: unknown): { request: string | undefined; text: string } | undefined {
  const { source, content } = (data ?? {}) as { source?: { kind?: unknown; rpcId?: unknown }; content?: unknown }
  if (source?.kind !== 'user') return undefined
  const request = typeof source.rpcId === 'string' && source.rpcId.startsWith(REQUEST_PREFIX) ? source.rpcId : undefined
  const texts: string[] = []
  for (const block of Array.isArray(content) ? content as unknown[] : []) {
    const { type, text } = block as { type?: unknown; text?: unknown }
    if (type === 'text' && typeof text === 'string' && text.trim() !== '') texts.push(text.trim())
  }
  return { request, text: texts.join('\n') }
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
   * Give the session an instruction of the voice assistant. It begins new work when nothing runs; `mode` decides how it meets running work.
   * While a stop is unconfirmed the instruction is held and begins after it; a held instruction takes further ones in, and `replace` takes its place.
   * @param sessionId - session.
   * @param instruction - what the agent should do.
   * @param mode - how the instruction meets running work.
   * @returns `started`, `merged`, `queued`, `replacing`, or `stuck` when the work could not be stopped and nothing is taken.
   */
  async send(sessionId: string, instruction: string, mode: SendMode): Promise<{ outcome: WorkOutcome; work: WorkSnapshot }> {
    const entry = await this.refresh(sessionId)
    const answer = (outcome: WorkOutcome): { outcome: WorkOutcome; work: WorkSnapshot } => ({ outcome, work: this.snapshot(entry) })
    if (entry.phase === 'stuck') return answer('stuck')
    if (entry.phase === 'stopping') {
      this.hold(sessionId, entry, instruction, mode)
      return answer('replacing')
    }
    // A background job outlives its turn: replacing the work ends it as well.
    if (entry.phase === 'idle' && (mode !== 'replace' || entry.jobs === 0)) {
      const request = this.deps.requestId('start')
      await this.launch(sessionId, entry, { request, instruction }, this.action('start', instruction, request))
      return answer('started')
    }
    if (mode === 'add') return answer(await this.merge(sessionId, entry, instruction))
    if (mode === 'next') return answer(await this.enqueue(sessionId, entry, instruction))
    const request = this.deps.requestId('replace')
    entry.held = { request, instruction }
    await this.halt(sessionId, entry, 'voice', this.action('replace', instruction, request))
    return answer('replacing')
  }

  /**
   * Stop the session's work: cancel the turn, drop queued and held instructions, kill background jobs, and confirm against the session.
   * The cancellation is sent again every {@link STOP_RETRY_MS}; without confirmation by {@link STOP_GIVE_UP_MS} the work is `stuck`.
   * @param sessionId - session.
   * @param by - who asks: the voice assistant, which then speaks of the outcome, or the user on screen.
   * @returns `none` when nothing runs, else `stopping`; the snapshot is already `idle` when the stop was confirmed at once.
   */
  async stop(sessionId: string, by: WorkOrigin): Promise<{ outcome: WorkOutcome; work: WorkSnapshot }> {
    const entry = await this.refresh(sessionId)
    if (entry.phase === 'idle' && entry.jobs === 0) return { outcome: 'none', work: this.snapshot(entry) }
    const dropped = entry.held !== undefined
    entry.held = undefined
    await this.halt(sessionId, entry, by, by === 'voice' ? this.action('stop', '') : undefined, dropped)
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
      this.carryOver(sessionId, entry)
      if (entry.phase === 'idle' && entry.submitting === 0 && !this.guard(sessionId, entry)) this.begin(sessionId, entry)
    } else if (event.type === 'user/message') {
      const message = userMessage(event.data)
      if (message === undefined) return
      this.carryOver(sessionId, entry)
      const opens = entry.turnMessages === 0
      entry.turnMessages += 1
      if (message.request !== undefined) {
        entry.origin = 'voice'
        this.arrive(sessionId, entry, message.request, opens)
        return
      }
      if (message.text === '') return
      if (entry.phase === 'idle' && entry.submitting === 0 && !this.guard(sessionId, entry)) this.begin(sessionId, entry)
      // A typed message that opens a turn makes the turn the user's; one that joins a turn leaves its origin.
      if (opens) {
        entry.origin = 'screen'
        entry.request = undefined
        entry.instruction = message.text
      } else if (entry.instruction === '') {
        entry.instruction = message.text
      }
      this.emit(sessionId, entry, 'typed', message.text, { entry: this.notice('typed', message.text, entry) })
    } else if (event.type === 'assistant/message') {
      if (entry.phase === 'idle' || (event.data as { interrupted?: unknown } | undefined)?.interrupted === true) return
      const { text, tools } = assistantSummary(event.data)
      if (text !== '') entry.output = clip(text, MAX_RESULT_CHARS)
      // A message without a tool call ends the turn: its text is the result, not progress.
      if (tools === '') return
      const progress = clip(text === '' ? tools : text, MAX_PROGRESS_CHARS)
      entry.progress = progress
      this.emit(sessionId, entry, 'progress', progress)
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
    const next = [...(entry.held === undefined ? [] : [entry.held]), ...entry.upcoming].map(({ instruction }) => instruction)
    return {
      phase: entry.phase,
      origin: entry.origin,
      instruction: entry.instruction,
      progress: entry.progress,
      ...(entry.result === undefined ? {} : { result: entry.result }),
      jobs: entry.jobs,
      ...(next.length === 0 ? {} : { next }),
      seq: entry.seq,
    }
  }

  /** The session's entry, created from a state read on first use. */
  private async track(sessionId: string): Promise<Entry> {
    let entry = this.entries.get(sessionId)
    if (entry === undefined) {
      entry = {
        phase: 'idle', origin: 'screen', request: undefined, turnMessages: 0, stopBy: undefined,
        instruction: '', progress: '', output: '', ending: undefined, result: undefined,
        upcoming: [], held: undefined, events: [], seq: 0,
        waiters: new Set(), timer: undefined, submitting: 0, jobs: 0, stopAt: 0, cancelAt: 0, stopJobs: false, quietReads: 0, quietAt: undefined, guardUntil: 0,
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

  private emit(
    sessionId: string, entry: Entry, kind: WorkEventKind, text?: string,
    extra: { speak?: boolean; entry?: ActionEntry | NoticeEntry } = {},
  ): void {
    entry.seq += 1
    entry.events.push({
      seq: entry.seq, kind, time: this.deps.now(),
      ...(text === undefined || text === '' ? {} : { text }),
      ...(extra.speak === true ? { speak: true as const } : {}),
      ...(extra.entry === undefined ? {} : { entry: extra.entry }),
    })
    if (entry.events.length > MAX_EVENTS) entry.events.splice(0, entry.events.length - MAX_EVENTS)
    if (extra.entry !== undefined) this.deps.record(sessionId, extra.entry)
    for (const wake of [...entry.waiters]) wake()
  }

  private action(action: WorkAction, text: string, request?: string): ActionEntry {
    return { kind: 'action', id: this.deps.id(), action, text: plain(text), time: this.deps.now(), ...(request === undefined ? {} : { request }) }
  }

  private notice(event: NoticeKind, text: string, entry: Entry): NoticeEntry {
    return {
      kind: 'notice', id: this.deps.id(), event, text: plain(text), time: this.deps.now(),
      ...(entry.request === undefined ? {} : { request: entry.request }),
    }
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

  /**
   * Work that began on screen or by itself. A turn no message opens, such as one a finished background job opens,
   * keeps the origin and the instruction of the turn before it.
   */
  private begin(sessionId: string, entry: Entry): void {
    entry.phase = 'running'
    entry.progress = ''
    entry.output = ''
    entry.result = undefined
    this.emit(sessionId, entry, 'started')
    this.schedule(sessionId, entry, POLL_MS)
  }

  /**
   * Begin work with an instruction on a session where nothing runs.
   * @param entry - the session's entry.
   * @param opening - instruction and request id of the message.
   * @param record - record entry of the command; undefined when the record has it already.
   */
  private async launch(sessionId: string, entry: Entry, { request, instruction }: Pending, record: ActionEntry | undefined): Promise<void> {
    entry.phase = 'running'
    entry.origin = 'voice'
    entry.request = request
    entry.turnMessages = 0
    entry.instruction = instruction
    entry.progress = ''
    entry.output = ''
    entry.ending = undefined
    entry.result = undefined
    this.emit(sessionId, entry, 'started', instruction, record === undefined ? {} : { entry: record })
    entry.submitting += 1
    try {
      await this.deps.prompt(sessionId, request, instruction, 'queue')
    } catch (error) {
      entry.ending = { kind: 'failed', text: reason(error) }
    } finally {
      entry.submitting -= 1
    }
    // A stop that came meanwhile settles the work itself.
    if ((entry.phase as WorkPhase) === 'stopping') return
    if (entry.ending?.kind === 'failed') this.settle(sessionId, entry)
    else this.schedule(sessionId, entry, POLL_MS)
  }

  /** Put an instruction in the session's queue, for a turn after the running one. */
  private async enqueue(sessionId: string, entry: Entry, instruction: string): Promise<WorkOutcome> {
    const item = { request: this.deps.requestId('next'), instruction }
    // Known before the session takes it: its turn may open before the session answers.
    entry.upcoming.push(item)
    entry.submitting += 1
    try {
      await this.deps.prompt(sessionId, item.request, instruction, 'queue')
    } catch (error) {
      entry.upcoming = entry.upcoming.filter(other => other !== item)
      throw new WorkError(reason(error))
    } finally {
      entry.submitting -= 1
    }
    this.emit(sessionId, entry, 'queued', instruction, { entry: this.action('next', instruction, item.request) })
    return 'queued'
  }

  /** A queued instruction reached the agent: it is the work of the turn it opens, or part of the turn it joins. */
  private arrive(sessionId: string, entry: Entry, request: string, opens: boolean): void {
    const item = entry.upcoming.find(other => other.request === request)
    if (item === undefined) return
    entry.upcoming = entry.upcoming.filter(other => other !== item)
    if (opens) entry.request = request
    entry.instruction = opens || entry.instruction === '' ? item.instruction : `${entry.instruction}\n${item.instruction}`
    this.emit(sessionId, entry, 'started', item.instruction)
  }

  /** Keep an instruction until the stop under way is confirmed. */
  private hold(sessionId: string, entry: Entry, instruction: string, mode: SendMode): void {
    const { held } = entry
    if (held !== undefined && mode !== 'replace') {
      entry.held = { request: held.request, instruction: `${held.instruction}\n${instruction}` }
      this.emit(sessionId, entry, 'queued', instruction, { entry: this.action('add', instruction, held.request) })
      return
    }
    // After a stop asked for on its own the instruction is new work; in place of a held one it is a replacement.
    const action = held === undefined ? 'start' : 'replace'
    const request = this.deps.requestId(action)
    entry.held = { request, instruction }
    this.emit(sessionId, entry, 'queued', instruction, { entry: this.action(action, instruction, request) })
  }

  /**
   * Ask for the stop of the work, or take over one under way, and read the session once.
   * @param by - who asks.
   * @param record - record entry of the command.
   * @param anew - the command changes a stop under way: it is reported and recorded although one runs.
   */
  private async halt(sessionId: string, entry: Entry, by: WorkOrigin, record: ActionEntry | undefined, anew = false): Promise<void> {
    const under = entry.phase === 'stopping'
    if (!under || anew) {
      entry.phase = 'stopping'
      entry.stopBy = by
      if (!under) {
        entry.stopAt = this.deps.now()
        entry.stopJobs = false
        entry.quietReads = 0
        entry.quietAt = undefined
      }
      this.emit(sessionId, entry, 'stopping', undefined, record === undefined ? {} : { entry: record })
    }
    entry.upcoming = []
    if (entry.jobs > 0) entry.stopJobs = true
    entry.cancelAt = this.deps.now()
    await this.deps.cancel(sessionId).catch(() => undefined)
    await this.read(sessionId, entry)
  }

  private async merge(sessionId: string, entry: Entry, instruction: string): Promise<WorkOutcome> {
    const request = this.deps.requestId('start')
    entry.submitting += 1
    try {
      await this.deps.prompt(sessionId, request, ADDED_MARK + instruction, 'steer')
    } catch (error) {
      throw new WorkError(reason(error))
    } finally {
      entry.submitting -= 1
    }
    entry.origin = 'voice'
    entry.instruction = entry.instruction === '' ? instruction : `${entry.instruction}\n${instruction}`
    // A merged input shows no mark in the conversation: the entry points at the message that began the work.
    this.emit(sessionId, entry, 'merged', instruction, { entry: this.action('add', instruction, entry.request) })
    return 'merged'
  }

  /**
   * A turn ended while more input waited, and the next turn takes over: report how the ended one went first.
   * During a stop nothing is reported before the stop is confirmed.
   */
  private carryOver(sessionId: string, entry: Entry): void {
    const { ending } = entry
    entry.ending = undefined
    if (ending !== undefined && (entry.phase === 'running' || entry.phase === 'waiting')) this.conclude(sessionId, entry, ending, undefined)
  }

  /**
   * Report how a turn ended, with the turn's own origin.
   * The assistant speaks of a stop it asked for, and of how its own turn ended unless the user stopped it on screen.
   * It does not speak of work that `replaced` says an instruction takes the place of.
   */
  private conclude(sessionId: string, entry: Entry, ending: Ending, stopBy: WorkOrigin | undefined, replaced = false): void {
    const text = ending.kind === 'done' ? entry.output : ending.text
    const speak = !replaced && (ending.kind === 'stopped' ? stopBy === 'voice' : entry.origin === 'voice' && stopBy !== 'screen')
    entry.progress = ''
    entry.output = ''
    entry.turnMessages = 0
    entry.result = { kind: ending.kind, text, time: this.deps.now() }
    this.emit(sessionId, entry, ending.kind, text, { speak, entry: this.notice(ending.kind, text, entry) })
  }

  /** The work is over: report how its last turn ended and return to `idle`, or begin the held instruction. */
  private settle(sessionId: string, entry: Entry): void {
    const stopBy = entry.phase === 'stopping' || entry.phase === 'stuck' ? entry.stopBy : undefined
    const ending = entry.ending ?? { kind: stopBy === undefined ? 'done' : 'stopped', text: '' }
    const { held } = entry
    if (stopBy !== undefined && entry.stopJobs && held === undefined) entry.guardUntil = this.deps.now() + STOP_AFTERMATH_MS
    entry.timer?.()
    entry.timer = undefined
    entry.phase = 'idle'
    entry.stopBy = undefined
    entry.ending = undefined
    entry.upcoming = []
    entry.held = undefined
    this.conclude(sessionId, entry, ending, stopBy, held !== undefined)
    if (held !== undefined) void this.launch(sessionId, entry, held, undefined)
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
      if (entry.submitting === 0) this.settle(sessionId, entry)
    } else if (entry.phase === 'running' && reading.pending.length > 0) {
      entry.phase = 'waiting'
      const kinds = reading.pending.join(', ')
      this.emit(sessionId, entry, 'waiting', kinds, { speak: entry.origin === 'voice', entry: this.notice('waiting', kinds, entry) })
    } else if (entry.phase === 'waiting' && reading.pending.length === 0) {
      entry.phase = 'running'
      this.emit(sessionId, entry, 'resumed')
    }
  }

  /** One state read of an unconfirmed stop: settle, send the cancellation again, or give up. */
  private confirmStop(sessionId: string, entry: Entry, active: boolean): void {
    const now = this.deps.now()
    if (entry.jobs > 0) entry.stopJobs = true
    if (!active && entry.jobs === 0) {
      entry.quietReads += 1
      entry.quietAt ??= now
      // The turn a killed job opens is cancelled before a held instruction begins, not together with it.
      const clear = entry.held === undefined || !entry.stopJobs || now - entry.quietAt >= STOP_AFTERMATH_MS
      if (entry.submitting === 0 && clear && (!entry.stopJobs || entry.quietReads >= 2)) this.settle(sessionId, entry)
      return
    }
    // A turn that opens after a quiet read is a stop of its own.
    if (entry.held !== undefined && entry.quietAt !== undefined) entry.stopAt = now
    entry.quietReads = 0
    entry.quietAt = undefined
    if (now - entry.stopAt >= STOP_GIVE_UP_MS) {
      const dropped = entry.held?.instruction ?? ''
      entry.phase = 'stuck'
      entry.held = undefined
      this.emit(sessionId, entry, 'stuck', dropped, { speak: entry.stopBy === 'voice' || dropped !== '', entry: this.notice('stuck', dropped, entry) })
    } else if (now - entry.cancelAt >= STOP_RETRY_MS) {
      entry.cancelAt = now
      void this.deps.cancel(sessionId).catch(() => undefined)
    }
  }
}
