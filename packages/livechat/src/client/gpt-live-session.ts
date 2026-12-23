import { NOTE_PREFIX } from '../instructions.ts'
import type { LiveFunctionCall } from '../protocol.ts'
import type { SessionNote } from './controller.ts'
import { noteTurn, type MemoryTurn } from './notes.ts'
import { PictureTrack } from './picture-track.ts'
import { parseArguments, WebRtcCall, type ServiceEvent, type ServiceFailure } from './webrtc-call.ts'

type Side = 'user' | 'model'

/** An event of the backend model, inside a `response.event`. */
interface BackendEvent {
  type: string
  item?: { type?: string; call_id?: string; name?: string; arguments?: string }
  response?: { error?: ServiceFailure | null }
}

interface GptLiveEvent extends ServiceEvent {
  delta?: string
  /** Interval of a transcript fragment on the session timeline, in milliseconds. */
  start_ms?: number
  end_ms?: number
  event?: BackendEvent
  reason?: string
}

/** Characters one context event carries; the service takes 500 tokens. */
export const CONTEXT_CHARS = 400
/** Pause of one side after which its next words are another utterance. */
export const UTTERANCE_GAP_MS = 1500
/** Time an ended call keeps its connection for the service to finish the session. */
export const DRAIN_MS = 2000

/** Limits of the shared screen's video: a still page of text needs little, and speech shares the connection. */
const VIDEO_LIMITS: RTCRtpEncodingParameters = { maxBitrate: 600_000, maxFramerate: 2 }

/** Parts of a text of at most {@link CONTEXT_CHARS} characters. */
function parts(text: string): string[] {
  const chars = Array.from(text)
  return Array.from({ length: Math.ceil(chars.length / CONTEXT_CHARS) }, (_, index) => chars.slice(index * CONTEXT_CHARS, (index + 1) * CONTEXT_CHARS).join(''))
}

/**
 * One GPT-Live call. The voice model listens and speaks at the same time and delegates requests; the backend model of
 * the session takes them and calls the task functions, whose results continue its response. Workspace notes enter the
 * voice model's context at any time: an announced one as commentary it tells the user, any other one as silent context.
 * The memory opens the session. The service reports no turns: a pause ends an utterance. A shared screen is a video track
 * that is negotiated with every call and carries pictures only while the user shares.
 */
export class GptLiveSession extends WebRtcCall<GptLiveEvent> {
  readonly seedsAtStart = true
  protected readonly service = 'GPT-Live'
  protected readonly startedEvent = 'session.started'
  /** Function calls of the backend that have no result yet. */
  private readonly calls = new Set<string>()
  private video?: RTCRtpTransceiver
  private pictures?: PictureTrack
  private readonly ends = new Map<Side, { at: number; cancel: () => void }>()

  /** Take the memory the session opens with; refused once the call has started. */
  seed(turns: readonly MemoryTurn[]): boolean {
    if (this.started) return false
    this.memory = turns
    return true
  }

