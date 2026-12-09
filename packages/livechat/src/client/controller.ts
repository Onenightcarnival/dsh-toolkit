/**
 * The live call of the client: at most one at a time, bound to one session.
 * Microphone frames go to the model, reply audio plays as it arrives, and
 * both sides' transcripts accumulate per session and are stored when closed.
 *
 * The session's work is read from the host for every session with a mounted
 * control. In a call the model commands it through functions that return at
 * once, and learns of its changes through workspace notes: background notes
 * while the model is silent, announcements once the user is silent too.
 */
import type { CaptureOptions } from '../../../voice/src/client/capture.ts'
import {
  ADD_TO_TASK, MAX_WORK_WAIT_MS, START_TASK, STOP_TASK, TASK_STATUS,
  type LiveFunctionCall, type LiveStatus, type VoiceProvider, type TranscriptEntry, type WorkAction, type WorkEvent, type WorkOutcome, type WorkSnapshot,
} from '../protocol.ts'
import { floatToPcm16 } from './base64.ts'
import { INPUT_SAMPLE_RATE, type LiveSessionDeps, type LiveState } from './live-session.ts'
import { commandReply, describeWork, noteOf, type WorkspaceNote } from './notes.ts'

/** Samples per captured frame: 20 ms. */
const FRAME_SIZE = 320
/** Frames sent per message: 80 ms. */
const FRAMES_PER_MESSAGE = 4
/** Delay after the last control of a session unmounts before its call ends. */
const DETACH_GRACE_MS = 500
/** Interval of the checks that a call without a mounted control still belongs to the shown session. */
const HIDDEN_CHECK_MS = 1000
/** Silence of the user before an announcement is handed to the model. */
export const USER_QUIET_MS = 1200
/** Interval of the attempts to hand over queued notes. */
const NOTE_RETRY_MS = 300
/** Shortest interval between two progress notes. */
export const PROGRESS_NOTE_MS = 20_000
/** Time without model output after which an announcement counts as answered. */
const ANNOUNCE_GUARD_MS = 6000
/** Delay before a failed work read is repeated. */
const WORK_RETRY_MS = 2000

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

/** A workspace note with the description of the work it leaves behind. */
export interface SessionNote extends WorkspaceNote {
  /** The work's complete current state, for a service that holds state instead of notes. */
  readonly state: string
}

export interface SessionLike {
  start(): void
  stop(): void
  sendAudio?(pcm: Uint8Array): void
  pauseAudio?(): void
  setMuted?(muted: boolean): void
  /** Answer a function call of the model. */
  respond?(call: LiveFunctionCall, response: Record<string, unknown>): void
  /** Hand the model a workspace note; false when it cannot take one now. */
  note?(note: SessionNote): boolean
}

/** Session events a call subscribes to. */
export type SessionEvents = Pick<LiveSessionDeps, 'onState' | 'onAudio' | 'onInterrupted' | 'onTranscript' | 'onTurnComplete' | 'onFunctionCall'> & {
  onSpeaking(speaking: boolean): void
  onMicrophoneError(reason: string): void
  onUserUtterance(text: string): void
}

export interface LiveDeps {
  createCapture(): CaptureLike
  /** @param onIdle - called when queued audio finishes playing. */
  createPlayer(onIdle: () => void): PlayerLike
  createSession(deps: SessionEvents, provider: VoiceProvider): SessionLike
  status(): Promise<LiveStatus>
  transcript(session: string): Promise<readonly TranscriptEntry[]>
  appendTranscript(session: string, entries: readonly TranscriptEntry[]): Promise<void>
  clearTranscript(session: string): Promise<void>
  /** Read a session's work and its events after `after`, held up to `waitMs` until one exists. */
  work(session: string, after: number, waitMs: number, signal: AbortSignal): Promise<{ work: WorkSnapshot; events: readonly WorkEvent[] }>
  /** Start, extend or stop a session's work. */
  command(session: string, action: WorkAction, instruction?: string): Promise<{ work: WorkSnapshot; outcome: WorkOutcome }>
  /** Whether the session is the one shown in the main view. */
  isShown(sessionId: string): boolean
  now(): number
  /** Run a callback after a delay; the returned function cancels it. */
  later(ms: number, run: () => void): () => void
}

