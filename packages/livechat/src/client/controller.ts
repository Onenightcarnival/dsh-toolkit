/**
 * The live call of the client: at most one at a time, bound to one session.
 * Microphone frames go to the model, reply audio plays as it arrives, and
 * both sides' transcripts accumulate per session and are stored when closed.
 */
import type { CaptureOptions } from '../../../voice/src/client/capture.ts'
import { MAX_TASK_WAIT_MS, type LiveStatus, type LiveTask, type TranscriptEntry } from '../protocol.ts'
import { floatToPcm16 } from './base64.ts'
import { INPUT_SAMPLE_RATE, type LiveSessionDeps, type LiveState, type ToolCall } from './live-session.ts'

/** Samples per captured frame: 20 ms. */
const FRAME_SIZE = 320
/** Frames sent per message: 80 ms. */
const FRAMES_PER_MESSAGE = 4
/** Delay after the last control of a session unmounts before its call ends. */
const DETACH_GRACE_MS = 500
/** Interval of the checks that a call without a mounted control still belongs to the shown session. */
const HIDDEN_CHECK_MS = 1000

export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export interface CaptureLike {
  start(options: CaptureOptions): Promise<void>
  stop(): void
}

export interface PlayerLike {
  readonly playing: boolean
  enqueue(bytes: Uint8Array, sampleRate: number): void
  stop(): void
  dispose(): void
}

export interface SessionLike {
  /** Number of connections that went live. */
  readonly connection: number
  start(): void
  stop(): void
  sendAudio(pcm: Uint8Array): void
  pauseAudio(): void
  respond(call: Pick<ToolCall, 'id' | 'name'>, response: Record<string, unknown>): boolean
  sendText(text: string): boolean
}

/** Session events a call subscribes to. */
export type SessionEvents = Pick<LiveSessionDeps, 'onState' | 'onAudio' | 'onInterrupted' | 'onTranscript' | 'onTurnComplete' | 'onToolCall' | 'onToolCancel'>

export interface LiveDeps {
  createCapture(): CaptureLike
  /** @param onIdle - called when queued audio finishes playing. */
  createPlayer(onIdle: () => void): PlayerLike
  createSession(deps: SessionEvents): SessionLike
  status(): Promise<LiveStatus>
  transcript(session: string): Promise<readonly TranscriptEntry[]>
  appendTranscript(session: string, entries: readonly TranscriptEntry[]): Promise<void>
  clearTranscript(session: string): Promise<void>
  /** Hand a task to the session's agent. */
  startTask(session: string, instruction: string): Promise<LiveTask>
  /** Read a task, holding up to `waitMs` while it runs. */
  readTask(id: string, waitMs: number): Promise<LiveTask>
  cancelTask(id: string): Promise<LiveTask>
  /** Whether the session is the one shown in the main view. */
  isShown(sessionId: string): boolean
  now(): number
  /** Run a callback after a delay; the returned function cancels it. */
  later(ms: number, run: () => void): () => void
}

/** `idle`: no call. `connecting`: opening. `live`: audio flows. `reconnecting`: resuming after a disconnect. */
export type LivePhase = 'idle' | 'connecting' | 'live' | 'reconnecting'

/** `unconfigured` and `microphone` prevent a call; `connection` ended one; `history` is a transcript that did not load. */
export type LiveErrorCode = 'unconfigured' | 'microphone' | 'connection' | 'history'

export interface LiveError {
  readonly code: LiveErrorCode
  readonly detail: string
}

/** A transcript entry and whether more text may still arrive for it. */
export interface LiveEntry extends TranscriptEntry {
  readonly open?: true
}

