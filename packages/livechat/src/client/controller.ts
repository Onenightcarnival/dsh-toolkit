/**
 * The voice assistant of the client: at most one call at a time, bound to one
 * session. Microphone frames go to the model, reply audio plays as it
 * arrives, and the session's voice record accumulates: both sides'
 * utterances, the assistant's commands, the notices it received and the call
 * boundaries.
 *
 * The session's work is read from the host for every session with a mounted
 * control. In a call the model commands it through functions that return at
 * once. Workspace notes follow the interaction mode of the active call.
 * A call starts with the latest part of the record as the model's memory.
 */
import type { CaptureOptions } from '../../../voice/src/client/capture.ts'
import {
  MAX_WORK_WAIT_MS, SEND_TASK, STOP_COMPUTER, STOP_TASK, TASK_STATUS, USE_COMPUTER,
  interactionMode, overWebRtc, screenFrameRate, type ComputerEvent, type ComputerMessage, type InteractionMode, type LiveFunctionCall, type LiveStatus, type RecordEntry, type VoiceProvider, type TranscriptEntry, type WorkCommand, type WorkEvent,
  type WorkOrigin, type WorkOutcome, type WorkSnapshot,
} from '../protocol.ts'
import { sendMode } from '../instructions.ts'
import { captureFailure, type ScreenCapture, type ScreenFailure } from './screen.ts'
import { floatToPcm16 } from './base64.ts'
import { INPUT_SAMPLE_RATE, type LiveSessionDeps, type LiveState } from './live-session.ts'
import { commandReply, describeWork, memoryTurns, noteOf, type MemoryTurn, type WorkspaceNote } from './notes.ts'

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
/** Time without speech from either side after which an exchange counts as over. */
export const EXCHANGE_IDLE_MS = 6000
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
  readonly framesPerMessage?: number
  /** Take a JPEG picture of the shared screen, in Base64; absent when the call takes none. */
  readonly sendVideoFrame?: ((image: string) => void) | undefined
  /** The user stopped sharing the screen. */
  endVideo?(): void
  sendAudio?(pcm: Uint8Array): void
  pauseAudio?(): void
  setMuted?(muted: boolean): void
  /** Answer a function call of the model. */
  respond?(call: LiveFunctionCall, response: Record<string, unknown>): void
  /** Hand the model a workspace note; false when it cannot take one now. */
  note?(note: SessionNote, mode: InteractionMode): boolean
  /** Hand the model earlier conversation turns as its memory; false when it cannot take them now. */
  seed?(turns: readonly MemoryTurn[]): boolean
  /** The memory opens the session: it is handed over before the call starts instead of once it is live. */
  readonly seedsAtStart?: boolean
  /** The memory's workspace notes come as `note` turns of their own instead of inside the user's turns. */
  readonly separateNotes?: boolean
}

/** Session events a call subscribes to. */
export type SessionEvents = Pick<LiveSessionDeps, 'onState' | 'onAudio' | 'onInterrupted' | 'onTranscript' | 'onTurnComplete' | 'onFunctionCall'> & {
  onSpeaking(speaking: boolean): void
  onMicrophoneError(reason: string): void
  onUserUtterance(text: string): void
  /** A side ended its utterance, for a service that reports no turns. */
  onUtteranceEnd(role: TranscriptEntry['role']): void
}

/** A task on the user's computer. */
export interface ComputerTask {
  say(message: ComputerMessage): void
  /** Stop at once; no event follows. */
  stop(): void
}