/** `idle`: no call. `connecting`: opening. `live`: audio flows. `reconnecting`: resuming after a disconnect. */
export type LivePhase = 'idle' | 'connecting' | 'live' | 'reconnecting'

/** `unconfigured` and `microphone` prevent a call; `connection` ended one; `history` is a transcript that did not load; `work` is a stop the host did not take. */
export type LiveErrorCode = 'unconfigured' | 'microphone' | 'connection' | 'history' | 'work'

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
  /** Transcript per session id, in order. */
  readonly transcripts: Readonly<Record<string, readonly LiveEntry[]>>
  /** Work per session id, for sessions with a mounted control or a call. */
  readonly work: Readonly<Record<string, WorkSnapshot>>
  /** Sessions whose call controls are mounted in the composer. */
  readonly composers: readonly string[]
}

interface QueuedNote extends WorkspaceNote {
  readonly progress: boolean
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
  private state: LiveCallState = { phase: 'idle', muted: false, speaking: false, transcripts: {}, work: {}, composers: [] }
  private run = 0
  private capture: CaptureLike | undefined
  private player: PlayerLike | undefined
  private session: SessionLike | undefined
  private pending: Uint8Array[] = []
  private readonly loaded = new Set<string>()
  private readonly attached = new Map<string, number>()
  private readonly composers = new Map<string, number>()
  /** Work reads in flight, per session. */
  private readonly watches = new Map<string, AbortController>()
  /** `seq` of the latest work event the model learned through a function reply, per session. */
  private readonly known = new Map<string, number>()
  /** Sessions whose work the user stopped on screen; its outcome is not spoken. */
  private readonly screenStops = new Set<string>()
  /** Announcement that found no call, per session; spoken when the next call is live. */
  private readonly unannounced = new Map<string, WorkspaceNote>()
  /** Work commands run one after another; work events are handled after the commands sent before them. */
  private commands: Promise<void> = Promise.resolve()
  /** The call's model takes tasks. */
  private tasks = false
  /** Notes waiting for the model, oldest first. */
  private notes: QueuedNote[] = []
  /** The model's turn is open: it speaks or is expected to. */
  private modelTurn = false
  private modelActiveAt = 0
  private userActiveAt = 0
  private progressNoteAt = Number.NEGATIVE_INFINITY
  private cancelFlush: (() => void) | undefined

  constructor(deps: LiveDeps) {
    this.deps = deps
  }

  getSnapshot = (): LiveCallState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Register a mounted control of one session, load its transcript once and follow its work.
   * @param sessionId - session the control belongs to.
   * @param composer - the control is the composer's; false for a control elsewhere.
   * @returns the release function; when the session's last control stays released for half a second, its call ends.
   */
  attach(sessionId: string, composer = true): () => void {
    this.attached.set(sessionId, (this.attached.get(sessionId) ?? 0) + 1)
    if (composer) this.countComposer(sessionId, 1)
    void this.load(sessionId)
    this.syncWatch(sessionId)
    let released = false
    return () => {
      if (released) return
      released = true
      this.attached.set(sessionId, (this.attached.get(sessionId) ?? 1) - 1)
      if (composer) this.countComposer(sessionId, -1)
      this.deps.later(DETACH_GRACE_MS, () => {
        this.endIfHidden(sessionId)
        this.syncWatch(sessionId)
      })
    }
  }

  private countComposer(sessionId: string, change: number): void {
    const count = (this.composers.get(sessionId) ?? 0) + change
    this.composers.set(sessionId, count)
    const shown = this.state.composers.includes(sessionId)
    if (count > 0 && !shown) this.publish({ composers: [...this.state.composers, sessionId] })
    else if (count <= 0 && shown) this.publish({ composers: this.state.composers.filter(id => id !== sessionId) })
  }