export interface LiveCallState {
  readonly phase: LivePhase
  /** Session of the call; absent while idle. */
  readonly sessionId?: string
  /** The microphone is not sent. */
  readonly muted: boolean
  /** Reply audio is playing. */
  readonly speaking: boolean
  /** Latest failure; cleared when a call starts. */
  readonly error?: LiveError
  /** Task the session's agent is working on for this call. */
  readonly task?: Pick<LiveTask, 'id' | 'instruction'>
  /** Transcript per session id, in order. */
  readonly transcripts: Readonly<Record<string, readonly LiveEntry[]>>
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function stored({ role, text, time, interrupted }: LiveEntry): TranscriptEntry {
  return { role, text, time, ...(interrupted === true ? { interrupted } : {}) }
}

export class LiveController implements Observable<LiveCallState> {
  private readonly deps: LiveDeps
  private readonly listeners = new Set<() => void>()
  private state: LiveCallState = { phase: 'idle', muted: false, speaking: false, transcripts: {} }
  private run = 0
  private capture: CaptureLike | undefined
  private player: PlayerLike | undefined
  private session: SessionLike | undefined
  private pending: Uint8Array[] = []
  /** The `run_task` call awaiting its task, and the connection it arrived on. */
  private pendingCall: { readonly call: ToolCall; readonly connection: number; withdrawn: boolean } | undefined
  private readonly loaded = new Set<string>()
  private readonly attached = new Map<string, number>()

  constructor(deps: LiveDeps) {
    this.deps = deps
  }

  getSnapshot = (): LiveCallState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Register a mounted call control of one session and load its transcript once.
   * @param sessionId - session the control belongs to.
   * @returns the release function; when the session's last control stays released for half a second, its call ends.
   */
  attach(sessionId: string): () => void {
    this.attached.set(sessionId, (this.attached.get(sessionId) ?? 0) + 1)
    void this.load(sessionId)
    let released = false
    return () => {
      if (released) return
      released = true
      this.attached.set(sessionId, (this.attached.get(sessionId) ?? 1) - 1)
      this.deps.later(DETACH_GRACE_MS, () => { this.endIfHidden(sessionId) })
    }
  }

  /**
   * End the session's call once no control of it is mounted and it is no longer the shown session.
   * A shown session without a control is one whose composer went to an approval or a question: its call stays.
   */
  private endIfHidden(sessionId: string): void {
    if ((this.attached.get(sessionId) ?? 0) > 0 || this.state.sessionId !== sessionId) return
    if (!this.deps.isShown(sessionId)) {
      this.stop()
      return
    }
    this.deps.later(HIDDEN_CHECK_MS, () => { this.endIfHidden(sessionId) })
  }

  /**
   * Start a call for one session; a call of another session ends first.
   * @param sessionId - session to bind.
   */
  async start(sessionId: string): Promise<void> {
    const run = ++this.run
    this.teardown()
    this.publish({ phase: 'connecting', sessionId, muted: false, speaking: false, error: undefined })
    let status: LiveStatus
    try {
      status = await this.deps.status()
    } catch (error) {
      if (run === this.run) this.fail('unconfigured', message(error))
      return
    }
    if (run !== this.run) return
    if (!status.configured) {
      this.fail('unconfigured', status.credentials.join(' / '))
      return
    }
    const capture = this.deps.createCapture()
    try {
      await capture.start({ sampleRate: INPUT_SAMPLE_RATE, frameSize: FRAME_SIZE, onFrame: (frame) => { this.onFrame(frame) } })
    } catch (error) {
      capture.stop()
      if (run === this.run) this.fail('microphone', message(error))
      return
    }
    if (run !== this.run) {
      capture.stop()
      return
    }
    this.capture = capture
    this.player = this.deps.createPlayer(() => { if (run === this.run) this.publish({ speaking: false }) })
    this.session = this.deps.createSession({
      onState: (state, error) => { if (run === this.run) this.onState(state, error) },
      onAudio: (bytes, sampleRate) => {
        if (run !== this.run) return
        this.player?.enqueue(bytes, sampleRate)
        if (!this.state.speaking) this.publish({ speaking: true })
      },
      onInterrupted: () => {
        if (run !== this.run) return
        this.player?.stop()
        this.closeEntries(sessionId, true)
        this.publish({ speaking: false })
      },
      onTranscript: (role, text) => { if (run === this.run) this.onTranscript(sessionId, role, text) },
      onTurnComplete: () => { if (run === this.run) this.closeEntries(sessionId, false) },
      onToolCall: (call) => { if (run === this.run) void this.onToolCall(sessionId, call, run) },
      onToolCancel: (ids) => {
        if (run === this.run && this.pendingCall !== undefined && ids.includes(this.pendingCall.call.id)) this.pendingCall.withdrawn = true
      },
    })
    this.session.start()
  }