export interface LiveDeps {
  announcement?(event: WorkEvent): string | undefined
  /** @param frameRate - most pictures a second; the desktop helper is given it by the host. */
  createScreen?(frameRate: number): ScreenCapture
  /** Open a task on the user's computer; the connection takes what the user says. */
  openComputer?(onEvent: (event: ComputerEvent) => void): ComputerTask
  createCapture(): CaptureLike
  /** @param onIdle - called when queued audio finishes playing. */
  createPlayer(onIdle: () => void): PlayerLike
  /** @param frameRate - most pictures of the shared screen sent a second. */
  createSession(deps: SessionEvents, provider: VoiceProvider, frameRate: number): SessionLike
  status(): Promise<LiveStatus>
  transcript(session: string): Promise<readonly RecordEntry[]>
  appendTranscript(session: string, entries: readonly RecordEntry[]): Promise<void>
  clearTranscript(session: string): Promise<void>
  /** Read a session's work and its events after `after`, held up to `waitMs` until one exists. */
  work(session: string, after: number, waitMs: number, signal: AbortSignal): Promise<{ work: WorkSnapshot; events: readonly WorkEvent[] }>
  /** Hand a session an instruction or stop its work, as the voice assistant or as the user on screen. */
  command(session: string, action: WorkCommand, by: WorkOrigin, instruction?: string): Promise<{ work: WorkSnapshot; outcome: WorkOutcome }>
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

/**
 * A command of the voice record, named from the conversation: the one whose message opened a turn under `request`,
 * or the one that added `text` to work.
 */
export type FocusTarget = { readonly request: string } | { readonly text: string }

/** An utterance; marked `open` while more text may still arrive for it. */
export type SpeechEntry = TranscriptEntry & { readonly open?: true }

/** A record entry as shown. */
export type LiveEntry = SpeechEntry | Exclude<RecordEntry, TranscriptEntry>

/** Whether an entry is an utterance. */
export function isSpeech(entry: LiveEntry): entry is SpeechEntry {
  return !('kind' in entry)
}

export interface LiveCallState {
  readonly phase: LivePhase
  /** Voice provider of the call; absent while idle. */
  readonly provider?: VoiceProvider
  /** Most pictures of the shared screen sent a second in the call; absent while idle. */
  readonly frameRate?: number
  /** Session of the call; absent while idle. */
  readonly sessionId?: string
  /** The microphone is not sent. */
  readonly muted: boolean
  readonly screen?: 'off' | 'choosing' | 'sharing' | ScreenFailure
  /** Reply audio is playing. */
  readonly speaking: boolean
  /** Task on the user's computer: the action it carries out, or the question it waits with. */
  readonly computer?: { readonly goal: string; readonly action?: string; readonly question?: string }
  /** Latest failure; cleared when a call starts. */
  readonly error?: LiveError
  /** Voice record per session id, in order. */
  readonly transcripts: Readonly<Record<string, readonly LiveEntry[]>>
  /** Work per session id, for sessions with a mounted control or a call. */
  readonly work: Readonly<Record<string, WorkSnapshot>>
  /** Sessions whose voice assistant page is on screen. */
  readonly panels: readonly string[]
  /** Record entry to bring into view: the command behind a conversation message, named by its request id or by its text. */
  readonly focus?: { readonly sessionId: string; readonly serial: number } & FocusTarget
}

interface QueuedNote extends WorkspaceNote {
  readonly progress: boolean
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function stored({ role, text, time, interrupted }: TranscriptEntry): TranscriptEntry {
  return { role, text, time, ...(interrupted === true ? { interrupted } : {}) }
}

export class LiveController implements Observable<LiveCallState> {
  private readonly deps: LiveDeps
  private readonly listeners = new Set<() => void>()
  private state: LiveCallState = { phase: 'idle', muted: false, speaking: false, transcripts: {}, work: {}, panels: [] }
  private run = 0
  private capture: CaptureLike | undefined
  private player: PlayerLike | undefined
  private screen?: ScreenCapture
  private computer?: ComputerTask
  private session: SessionLike | undefined
  private pending: Uint8Array[] = []
  private readonly transcriptLoads = new Map<string, Promise<void>>()
  private readonly attached = new Map<string, number>()
  private readonly panels = new Map<string, number>()
  /** Work reads in flight, per session. */
  private readonly watches = new Map<string, AbortController>()
  /** `seq` of the latest work event the model learned through a function reply, per session. */
  private readonly known = new Map<string, number>()
  /** Announcement that found no call, per session; delivered when the next call is live. */
  private readonly unannounced = new Map<string, WorkspaceNote>()
  /** Work commands run one after another; work events are handled after the commands sent before them. */
  private commands: Promise<void> = Promise.resolve()
  /** The call's model takes tasks. */
  private tasks = false
  private mode: InteractionMode = 'turn'
  /** The call starts with the session's earlier record. */
  private restore = false
  /** Entries of the record the call starts with. */
  private restored = 0
  /** The call reached the model at least once. */
  private connected = false
  /** Notes waiting for the model, oldest first. */
  private notes: QueuedNote[] = []
  /** Turn-based delivery waits until the exchange has ended. */
  private exchangeOpen = false
  private exchangeAt = 0
  /** Function calls of the model that are not answered yet. */
  private pendingCalls = 0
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
   * @param panel - the control is the voice assistant page on screen; false for a control elsewhere.
   * @returns the release function; when the session's last control stays released for half a second, its call ends unless the session is still shown.
   */
  attach(sessionId: string, panel = true): () => void {
    this.attached.set(sessionId, (this.attached.get(sessionId) ?? 0) + 1)
    if (panel) this.countPanel(sessionId, 1)
    void this.load(sessionId)
    this.syncWatch(sessionId)
    let released = false
    return () => {
      if (released) return
      released = true
      this.attached.set(sessionId, (this.attached.get(sessionId) ?? 1) - 1)
      if (panel) this.countPanel(sessionId, -1)
      this.deps.later(DETACH_GRACE_MS, () => {
        this.endIfHidden(sessionId)
        this.syncWatch(sessionId)
      })
    }
  }