  /**
   * End the session's call once no control of it is mounted and it is no longer the shown session.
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
    const previous = this.state.sessionId
    this.teardown()
    this.publish({ phase: 'connecting', sessionId, muted: false, speaking: false, error: undefined })
    if (previous !== undefined && previous !== sessionId) this.syncWatch(previous)
    let status: LiveStatus
    try {
      status = await this.deps.status()
    } catch (error) {
      if (run === this.run) this.fail('connection', message(error))
      return
    }
    if (run !== this.run) return
    if (!status.configured) {
      this.fail('unconfigured', status.credentials.join(' / '))
      return
    }
    this.tasks = status.tasks
    this.syncWatch(sessionId)
    if (status.settings.provider !== 'qwen' && !await this.startPcmAudio(run)) return
    if (run !== this.run) return
    this.session = this.deps.createSession({
      onSpeaking: (speaking) => {
        if (run !== this.run) return
        if (speaking) this.modelSpoke()
        this.publish({ speaking })
        if (!speaking) this.flushNotes()
      },
      onMicrophoneError: (detail) => { if (run === this.run) this.fail('microphone', detail) },
      onUserUtterance: (text) => {
        if (run !== this.run) return
        this.userActiveAt = this.deps.now()
        const entry: TranscriptEntry = { role: 'user', text, time: this.deps.now() }
        this.setEntries(sessionId, [...this.state.transcripts[sessionId] ?? [], entry])
        void this.deps.appendTranscript(sessionId, [entry]).catch(() => undefined)
      },
      onState: (state, error) => { if (run === this.run) this.onState(state, error) },
      onAudio: (bytes, sampleRate) => {
        if (run !== this.run) return
        this.modelSpoke()
        this.player?.enqueue(bytes, sampleRate)
        if (!this.state.speaking) this.publish({ speaking: true })
      },
      onInterrupted: () => {
        if (run !== this.run) return
        this.modelTurn = false
        this.userActiveAt = this.deps.now()
        this.player?.stop()
        this.closeEntries(sessionId, true)
        this.publish({ speaking: false })
        this.flushNotes()
      },
      onTranscript: (role, text) => {
        if (run !== this.run) return
        if (role === 'model') this.modelSpoke()
        else this.userActiveAt = this.deps.now()
        this.onTranscript(sessionId, role, text)
      },
      onTurnComplete: () => {
        if (run !== this.run) return
        this.modelTurn = false
        this.closeEntries(sessionId, false)
        this.flushNotes()
      },
      onFunctionCall: (call) => { if (run === this.run) this.onFunctionCall(run, sessionId, call) },
    }, status.settings.provider)
    this.session.setMuted?.(this.state.muted)
    this.session.start()
  }

  private async startPcmAudio(run: number): Promise<boolean> {
    const capture = this.deps.createCapture()
    try {
      await capture.start({ sampleRate: INPUT_SAMPLE_RATE, frameSize: FRAME_SIZE, onFrame: (frame) => { this.onFrame(frame) } })
    } catch (error) {
      capture.stop()
      if (run === this.run) this.fail('microphone', message(error))
      return false
    }
    if (run !== this.run) {
      capture.stop()
      return false
    }
    this.capture = capture
    this.player = this.deps.createPlayer(() => {
      if (run !== this.run) return
      this.publish({ speaking: false })
      this.flushNotes()
    })
    return true
  }

  /** End the call and release the microphone and the speaker. */
  stop(): void {
    const { sessionId } = this.state
    this.run += 1
    this.teardown()
    this.publish({ phase: 'idle', sessionId: undefined, muted: false, speaking: false })
    if (sessionId !== undefined) this.syncWatch(sessionId)
  }

  /**
   * Stop a session's work from the screen; its outcome reaches the model as a background note.
   * @param sessionId - session whose work stops.
   */
  stopWork(sessionId: string): void {
    this.screenStops.add(sessionId)
    this.commands = this.commands.then(async () => {
      try {
        const { work, outcome } = await this.deps.command(sessionId, 'stop')
        if (outcome === 'none') this.screenStops.delete(sessionId)
        this.publish({ work: { ...this.state.work, [sessionId]: work }, ...(this.state.error?.code === 'work' ? { error: undefined } : {}) })
      } catch (error) {
        this.screenStops.delete(sessionId)
        this.publish({ error: { code: 'work', detail: message(error) } })
      }
    })
  }