  /** End the call and release the microphone and the speaker. A running task keeps running in its session. */
  stop(): void {
    this.run += 1
    this.teardown()
    this.publish({ phase: 'idle', sessionId: undefined, muted: false, speaking: false, task: undefined })
  }

  /** Cancel the task of the current call. */
  cancelTask(): void {
    const { task } = this.state
    if (task !== undefined) void this.deps.cancelTask(task.id).catch(() => undefined)
  }

  /**
   * Stop or resume sending the microphone.
   * @param muted - true to stop sending.
   */
  setMuted(muted: boolean): void {
    if (this.state.phase === 'idle' || this.state.muted === muted) return
    this.pending = []
    if (muted) this.session?.pauseAudio()
    this.publish({ muted })
  }

  /**
   * Remove a session's transcript, shown and stored; ignored while that session is in a call.
   * @param sessionId - session whose transcript is removed.
   */
  async clear(sessionId: string): Promise<void> {
    if (this.state.sessionId === sessionId) return
    try {
      await this.deps.clearTranscript(sessionId)
      this.setEntries(sessionId, [])
    } catch (error) {
      this.publish({ error: { code: 'history', detail: message(error) } })
    }
  }

  private async load(sessionId: string): Promise<void> {
    if (this.loaded.has(sessionId)) return
    this.loaded.add(sessionId)
    try {
      const history = await this.deps.transcript(sessionId)
      this.setEntries(sessionId, [...history, ...this.state.transcripts[sessionId] ?? []])
    } catch (error) {
      this.loaded.delete(sessionId)
      this.publish({ error: { code: 'history', detail: message(error) } })
    }
  }

  private fail(code: LiveErrorCode, detail: string): void {
    this.run += 1
    this.teardown()
    this.publish({ phase: 'idle', sessionId: undefined, muted: false, speaking: false, task: undefined, error: { code, detail } })
  }

  private teardown(): void {
    const { sessionId } = this.state
    const session = this.session
    this.session = undefined
    session?.stop()
    this.capture?.stop()
    this.player?.dispose()
    this.capture = undefined
    this.player = undefined
    this.pending = []
    this.pendingCall = undefined
    if (sessionId !== undefined) this.closeEntries(sessionId, false)
  }

  private publish(patch: Partial<LiveCallState>): void {
    const next = { ...this.state, ...patch }
    if (next.sessionId === undefined) delete (next as { sessionId?: string }).sessionId
    if (next.error === undefined) delete (next as { error?: LiveError }).error
    if (next.task === undefined) delete (next as { task?: unknown }).task
    this.state = next
    for (const listener of this.listeners) listener()
  }

  private onState(state: LiveState, error: string | undefined): void {
    if (state === 'closed') {
      if (error === undefined) this.stop()
      else this.fail('connection', error)
      return
    }
    this.publish({ phase: state })
  }

  private onFrame(frame: Float32Array): void {
    if (this.state.muted || this.state.phase !== 'live') return
    this.pending.push(floatToPcm16(frame))
    if (this.pending.length < FRAMES_PER_MESSAGE) return
    const bytes = new Uint8Array(this.pending.reduce((total, chunk) => total + chunk.length, 0))
    let offset = 0
    for (const chunk of this.pending) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    this.pending = []
    this.session?.sendAudio(bytes)
  }

