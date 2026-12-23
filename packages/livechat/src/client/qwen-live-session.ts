import { LIVE_QWEN_LIVE_SOCKET_API, type LiveCallRequest, type LiveFunctionCall } from '../protocol.ts'
import { base64ToBytes, bytesToBase64 } from './base64.ts'
import type { SessionEvents, SessionLike, SessionNote } from './controller.ts'
import { noteTurn, type MemoryTurn } from './notes.ts'
import { relayUrl } from './relay-socket.ts'
import { Utterances } from './utterances.ts'
import { parseArguments, type ServiceEvent, type ServiceFailure } from './webrtc-call.ts'

/** An event of the backend model, inside a `response.event`. */
interface BackendEvent {
  type: string
  item?: { type?: string; call_id?: string; name?: string; arguments?: string }
  response?: { error?: ServiceFailure | null }
}

/** A fragment of a transcript. Every fragment of one utterance carries the utterance's begin on the session timeline. */
interface Fragment {
  delta?: string
  start_ms?: number
  end_ms?: number
}

interface QwenLiveEvent extends ServiceEvent, Fragment {
  event?: BackendEvent
  reason?: string
}

const SERVICE = 'Qwen-Audio-Live'
const OUTPUT_SAMPLE_RATE = 24_000
/** Time the call may take to reach the model. */
const CONNECT_TIMEOUT_MS = 35_000
/** Audio waiting to be sent above which the connection counts as lost, in bytes. */
const BUFFER_LIMIT = 1024 * 1024

/** Time the first words of the model wait for the transcript of what they answer, which the service sends later. */
export const TRANSCRIPT_WAIT_MS = 1000
/** Peak of a chunk below which it counts as silence, of 32768. */
const SILENCE_PEAK = 300
/** Silent chunks played after speech, so that the pauses of a sentence belong to it. */
export const TRAILING_CHUNKS = 2

function failure(error?: ServiceFailure): string {
  return [SERVICE, error?.code, error?.message].filter(Boolean).join(' · ')
}

/** Whether 16-bit little-endian PCM holds no speech. */
function silent(pcm: Uint8Array): boolean {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  for (let offset = 0; offset + 1 < pcm.byteLength; offset += 2) {
    if (Math.abs(view.getInt16(offset, true)) >= SILENCE_PEAK) return false
  }
  return true
}

/**
 * One Qwen-Audio-Live call over the host's authenticated WebSocket relay. The voice model listens and speaks at the same
 * time and delegates requests; the backend model of the session takes them, calls the task functions and continues by
 * itself once it has a result. Workspace notes reach the voice model at any time: an announced one as commentary it tells
 * the user, any other one as silent context. The call takes no pictures.
 */
export class QwenLiveSession implements SessionLike {
  readonly separateNotes = true
  /** The service takes instructions only when the session opens. */
  readonly seedsAtStart = true
  private readonly utterances: Utterances
  private socket?: WebSocket
  private live = false
  private closed = false
  private muted = false
  private memory: readonly MemoryTurn[] = []
  private serial = 0
  private cancelTimeout?: () => void
  /** The service's latest complaint; the reason when it ends the call next. */
  private complaint?: string
  /** Function calls of the backend that have no result yet. */
  private readonly calls = new Set<string>()
  /** Begin of the model's latest utterance. */
  private spokenAt?: number
  /** Words of the model that wait for a transcript of the user. */
  private held: Fragment[] = []
  private cancelWait?: () => void
  /** Silent chunks since the model's latest speech. */
  private silence = TRAILING_CHUNKS
  /** Latest silent chunk that was not played. */
  private skipped?: Uint8Array

  constructor(
    private readonly events: SessionEvents,
    private readonly later: (ms: number, run: () => void) => () => void,
    private readonly open = () => new WebSocket(relayUrl(LIVE_QWEN_LIVE_SOCKET_API)),
  ) {
    // Playback tells when the model speaks; its transcript runs ahead of or behind the audio.
    this.utterances = new Utterances({ ...events, onSpeaking: () => undefined }, later)
  }

  start(): void {
    try {
      const socket = this.socket = this.open()
      this.cancelTimeout = this.later(CONNECT_TIMEOUT_MS, () => { this.close(`${SERVICE} setup timed out`) })
      socket.onopen = () => { socket.send(JSON.stringify({ type: 'call', memory: this.memory } satisfies LiveCallRequest)) }
      socket.onerror = () => { this.close(`Could not connect to the local ${SERVICE} relay`) }
      socket.onclose = ({ code, reason }) => { this.close(this.complaint ?? (reason || `${SERVICE} closed (${String(code)})`)) }
      socket.onmessage = ({ data }) => {
        let event: QwenLiveEvent
        try { event = JSON.parse(String(data)) as QwenLiveEvent } catch { return }
        this.receive(event)
      }
    } catch (error) {
      this.close(error instanceof Error ? error.message : String(error))
    }
  }