  /**
   * Stop or resume sending the microphone.
   * @param muted - true to stop sending.
   */
  setMuted(muted: boolean): void {
    if (this.state.phase === 'idle' || this.state.muted === muted) return
    this.pending = []
    this.session?.setMuted?.(muted)
    if (muted) this.session?.pauseAudio?.()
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
    const { sessionId } = this.state
    this.run += 1
    this.teardown()
    this.publish({ phase: 'idle', sessionId: undefined, muted: false, speaking: false, error: { code, detail } })
    if (sessionId !== undefined) this.syncWatch(sessionId)
  }

  /** Follow the work of a session with a mounted control or a call; release it otherwise. */
  private syncWatch(sessionId: string): void {
    const wanted = (this.attached.get(sessionId) ?? 0) > 0 || this.state.sessionId === sessionId
    const current = this.watches.get(sessionId)
    if (!wanted) {
      current?.abort()
      this.watches.delete(sessionId)
      return
    }
    if (current !== undefined) return
    const abort = new AbortController()
    this.watches.set(sessionId, abort)
    void this.watch(sessionId, abort.signal)
  }

  private async watch(sessionId: string, signal: AbortSignal): Promise<void> {
    let after: number | undefined
    while (!signal.aborted) {
      try {
        const { work, events } = await this.deps.work(sessionId, after ?? 0, after === undefined ? 0 : MAX_WORK_WAIT_MS, signal)
        // Replies of commands sent before these events arrived are applied first.
        await this.commands
        if (signal.aborted) return
        // The first read and a read after a host restart give the baseline; their events are history.
        const fresh = after !== undefined && work.seq >= after
        after = work.seq
        this.onWork(sessionId, work, fresh ? events : [])
      } catch {
        if (signal.aborted) return
        await new Promise<void>((resolve) => { this.deps.later(WORK_RETRY_MS, resolve) })
      }
    }
  }

  private onWork(sessionId: string, work: WorkSnapshot, events: readonly WorkEvent[]): void {
    if (this.state.work[sessionId] !== work) this.publish({ work: { ...this.state.work, [sessionId]: work } })
    const known = this.known.get(sessionId) ?? 0
    for (const event of events) {
      const onScreen = this.screenStops.has(sessionId)
      if (event.kind === 'done' || event.kind === 'failed' || event.kind === 'stopped') this.screenStops.delete(sessionId)
      if (event.kind === 'started') this.unannounced.delete(sessionId)
      if (event.seq <= known) continue
      const note = noteOf(event, onScreen)
      if (note !== undefined) this.deliver(sessionId, { ...note, progress: event.kind === 'progress' })
    }
  }

  /** Queue a note for the session's call, or keep an announcement for its next call. */
  private deliver(sessionId: string, note: QueuedNote): void {
    if (this.state.sessionId !== sessionId || !this.tasks) {
      if (note.announce) this.unannounced.set(sessionId, { text: note.text, announce: true })
      return
    }
    if (note.progress) {
      if (this.deps.now() - this.progressNoteAt < PROGRESS_NOTE_MS) return
      this.progressNoteAt = this.deps.now()
    }
    this.notes.push(note)
    this.flushNotes()
  }

  private modelSpoke(): void {
    this.modelTurn = true
    this.modelActiveAt = this.deps.now()
  }

