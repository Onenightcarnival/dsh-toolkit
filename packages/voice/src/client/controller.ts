/**
 * Voice mode of one session: microphone → utterance → transcript → prompt,
 * and streamed reply → sentences → speech. Speech from the user stops playback
 * at once; its transcript cancels the running turn and becomes the next prompt.
 */
import type { VoiceFailure, VoiceStatus } from '../protocol.ts'
import type { CaptureOptions } from './capture.ts'
import { SentenceChunker } from './sentences.ts'
import type { SpeechQueueOptions } from './speech-queue.ts'
import { DEFAULT_VAD, Vad } from './vad.ts'
import { encodeWav } from './wav.ts'

/** Speech threshold multiplier while the reply plays, against residual echo. */
const PLAYBACK_BOOST = 2.5

export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** One entry of the session's event feed, reduced to the fields voice mode reads. */
export type FeedEntry =
  | { readonly type: 'event'; readonly event: { readonly type: string; readonly data?: unknown } }
  | {
    readonly type: 'transient'
    readonly event: {
      readonly data: { readonly turn?: number; readonly step?: number; readonly chunk: { readonly type: string; readonly text?: string } }
    }
  }

/** Latest change of the session's event feed. */
export type FeedChange =
  | { readonly kind: 'replace' | 'prepend' | 'append'; readonly entries: readonly FeedEntry[] }
  | { readonly kind: 'settle-assistant'; readonly entry?: FeedEntry }

/** The session surface voice mode drives. */
export interface SessionPort {
  /** Whether a turn is running. */
  running(): boolean
  /** Subscribe to running changes. */
  onRunning(listener: () => void): () => void
  /** Event feed; every publication carries its change. */
  readonly feed: Observable<{ readonly change: FeedChange }>
  /** Queue one user prompt. */
  send(text: string): Promise<void>
  /** Cancel the running turn. */
  cancel(): Promise<void>
}

export interface CaptureLike {
  start(options: CaptureOptions): Promise<void>
  stop(): void
}

export interface SpeechLike {
  readonly busy: boolean
  enqueue(text: string): void
  stop(): void
  dispose(): void
}

export interface VoiceDeps {
  createCapture(): CaptureLike
  createSpeech(options: SpeechQueueOptions): SpeechLike
  /** Provider readiness. */
  status(): Promise<VoiceStatus | VoiceFailure>
  /** Transcript of one WAV clip. */
  transcribe(wav: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string>
}

/**
 * `off`: inactive. `starting`: opening the microphone. `listening`: waiting for speech.
 * `hearing`: an utterance is open. `transcribing`: an utterance is at the provider.
 * `thinking`: a turn runs without audible speech. `speaking`: the reply plays.
 */
export type VoicePhase = 'off' | 'starting' | 'listening' | 'hearing' | 'transcribing' | 'thinking' | 'speaking'

/** `unconfigured`, `microphone` and `session` end voice mode; the others leave it on. */
export type VoiceErrorCode = 'unconfigured' | 'microphone' | 'session' | 'transcribe' | 'speak' | 'send'

export interface VoiceError {
  readonly code: VoiceErrorCode
  readonly detail: string
}

export interface VoiceState {
  readonly phase: VoicePhase
  /** Session voice mode is bound to; absent while off. */
  readonly sessionId?: string
  /** Latest failure; cleared by the next successful step. */
  readonly error?: VoiceError
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A durable session event, reduced to the fields voice mode reads. */
interface DurableEvent {
  readonly type: string
  readonly data?: unknown
}

/** Turn-scoped fields of a durable event's data. */
interface DurableData {
  readonly turn?: unknown
  readonly step?: unknown
  /** `assistant/message`: the committed prefix of a cancelled attempt. */
  readonly interrupted?: unknown
  /** `turn/end`: why the turn ended. */
  readonly reason?: { readonly kind?: unknown }
}

/** Identity of one model step within a session. */
function stepKey(turn: unknown, step: unknown): string {
  return `${String(turn)}:${String(step)}`
}

/** Text blocks of a committed assistant message event. */
function messageText(event: DurableEvent): string {
  const content = (event.data as { message?: { content?: unknown } } | undefined)?.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((block: unknown) => {
      const { type, text } = block as { type?: unknown; text?: unknown }
      return type === 'text' && typeof text === 'string' ? text : ''
    })
    .join('\n')
}

export class VoiceController implements Observable<VoiceState> {
  private readonly deps: VoiceDeps
  private readonly listeners = new Set<() => void>()
  private state: VoiceState = { phase: 'off' }
  private run = 0
  private port: SessionPort | undefined
  private capture: CaptureLike | undefined
  private speech: SpeechLike | undefined
  private vad = new Vad()
  private chunker = new SentenceChunker()
  private abort = new AbortController()
  private disposers: Array<() => void> = []
  private utterances: Promise<void> = Promise.resolve()
  private pendingUtterances = 0
  private hearing = false
  /** The rest of the current assistant attempt is not spoken. */
  private muted = false
  /** A prompt was sent and its turn has not started. */
  private awaitingReply = false
  /** Step whose text arrived as streamed chunks. */
  private streamedStep: string | undefined
  /** Highest turn number observed in the feed; -1 before any. */
  private seenTurn = -1
  /** Turns up to this number are not spoken: they precede the latest voice prompt. */
  private barrierTurn = -1
  /** A voice prompt cancelled a turn of unknown number; nothing is spoken until the next turn starts. */
  private gateClosed = false