  /** Return the result of a function call; the backend continues once every call has one. */
  respond(call: LiveFunctionCall, response: Record<string, unknown>): void {
    if (!this.calls.delete(call.id)) return
    this.send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: call.id, output: JSON.stringify(response) } })
    if (this.calls.size === 0) this.send({ type: 'response.create' })
  }

  note(note: SessionNote): boolean {
    if (!this.started) return false
    const [head = '', ...rest] = parts(noteTurn(note))
    const context = rest.map(text => `${NOTE_PREFIX} (continued) ${text}`)
    // Commentary is told as it arrives: the rest of an announced note is known before it.
    if (note.announce) for (const text of context) this.context('thinking', text)
    this.context(note.announce ? 'commentary' : 'thinking', head)
    if (!note.announce) for (const text of context) this.context('thinking', text)
    return true
  }

  /** Takes a picture of the shared screen; absent when the call has no video. */
  get sendVideoFrame(): ((image: string) => void) | undefined {
    return PictureTrack.supported() && this.video?.currentDirection === 'sendonly' ? (image) => { this.show(image) } : undefined
  }

  endVideo(): void {
    if (this.pictures === undefined) return
    this.pictures.stop()
    this.pictures = undefined
    void this.video?.sender.replaceTrack(null).catch(() => undefined)
    this.context('instructions', 'The user stopped sharing the screen. Treat earlier pictures as history; you have no live view now. Do not announce this change.')
  }

  override stop(): void {
    this.send({ type: 'session.close' })
    super.stop()
  }

  protected override prepare(peer: RTCPeerConnection): void {
    this.video = peer.addTransceiver('video', { direction: 'sendonly', sendEncodings: [VIDEO_LIMITS] })
  }

  protected override release(peer: RTCPeerConnection): void {
    if (this.started) this.deps.later(DRAIN_MS, () => { peer.close() })
    else peer.close()
  }

  protected receive(event: GptLiveEvent): void {
    switch (event.type) {
      case 'session.input_transcript.delta':
        this.transcript('user', event)
        break
      case 'session.output_transcript.delta':
        this.transcript('model', event)
        break
      case 'response.event':
        if (event.event !== undefined) this.backend(event.event)
        break
      case 'session.closed':
        this.close(event.reason === 'close_requested' ? undefined : this.failure({ message: event.reason ?? 'session closed' }))
        break
      case 'error':
        // Without a valid backend no request is taken; any other error of a running session concerns one command.
        if (event.error?.code === 'responses_validation_failed') this.close(this.failure(event.error))
        else console.warn(`dsh-livechat: ${this.failure(event.error)}`)
        break
    }
  }

  protected ended(): void {
    for (const { cancel } of this.ends.values()) cancel()
    this.pictures?.stop()
    this.pictures = undefined
  }

  private show(image: string): void {
    if (!this.started || this.abort.signal.aborted) return
    if (this.pictures === undefined) {
      const pictures = this.pictures = new PictureTrack()
      void this.video?.sender.replaceTrack(pictures.track).catch(() => undefined)
      this.context('instructions', 'The user is sharing the screen now. Use the new pictures as the current view. Do not announce this change.')
    }
    void this.pictures.show(image).catch(() => undefined)
  }

  private context(kind: 'thinking' | 'commentary' | 'instructions', content: string): void {
    this.send({ type: `session.${kind}.append`, delegation_id: null, content })
  }

  private backend({ type, item, response }: BackendEvent): void {
    if (type === 'response.output_item.done' && item?.type === 'function_call' && item.call_id && item.name) {
      this.calls.add(item.call_id)
      this.events.onFunctionCall({ id: item.call_id, name: item.name, args: parseArguments(item.arguments) })
    } else if (type === 'response.failed') {
      console.warn(`dsh-livechat: ${this.failure(response?.error ?? { message: 'the backend response failed' })}`)
    }
  }

  /** Add a transcript fragment to its side's utterance, or begin another one after a pause. */
  private transcript(side: Side, { delta, start_ms: start = 0, end_ms: end = start }: GptLiveEvent): void {
    if (!delta) return
    const last = this.ends.get(side)
    last?.cancel()
    if (last !== undefined && start - last.at >= UTTERANCE_GAP_MS) this.endUtterance(side)
    const begins = !this.ends.has(side)
    this.ends.set(side, { at: end, cancel: this.deps.later(UTTERANCE_GAP_MS, () => { this.endUtterance(side) }) })
    const text = begins ? delta.trimStart() : delta
    if (side === 'model' && begins) this.events.onSpeaking(true)
    if (text) this.events.onTranscript(side, text)
  }

  private endUtterance(side: Side): void {
    this.ends.delete(side)
    this.events.onUtteranceEnd(side)
    if (side === 'model') this.events.onSpeaking(false)
  }
}