  private countPanel(sessionId: string, change: number): void {
    const count = (this.panels.get(sessionId) ?? 0) + change
    this.panels.set(sessionId, count)
    const shown = this.state.panels.includes(sessionId)
    if (count > 0 && !shown) this.publish({ panels: [...this.state.panels, sessionId] })
    else if (count <= 0 && shown) this.publish({ panels: this.state.panels.filter(id => id !== sessionId) })
  }

  /**
   * Ask the session's voice assistant page to show the command behind a conversation message.
   * @param sessionId - session of the message.
   * @param target - request id of a message that opened a turn, or text of a message added to work.
   */
  focusEntry(sessionId: string, target: FocusTarget): void {
    this.publish({ focus: { sessionId, serial: (this.state.focus?.serial ?? 0) + 1, ...target } })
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
    this.mode = interactionMode(status.settings)
    this.restore = status.settings.restoreMemory
    this.connected = false
    this.syncWatch(sessionId)
    // The record is the model's memory: it is read before the call opens.
    await this.load(sessionId)
    if (run !== this.run) return
    const { provider } = status.settings
    const frameRate = screenFrameRate(status.settings)
    this.publish({ provider, frameRate })
    if (!overWebRtc(provider) && !await this.startPcmAudio(run)) return
    if (run !== this.run) return
    this.session = this.deps.createSession({
      onSpeaking: (speaking) => {
        if (run !== this.run) return
        if (speaking) this.exchange()
        this.publish({ speaking })
        if (!speaking) this.flushNotes()
      },
      onMicrophoneError: (detail) => { if (run === this.run) this.fail('microphone', detail) },
      onUserUtterance: (text) => {
        if (run !== this.run) return
        this.userSpoke()
        this.record(sessionId, { role: 'user', text, time: this.deps.now() })
      },
      onState: (state, error) => { if (run === this.run) this.onState(state, error) },
      onAudio: (bytes, sampleRate) => {
        if (run !== this.run) return
        this.exchange()
        this.player?.enqueue(bytes, sampleRate)
        if (!this.state.speaking) this.publish({ speaking: true })
      },
      onInterrupted: () => {
        if (run !== this.run) return
        this.userSpoke()
        this.player?.stop()
        this.closeEntries(sessionId, true)
        this.publish({ speaking: false })
        this.flushNotes()
      },
      onTranscript: (role, text) => {
        if (run !== this.run) return
        if (role === 'model') this.exchange()
        else this.userSpoke()
        this.onTranscript(sessionId, role, text)
      },
      onTurnComplete: () => {
        if (run !== this.run) return
        this.exchangeOpen = false
        this.closeEntries(sessionId, false)
        this.flushNotes()
      },
      onUtteranceEnd: (role) => { if (run === this.run) this.closeEntries(sessionId, false, role) },
      onFunctionCall: (call) => { if (run === this.run) this.onFunctionCall(run, sessionId, call) },
    }, provider, frameRate)
    this.restored = this.session.seedsAtStart === true ? this.seed(sessionId) : 0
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
    this.commands = this.commands.then(async () => {
      try {
        const { work } = await this.deps.command(sessionId, 'stop', 'screen')
        this.publish({ work: { ...this.state.work, [sessionId]: work }, ...(this.state.error?.code === 'work' ? { error: undefined } : {}) })
      } catch (error) {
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

  private load(sessionId: string): Promise<void> {
    const existing = this.transcriptLoads.get(sessionId)
    if (existing !== undefined) return existing
    const loading = this.deps.transcript(sessionId).then((history) => {
      this.setEntries(sessionId, [...history, ...this.state.transcripts[sessionId] ?? []])
    }).catch((error: unknown) => {
      this.transcriptLoads.delete(sessionId)
      this.publish({ error: { code: 'history', detail: message(error) } })
    })
    this.transcriptLoads.set(sessionId, loading)
    return loading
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
      if (event.entry !== undefined) this.addEntry(sessionId, event.entry)
      if (event.kind === 'started') this.unannounced.delete(sessionId)
      if (event.seq <= known) continue
      const note = noteOf(event)
      if (note !== undefined) this.deliver(sessionId, { ...note, spoken: note.announce ? this.deps.announcement?.(event) : undefined, progress: event.kind === 'progress' })
    }
  }

  /** Queue a note for the session's call, or keep an announcement for its next call. */
  private deliver(sessionId: string, note: QueuedNote): void {
    if (this.state.sessionId !== sessionId || !this.tasks) {
      if (note.announce) this.unannounced.set(sessionId, note)
      return
    }
    if (note.progress && this.mode === 'turn') {
      if (this.deps.now() - this.progressNoteAt < PROGRESS_NOTE_MS) return
      this.progressNoteAt = this.deps.now()
    }
    this.notes.push(note)
    this.flushNotes()
  }

  /** Either side took part in an exchange. */
  private exchange(): void {
    if (this.mode === 'duplex') return
    this.exchangeOpen = true
    this.exchangeAt = this.deps.now()
  }

  private userSpoke(): void {
    this.userActiveAt = this.deps.now()
    this.exchange()
  }

  private flushNotes(): void {
    this.cancelFlush?.()
    this.cancelFlush = undefined
    const { sessionId, phase } = this.state
    if (this.notes.length === 0 || sessionId === undefined || phase !== 'live') return
    const count = this.mode === 'duplex' ? this.notes.length : this.readyTurnNotes()
    if (this.session?.note === undefined) this.notes = []
    else if (count > 0) this.hand(sessionId, this.notes.slice(0, count))
    if (this.notes.length > 0) this.cancelFlush = this.deps.later(NOTE_RETRY_MS, () => { this.flushNotes() })
  }

  private readyTurnNotes(): number {
    const now = this.deps.now()
    // An exchange the model never completed does not hold the queue.
    if (this.exchangeOpen && !this.state.speaking && now - this.exchangeAt >= EXCHANGE_IDLE_MS) this.exchangeOpen = false
    if (this.exchangeOpen || this.state.speaking || this.pendingCalls > 0) return 0
    const userQuiet = now - this.userActiveAt >= USER_QUIET_MS
    const firstAnnouncement = this.notes.findIndex(note => note.announce)
    return userQuiet || firstAnnouncement === -1 ? this.notes.length : firstAnnouncement
  }

  /**
   * Hand a run of queued notes to the model: the background ones as one note, then the announced ones as another,
   * so that an announcement never carries what the model should keep to itself.
   */
  private hand(sessionId: string, batch: readonly QueuedNote[]): void {
    const work = this.state.work[sessionId]
    const state = work === undefined ? '' : describeWork(work)
    for (const announce of [false, true]) {
      const part = batch.filter(note => note.announce === announce)
      if (part.length === 0) continue
      const spoken = part.map(note => note.spoken).filter(Boolean).join(' ') || undefined
      if (this.session?.note?.({ text: part.map(note => note.text).join('\n'), spoken, announce, state }, this.mode) !== true) return
      this.notes = this.notes.filter(note => !part.includes(note))
      if (announce) this.exchange()
    }
  }

  /** Hand the model the latest part of the record as its memory; the number of entries it took. */
  private seed(sessionId: string): number {
    if (!this.restore) return 0
    const entries = (this.state.transcripts[sessionId] ?? []).filter(entry => !isSpeech(entry) || entry.open !== true)
    const { turns, count } = memoryTurns(entries, { separateNotes: this.session?.separateNotes === true })
    return turns.length > 0 && this.session?.seed?.(turns) === true ? count : 0
  }

  /** The call reached the model for the first time: its memory is in place and the record marks the call. */
  private open(sessionId: string): void {
    this.connected = true
    const restored = this.session?.seedsAtStart === true ? this.restored : this.seed(sessionId)
    this.record(sessionId, { kind: 'call', event: 'start', time: this.deps.now(), ...(restored > 0 ? { restored } : {}) })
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
    this.pendingCalls += 1
    this.exchange()
    this.commands = this.commands.then(async () => {
      if (run !== this.run) return
      let result: string
      try {
        result = await this.execute(sessionId, call)
      } catch (error) {
        result = `The workspace did not take the request: ${message(error)}`
      }
      if (run !== this.run) return
      this.pendingCalls -= 1
      // The model speaks next: its reply to the result keeps the exchange open.
      this.exchange()
      this.session?.respond?.(call, { result })
    })
  }

  private async execute(sessionId: string, call: LiveFunctionCall): Promise<string> {
    if (call.name === TASK_STATUS) {
      const { work } = await this.deps.work(sessionId, 0, 0, new AbortController().signal)
      this.publish({ work: { ...this.state.work, [sessionId]: work } })
      return describeWork(work, call.args.detail === true || call.args.detail === 'true')
    }
    if (call.name === USE_COMPUTER) return this.useComputer(call.args)
    if (call.name === STOP_COMPUTER) return this.stopComputer() ? 'Stopped.' : 'No computer work is running.'
    const action: WorkCommand | undefined = call.name === SEND_TASK ? sendMode(call.args.mode) : call.name === STOP_TASK ? 'stop' : undefined
    if (action === undefined) return `Unknown function: ${call.name}`
    const instruction = typeof call.args.instruction === 'string' ? call.args.instruction.trim() : ''
    if (action !== 'stop' && instruction === '') return 'The instruction is empty; nothing was taken.'
    const { work, outcome } = await this.deps.command(sessionId, action, 'voice', action === 'stop' ? undefined : instruction)
    // The reply tells the model everything up to here.
    this.known.set(sessionId, Math.max(this.known.get(sessionId) ?? 0, work.seq))
    this.publish({ work: { ...this.state.work, [sessionId]: work } })
    return commandReply(action, outcome, work)
  }

  private useComputer({ goal: said, approval }: Readonly<Record<string, unknown>>): string {
    const text = typeof said === 'string' ? said.trim() : ''
    if (text === '') return 'The goal is empty; nothing was taken.'
    const message = { text, ...(approval === 'yes' || approval === 'no' ? { approval } as const : {}) }
    if (this.computer !== undefined) {
      const waits = this.state.computer?.question !== undefined
      this.computer.say(message)
      return waits ? 'Passed on to the computer work, which goes on.' : 'Added to the computer work in progress.'
    }
    if (this.deps.openComputer === undefined) return 'The computer cannot be operated here.'
    const task: ComputerTask = this.computer = this.deps.openComputer((event) => { if (this.computer === task) this.onComputer(event) })
    this.publish({ computer: { goal: text } })
    task.say(message)
    return 'Started. The outcome arrives later.'
  }

  private onComputer({ type, text, action }: ComputerEvent): void {
    const goal = this.state.computer?.goal ?? ''
    if (type === 'step' || type === 'ask') {
      this.publish({ computer: { goal, ...(type === 'ask' ? { question: text } : { action }) } })
      if (type === 'ask') this.tell(`The computer work waits for the user's answer: ${text}`)
      return
    }
    this.computer = undefined
    this.publish({ computer: undefined })
    if (type === 'done') this.tell(`The computer work has ended. ${text}`)
    else if (type === 'failed') this.tell(`The computer work failed: ${text}`)
    else this.tell('The user stopped the computer work with the Esc key.')
  }

  private tell(text: string): void {
    this.notes.push({ text, announce: true, progress: false })
    this.flushNotes()
  }

  /**
   * Stop the task on the user's computer.
   * @returns whether one was running.
   */
  stopComputer(): boolean {
    const task = this.computer
    if (task === undefined) return false
    this.computer = undefined
    task.stop()
    this.publish({ computer: undefined })
    return true
  }

  async shareScreen(): Promise<void> {
    const session = this.session
    const { frameRate } = this.state
    if (!session?.sendVideoFrame || this.state.phase !== 'live' || this.screen || !this.deps.createScreen || frameRate === undefined) return
    const capture = this.screen = this.deps.createScreen(frameRate)
    this.publish({ screen: 'choosing' })
    try {
      await capture.start((image) => {
        if (this.screen === capture && this.state.phase === 'live') session.sendVideoFrame?.(image)
      }, (failed) => {
        if (this.screen === capture) this.stopSharing(failed)
      })
      if (this.screen === capture) this.publish({ screen: 'sharing' })
    } catch (error) {
      if (this.screen === capture) this.stopSharing(captureFailure(error))
    }
  }

  stopSharing(failure?: ScreenFailure): void {
    const capture = this.screen
    if (!capture) return
    this.screen = undefined
    capture.stop()
    this.session?.endVideo?.()
    this.publish({ screen: failure ?? 'off' })
  }

  private teardown(): void {
    this.stopSharing()
    this.stopComputer()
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
    if (sessionId !== undefined && undelivered !== undefined) this.unannounced.set(sessionId, undelivered)
    this.notes = []
    this.exchangeOpen = false
    this.pendingCalls = 0
    this.progressNoteAt = Number.NEGATIVE_INFINITY
    if (sessionId === undefined) return
    this.closeEntries(sessionId, false)
    if (this.connected) this.record(sessionId, { kind: 'call', event: 'end', time: this.deps.now() })
    this.connected = false
  }

  private publish(patch: Partial<LiveCallState>): void {
    const next = { ...this.state, ...patch }
    if (next.phase !== 'live' && next.phase !== 'reconnecting') delete next.screen
    if (next.sessionId === undefined) {
      delete (next as { sessionId?: string }).sessionId
      delete (next as { provider?: VoiceProvider }).provider
      delete (next as { frameRate?: number }).frameRate
    }
    if (next.computer === undefined) delete (next as { computer?: unknown }).computer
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
    if (state === 'live' && this.session?.sendVideoFrame) {
      this.publish({ phase: state, screen: this.state.screen ?? (this.deps.createScreen ? 'off' : 'unavailable') })
    } else {
      // A call that moves to another connection keeps the shared screen.
      if (state !== 'reconnecting') this.stopSharing()
      this.publish({ phase: state })
    }
    const { sessionId } = this.state
    if (state !== 'live' || sessionId === undefined) return
    if (!this.connected) this.open(sessionId)
    this.greet(sessionId)
  }

  private onFrame(frame: Float32Array): void {
    if (this.state.muted || this.state.phase !== 'live') return
    this.pending.push(floatToPcm16(frame))
    if (this.pending.length < (this.session?.framesPerMessage ?? FRAMES_PER_MESSAGE)) return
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

  /** Add an entry the client made to the record, shown and stored. */
  private record(sessionId: string, entry: RecordEntry): void {
    this.setEntries(sessionId, [...this.state.transcripts[sessionId] ?? [], entry])
    void this.deps.appendTranscript(sessionId, [entry]).catch(() => undefined)
  }

  /** Show an entry the host stored; one already shown is kept as it is. */
  private addEntry(sessionId: string, entry: RecordEntry & { readonly id: string }): void {
    const entries = this.state.transcripts[sessionId] ?? []
    if (entries.some(other => 'id' in other && other.id === entry.id)) return
    this.setEntries(sessionId, [...entries, entry])
  }

  /** Append text to the side's open entry, or open one at the end. */
  private onTranscript(sessionId: string, role: 'user' | 'model', text: string): void {
    const entries = [...this.state.transcripts[sessionId] ?? []]
    let index = entries.length - 1
    for (; index >= 0; index -= 1) {
      const entry = entries[index] as LiveEntry
      if (isSpeech(entry) && entry.open === true && entry.role === role) break
    }
    const current = entries[index]
    if (current === undefined || !isSpeech(current)) entries.push({ role, text, time: this.deps.now(), open: true })
    else entries[index] = { ...current, text: current.text + text, open: true }
    this.setEntries(sessionId, entries)
  }

  /** Close the open entries of both sides, or of `role`, and store them; `interrupted` marks the model's. */
  private closeEntries(sessionId: string, interrupted: boolean, role?: TranscriptEntry['role']): void {
    const entries = this.state.transcripts[sessionId] ?? []
    const closes = (entry: LiveEntry): entry is SpeechEntry => isSpeech(entry) && entry.open === true && (role === undefined || entry.role === role)
    if (!entries.some(closes)) return
    const closed: TranscriptEntry[] = []
    const next = entries.map((entry): LiveEntry => {
      if (!closes(entry)) return entry
      const done = stored(interrupted && entry.role === 'model' ? { ...entry, interrupted: true } : entry)
      closed.push(done)
      return done
    })
    this.setEntries(sessionId, next)
    void this.deps.appendTranscript(sessionId, closed).catch(() => undefined)
  }
}