  /** Answer a function call of the model: start, report on or cancel the session's task. */
  private async onToolCall(sessionId: string, call: ToolCall, run: number): Promise<void> {
    const session = this.session
    if (session === undefined) return
    if (call.name === 'run_task') {
      await this.runTask(sessionId, call, session, run)
    } else if (call.name === 'task_status') {
      const { task } = this.state
      if (task === undefined) {
        session.respond(call, { result: 'No task is running.' })
        return
      }
      const current = await this.deps.readTask(task.id, 0).catch(() => undefined)
      if (run === this.run) session.respond(call, current === undefined ? { error: 'The task state is unavailable.' } : { state: current.state, latest: current.output })
    } else if (call.name === 'cancel_task') {
      const { task } = this.state
      if (task !== undefined) await this.deps.cancelTask(task.id).catch(() => undefined)
      if (run === this.run) session.respond(call, { result: task === undefined ? 'No task is running.' : 'The task is being cancelled.' })
    } else {
      session.respond(call, { error: `Unknown function ${call.name}.` })
    }
  }

  /** Start the task of a `run_task` call, follow it until it settles and hand its outcome to the model. */
  private async runTask(sessionId: string, call: ToolCall, session: SessionLike, run: number): Promise<void> {
    const instruction = typeof call.args.instruction === 'string' ? call.args.instruction.trim() : ''
    if (instruction === '') {
      session.respond(call, { error: 'instruction is required.' })
      return
    }
    let task: LiveTask
    try {
      task = await this.deps.startTask(sessionId, instruction)
    } catch (error) {
      if (run === this.run) session.respond(call, { error: message(error) })
      return
    }
    if (run !== this.run) return
    const pending = { call, connection: session.connection, withdrawn: false }
    this.pendingCall = pending
    this.publish({ task: { id: task.id, instruction: task.instruction } })
    while (task.state === 'running') {
      try {
        task = await this.deps.readTask(task.id, MAX_TASK_WAIT_MS)
      } catch (error) {
        task = { ...task, state: 'failed', error: message(error) }
      }
      if (run !== this.run) return
    }
    if (this.pendingCall === pending) this.pendingCall = undefined
    this.publish({ task: undefined })
    const outcome = task.state === 'done'
      ? { result: task.output === '' ? 'The task finished without a text answer.' : task.output }
      : task.state === 'cancelled'
        ? { result: 'The task was cancelled.' }
        : { error: task.error ?? 'The task failed.' }
    // A call the model withdrew, or one from an earlier connection, can no longer be answered: its outcome goes in as text.
    if (!pending.withdrawn && pending.connection === session.connection) session.respond(call, { ...outcome, scheduling: 'WHEN_IDLE' })
    else session.sendText(`[Result of the task "${instruction}"] ${JSON.stringify(outcome)}`)
  }

  private setEntries(sessionId: string, entries: readonly LiveEntry[]): void {
    this.publish({ transcripts: { ...this.state.transcripts, [sessionId]: entries } })
  }

  /** Append text to the side's open entry, or open one at the end. */
  private onTranscript(sessionId: string, role: 'user' | 'model', text: string): void {
    const entries = [...this.state.transcripts[sessionId] ?? []]
    let index = entries.length - 1
    while (index >= 0 && !(entries[index]?.open === true && entries[index]?.role === role)) index -= 1
    const current = entries[index]
    if (current === undefined) entries.push({ role, text, time: this.deps.now(), open: true })
    else entries[index] = { ...current, text: current.text + text }
    this.setEntries(sessionId, entries)
  }

  /** Close both sides' open entries and store them; `interrupted` marks the model's. */
  private closeEntries(sessionId: string, interrupted: boolean): void {
    const entries = this.state.transcripts[sessionId] ?? []
    if (!entries.some(entry => entry.open === true)) return
    const closed: TranscriptEntry[] = []
    const next = entries.map((entry): LiveEntry => {
      if (entry.open !== true) return entry
      const done = stored(interrupted && entry.role === 'model' ? { ...entry, interrupted: true } : entry)
      closed.push(done)
      return done
    })
    this.setEntries(sessionId, next)
    void this.deps.appendTranscript(sessionId, closed).catch(() => undefined)
  }
}