  constructor(deps: VoiceDeps) {
    this.deps = deps
  }

  getSnapshot = (): VoiceState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Turn voice mode on for one session; an active mode on another session ends first.
   * @param sessionId - session to bind.
   * @param port - that session's surface.
   */
  async start(sessionId: string, port: SessionPort): Promise<void> {
    this.teardown()
    const run = ++this.run
    this.publish({ phase: 'starting', sessionId })
    const status = await this.deps.status().catch((error: unknown): VoiceFailure => ({ ok: false, code: 'unreachable', error: message(error) }))
    if (run !== this.run) return
    if (!status.ok || !status.configured) {
      this.fail('unconfigured', status.ok ? status.credential : status.error)
      return
    }
    const capture = this.deps.createCapture()
    try {
      await capture.start({ sampleRate: DEFAULT_VAD.sampleRate, frameSize: DEFAULT_VAD.frameSize, onFrame: (frame) => { this.onFrame(frame) } })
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
    this.port = port
    this.vad = new Vad({ ...DEFAULT_VAD, endMs: status.settings.endSilenceMs })
    this.chunker = new SentenceChunker()
    this.abort = new AbortController()
    this.speech = this.deps.createSpeech({
      onIdle: () => { this.refresh() },
      onError: (detail) => { this.refresh({ code: 'speak', detail }) },
    })
    this.disposers = [
      port.feed.subscribe(() => { this.onFeed(port.feed.getSnapshot().change) }),
      port.onRunning(() => {
        if (port.running()) this.awaitingReply = false
        this.refresh()
      }),
    ]
    this.refresh()
  }

  /** Turn voice mode off and release the microphone and the speaker. */
  stop(): void {
    this.run += 1
    this.teardown()
    this.publish({ phase: 'off' })
  }

  /**
   * Report a failure that keeps voice mode off.
   * @param error - the failure to show.
   */
  reject(error: VoiceError): void {
    this.fail(error.code, error.detail)
  }

  private fail(code: VoiceErrorCode, detail: string): void {
    this.run += 1
    this.teardown()
    this.publish({ phase: 'off', error: { code, detail } })
  }

  private teardown(): void {
    for (const dispose of this.disposers.splice(0)) dispose()
    this.abort.abort()
    this.capture?.stop()
    this.speech?.dispose()
    this.capture = undefined
    this.speech = undefined
    this.port = undefined
    this.pendingUtterances = 0
    this.hearing = false
    this.muted = false
    this.awaitingReply = false
    this.streamedStep = undefined
    this.seenTurn = -1
    this.barrierTurn = -1
    this.gateClosed = false
  }

  private publish(state: VoiceState): void {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  /** Recompute the phase; `error` replaces the stored failure, `null` clears it. */
  private refresh(error?: VoiceError | null): void {
    const { port, speech } = this
    if (port === undefined || speech === undefined || this.state.sessionId === undefined) return
    const phase: VoicePhase = this.hearing
      ? 'hearing'
      : this.pendingUtterances > 0
        ? 'transcribing'
        : speech.busy
          ? 'speaking'
          : port.running() || this.awaitingReply ? 'thinking' : 'listening'
    const kept = error === undefined ? this.state.error : error ?? undefined
    if (phase === this.state.phase && kept === this.state.error) return
    this.publish({ phase, sessionId: this.state.sessionId, ...(kept === undefined ? {} : { error: kept }) })
  }

  private onFrame(frame: Float32Array): void {
    const { speech } = this
    if (speech === undefined) return
    this.vad.setBoost(speech.busy ? PLAYBACK_BOOST : 1)
    for (const event of this.vad.push(frame)) {
      if (event.type === 'start') {
        this.hearing = true
        this.muted = true
        speech.stop()
        this.refresh()
      } else if (event.type === 'discard') {
        this.hearing = false
        this.refresh()
      } else {
        this.hearing = false
        this.pendingUtterances += 1
        const { samples } = event
        const run = this.run
        this.utterances = this.utterances.then(async () => { await this.handleUtterance(samples, run) })
        this.refresh()
      }
    }
  }

  private async handleUtterance(samples: Float32Array, run: number): Promise<void> {
    if (run !== this.run) return
    let text = ''
    let failure: VoiceError | null = null
    try {
      text = await this.deps.transcribe(encodeWav(samples, DEFAULT_VAD.sampleRate), this.abort.signal)
    } catch (error) {
      failure = { code: 'transcribe', detail: message(error) }
    }
    if (run !== this.run) return
    this.pendingUtterances -= 1
    if (text !== '') failure = await this.submit(text, run)
    if (run === this.run) this.refresh(failure)
  }

  /**
   * Cancel the running turn, then queue the transcript as the next prompt.
   * Every turn observed so far is closed to speech: the cancelled turn commits
   * its interrupted prefix after the cancel returns.
   */
  private async submit(text: string, run: number): Promise<VoiceError | null> {
    const { port, speech } = this
    if (port === undefined || speech === undefined) return null
    const wasRunning = port.running()
    speech.stop()
    this.chunker = new SentenceChunker()
    this.muted = false
    this.streamedStep = undefined
    this.barrierTurn = this.seenTurn
    this.gateClosed = wasRunning && this.seenTurn < 0
    this.awaitingReply = true
    try {
      if (wasRunning) await port.cancel().catch(() => undefined)
      if (run !== this.run) return null
      await port.send(text)
      return null
    } catch (error) {
      this.awaitingReply = false
      return { code: 'send', detail: message(error) }
    }
  }

  private observe(turn: number | undefined): void {
    if (turn !== undefined && turn > this.seenTurn) this.seenTurn = turn
  }

  /** Whether content of this turn belongs to the reply to the latest voice prompt. */
  private accepts(turn: number | undefined): boolean {
    if (this.gateClosed) return false
    return turn === undefined || turn > this.barrierTurn
  }

  private onFeed(change: FeedChange): void {
    if (change.kind === 'settle-assistant') {
      if (change.entry?.type === 'event') this.onDurable(change.entry.event)
      else this.endAttempt()
      return
    }
    if (change.kind !== 'append') return
    for (const entry of change.entries) {
      if (entry.type === 'event') {
        this.onDurable(entry.event)
        continue
      }
      const { turn, step, chunk } = entry.event.data
      this.observe(turn)
      if (chunk.type !== 'text-delta' || typeof chunk.text !== 'string' || !this.accepts(turn)) continue
      this.streamedStep = stepKey(turn, step)
      this.awaitingReply = false
      this.speak(chunk.text)
    }
  }

  /**
   * `turn/start` opens the gate a voice prompt closed.
   * `assistant/message` commits the attempt: its unspoken tail is spoken, unless it is the prefix of a cancelled attempt.
   * `assistant/attempt` records a failed attempt: its tail is dropped.
   * `turn/end` closes the reply; a cancelled turn silences playback.
   */
  private onDurable(event: DurableEvent): void {
    const data = (event.data ?? {}) as DurableData
    const turn = typeof data.turn === 'number' ? data.turn : undefined
    this.observe(turn)
    if (event.type === 'turn/start') {
      if (this.gateClosed && turn !== undefined) {
        this.barrierTurn = turn - 1
        this.gateClosed = false
      }
    } else if (event.type === 'assistant/message') {
      if (this.accepts(turn) && data.interrupted !== true) {
        if (this.streamedStep !== stepKey(turn, data.step)) this.speak(messageText(event))
        this.flush()
      }
      this.endAttempt()
    } else if (event.type === 'assistant/attempt') {
      this.endAttempt()
    } else if (event.type === 'turn/end') {
      if (this.accepts(turn)) {
        if (data.reason?.kind === 'aborted') this.speech?.stop()
        else this.flush()
        this.awaitingReply = false
      }
      this.endAttempt()
      this.refresh()
    }
  }

  /** Close the current assistant attempt; text that was not flushed is dropped. */
  private endAttempt(): void {
    this.chunker = new SentenceChunker()
    this.muted = false
    this.streamedStep = undefined
  }

  /** Feed reply text to speech unless the user is speaking or the attempt is muted. */
  private speak(text: string): void {
    if (text === '') return
    if (this.hearing || this.pendingUtterances > 0) this.muted = true
    if (this.muted) return
    this.enqueue(this.chunker.push(text))
  }

  private flush(): void {
    const sentences = this.chunker.flush()
    if (!this.muted) this.enqueue(sentences)
  }

  private enqueue(sentences: readonly string[]): void {
    for (const sentence of sentences) this.speech?.enqueue(sentence)
    if (sentences.length > 0) this.refresh()
  }
}