  /**
   * Hand queued notes to the model: background notes once it is silent, announcements once the user is silent too.
   * Notes handed over together travel as one.
   */
  private flushNotes(): void {
    this.cancelFlush?.()
    this.cancelFlush = undefined
    const { sessionId } = this.state
    if (this.notes.length === 0 || sessionId === undefined) return
    const now = this.deps.now()
    // An announcement the model never answered does not hold the queue.
    if (this.modelTurn && !this.state.speaking && now - this.modelActiveAt >= ANNOUNCE_GUARD_MS) this.modelTurn = false
    const modelQuiet = this.state.phase === 'live' && !this.modelTurn && !this.state.speaking
    const userQuiet = now - this.userActiveAt >= USER_QUIET_MS
    const firstAnnouncement = this.notes.findIndex(note => note.announce)
    const count = !modelQuiet ? 0 : userQuiet || firstAnnouncement === -1 ? this.notes.length : firstAnnouncement
    if (count > 0) {
      const batch = this.notes.slice(0, count)
      const announce = batch.some(note => note.announce)
      const work = this.state.work[sessionId]
      const sent = this.session?.note?.({
        text: batch.map(note => note.text).join('\n'),
        announce,
        state: work === undefined ? '' : describeWork(work),
      })
      if (sent === true) {
        this.notes.splice(0, count)
        if (announce) this.modelSpoke()
      } else if (this.session?.note === undefined) {
        this.notes = []
      }
    }
    if (this.notes.length > 0) this.cancelFlush = this.deps.later(NOTE_RETRY_MS, () => { this.flushNotes() })
  }

  /** The call is live: tell the model what it missed, or what is running. */
  private greet(sessionId: string): void {
    if (!this.tasks) return
    const missed = this.unannounced.get(sessionId)
    const work = this.state.work[sessionId]
    this.unannounced.delete(sessionId)
    if (missed !== undefined) this.notes.push({ ...missed, progress: false })
    else if (work !== undefined && work.phase !== 'idle') this.notes.push({ text: describeWork(work), announce: false, progress: false })
    this.flushNotes()
  }

  private onFunctionCall(run: number, sessionId: string, call: LiveFunctionCall): void {
    this.commands = this.commands.then(async () => {
      if (run !== this.run) return
      let result: string
      try {
        result = await this.execute(sessionId, call)
      } catch (error) {
        result = `The workspace did not take the request: ${message(error)}`
      }
      if (run === this.run) this.session?.respond?.(call, { result })
    })
  }

  private async execute(sessionId: string, call: LiveFunctionCall): Promise<string> {
    if (call.name === TASK_STATUS) {
      const { work } = await this.deps.work(sessionId, 0, 0, new AbortController().signal)
      this.publish({ work: { ...this.state.work, [sessionId]: work } })
      return describeWork(work)
    }
    const action: WorkAction | undefined = call.name === START_TASK ? 'start' : call.name === ADD_TO_TASK ? 'add' : call.name === STOP_TASK ? 'stop' : undefined
    if (action === undefined) return `Unknown function: ${call.name}`
    const instruction = typeof call.args.instruction === 'string' ? call.args.instruction.trim() : ''
    if (action !== 'stop' && instruction === '') return 'The instruction is empty; nothing was taken.'
    const { work, outcome } = await this.deps.command(sessionId, action, action === 'stop' ? undefined : instruction)
    // The reply tells the model everything up to here; a stop asked by voice is confirmed by voice.
    this.known.set(sessionId, Math.max(this.known.get(sessionId) ?? 0, work.seq))
    if (action === 'stop') this.screenStops.delete(sessionId)
    this.publish({ work: { ...this.state.work, [sessionId]: work } })
    return commandReply(action, outcome, work)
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
    this.cancelFlush?.()
    this.cancelFlush = undefined
    // An announcement the call did not deliver waits for the session's next call.
    const undelivered = this.notes.filter(note => note.announce).at(-1)
    if (sessionId !== undefined && undelivered !== undefined) this.unannounced.set(sessionId, { text: undelivered.text, announce: true })
    this.notes = []
    this.modelTurn = false
    this.progressNoteAt = Number.NEGATIVE_INFINITY
    if (sessionId !== undefined) this.closeEntries(sessionId, false)
  }

  private publish(patch: Partial<LiveCallState>): void {
    const next = { ...this.state, ...patch }
    if (next.sessionId === undefined) delete (next as { sessionId?: string }).sessionId
    if (next.error === undefined) delete (next as { error?: LiveError }).error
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
    if (state === 'live' && this.state.sessionId !== undefined) this.greet(this.state.sessionId)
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
    this.session?.sendAudio?.(bytes)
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