  stop(): void {
    this.send({ type: 'session.close' })
    this.close()
  }

  /** Take the memory the session opens with; refused once the call has started. */
  seed(turns: readonly MemoryTurn[]): boolean {
    if (this.socket !== undefined) return false
    this.memory = turns
    return true
  }

  sendAudio(pcm: Uint8Array): void {
    if (!this.muted) this.send({ type: 'session.input_audio.append', audio: bytesToBase64(pcm) })
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return
    this.muted = muted
    this.sendMuted()
  }

  /** Return the result of a function call. */
  respond(call: LiveFunctionCall, response: Record<string, unknown>): void {
    if (!this.calls.delete(call.id)) return
    this.send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: call.id, output: JSON.stringify(response) } })
  }

  note(note: SessionNote): boolean {
    const text = noteTurn(note)
    return this.send(note.announce
      ? { type: 'session.commentary.append', content: text }
      : { type: 'session.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
  }

  private sendMuted(): void { this.send({ type: this.muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' }) }

  private send(event: Record<string, unknown>): boolean {
    const { socket } = this
    if (!this.live || socket === undefined || socket.readyState !== socket.OPEN) return false
    if (socket.bufferedAmount > BUFFER_LIMIT) {
      this.close(`${SERVICE} send buffer is full`)
      return false
    }
    socket.send(JSON.stringify({ event_id: `client_${String(++this.serial)}`, ...event }))
    return true
  }

  private receive(event: QwenLiveEvent): void {
    switch (event.type) {
      case 'session.updated':
        if (this.live) return
        this.live = true
        this.cancelTimeout?.()
        if (this.muted) this.sendMuted()
        this.events.onState('live')
        break
      case 'session.output_audio.delta':
        if (event.delta) this.play(base64ToBytes(event.delta))
        break
      case 'session.input_transcript.delta':
        this.transcribe('user', event)
        this.releaseHeld()
        break
      case 'session.output_transcript.delta':
        this.spoke(event)
        break
      case 'response.event':
        if (event.event !== undefined) this.backend(event.event)
        break
      case 'session.closed':
        this.close(event.reason === 'close_requested' ? undefined : failure({ message: event.reason ?? 'session closed' }))
        break
      case 'error':
        // An error of a running session concerns one command.
        this.complaint = failure(event.error)
        if (this.live) console.warn(`dsh-livechat: ${this.complaint}`)
        else this.close(this.complaint)
        break
    }
  }

  /**
   * Play the model's speech. The service streams audio without a break, silence included: silence between utterances is
   * left out, which also catches up after a stalled connection. The chunk before an utterance is played with it, as its
   * soft onset and as a reserve against uneven arrival.
   */
  private play(pcm: Uint8Array): void {
    if (silent(pcm)) {
      if (this.silence >= TRAILING_CHUNKS) {
        this.skipped = pcm
        return
      }
      this.silence += 1
    } else {
      this.silence = 0
      if (this.skipped !== undefined) this.events.onAudio(this.skipped, OUTPUT_SAMPLE_RATE)
      this.skipped = undefined
    }
    this.events.onAudio(pcm, OUTPUT_SAMPLE_RATE)
  }

  private transcribe(side: 'user' | 'model', { delta, start_ms: start, end_ms: end }: Fragment): void {
    this.utterances.add(side, delta ?? '', start, end)
  }

  private spoke(fragment: Fragment): void {
    const begins = fragment.start_ms !== this.spokenAt
    this.spokenAt = fragment.start_ms
    if (begins && this.cancelWait === undefined) this.cancelWait = this.later(TRANSCRIPT_WAIT_MS, () => { this.releaseHeld() })
    if (this.cancelWait === undefined) this.transcribe('model', fragment)
    else this.held.push(fragment)
  }

  private releaseHeld(): void {
    this.cancelWait?.()
    this.cancelWait = undefined
    for (const fragment of this.held.splice(0)) this.transcribe('model', fragment)
  }

  private backend({ type, item, response }: BackendEvent): void {
    if (type === 'response.output_item.done' && item?.type === 'function_call' && item.call_id && item.name) {
      this.calls.add(item.call_id)
      this.events.onFunctionCall({ id: item.call_id, name: item.name, args: parseArguments(item.arguments) })
    } else if (type === 'response.failed') {
      const reason = failure(response?.error ?? { message: 'the backend response failed' })
      // Without a valid backend no request is taken.
      if (response?.error?.code === 'InvalidParameter') this.close(reason)
      else console.warn(`dsh-livechat: ${reason}`)
    }
  }

  private close(reason?: string): void {
    if (this.closed) return
    this.closed = true
    this.live = false
    this.cancelTimeout?.()
    this.cancelWait?.()
    this.utterances.stop()
    const { socket } = this
    if (socket !== undefined) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null
      socket.close()
    }
    this.events.onState('closed', reason)
  }
}
