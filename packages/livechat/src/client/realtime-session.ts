import type { LiveFunctionCall } from '../protocol.ts'
import type { SessionEvents, SessionLike, SessionNote } from './controller.ts'
import { noteTurn, type MemoryTurn } from './notes.ts'

export interface RealtimeDeps {
  /** Exchange the SDP offer for the answer of a configured session. */
  answer(sdp: string, signal: AbortSignal): Promise<string>
  /** Whether calls connect over TCP candidates only. */
  tcpOnly(): boolean
  /** Keep connecting over TCP candidates only. */
  rememberTcp(): void
  /** Run a callback after a delay; the returned function cancels it. */
  later(ms: number, run: () => void): () => void
}

interface RealtimeFailure { code?: string; message?: string }

interface RealtimeEvent {
  type: string
  delta?: string
  transcript?: string
  call_id?: string
  name?: string
  arguments?: string
  response?: { status?: string; status_details?: { error?: RealtimeFailure } }
  error?: RealtimeFailure
}

/** Time the call may take to reach the model. */
const CONNECT_TIMEOUT_MS = 35_000
/** Longest time the model's reply text is held for the transcript of the speech it answers. */
export const TRANSCRIPT_WAIT_MS = 3000
/** Time a connection offered UDP and TCP candidates may take before it is redialled over TCP only. */
export const UDP_WAIT_MS = 6000

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function modelError(error?: RealtimeFailure): string {
  return ['OpenAI Realtime', error?.code, error?.message].filter(Boolean).join(' · ')
}

function parseArguments(text: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text ?? '')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/**
 * An SDP answer with its TCP candidates only.
 * @param sdp - the answer.
 * @returns the answer without its other candidates, or undefined when it has no TCP candidate.
 */
export function tcpCandidates(sdp: string): string | undefined {
  const isCandidate = (line: string): boolean => line.startsWith('a=candidate:')
  const isTcp = (line: string): boolean => line.split(' ')[2]?.toLowerCase() === 'tcp'
  const lines = sdp.split('\r\n')
  if (!lines.some(line => isCandidate(line) && isTcp(line))) return undefined
  return lines.filter(line => !isCandidate(line) || isTcp(line)).join('\r\n')
}

/** A conversation message item of one side, or of the workspace as `system`. */
function message(role: 'user' | 'assistant' | 'system', text: string): Record<string, unknown> {
  return { type: 'conversation.item.create', item: { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] } }
}

/**
 * One OpenAI Realtime call over WebRTC. RTP carries audio and the data channel carries model events, function calls and
 * their results. The session is configured when the call opens. Workspace notes and the memory enter the conversation as
 * message items; an announced note also asks for a response. Notes are system messages: as user messages their English
 * turns the model's replies to English.
 */
export class RealtimeSession implements SessionLike {
  readonly separateNotes = true
  private readonly abort = new AbortController()
  private peer?: RTCPeerConnection
  private stream?: MediaStream
  private audio?: HTMLAudioElement
  private sender?: RTCRtpSender
  private channel?: RTCDataChannel
  /** The session accepts commands. */
  private started = false
  private muted = false
  private interrupted = false
  /** A response is being generated. */
  private responding = false
  /** Reply audio is playing, as the service reports it. */
  private playing = false
  /** A reply was generated and its end was not reported yet. */
  private open = false
  /** Function results waiting for the current response to end. */
  private outputs: Array<{ call_id: string; output: string }> = []
  /** The user's latest speech has no transcript yet; the reply's text is held so that the record keeps their order. */
  private awaiting = false
  private held: string[] = []
  private cancelAwait?: () => void
  private cancelTimeout?: () => void
  private cancelFallback?: () => void

  constructor(private readonly events: SessionEvents, private readonly deps: RealtimeDeps) {}

  start(): void {
    void this.connect().catch((error: unknown) => { this.close(detail(error)) })
  }

  stop(): void { this.close() }

  setMuted(muted: boolean): void {
    this.muted = muted
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted
  }

  /** Answer a function call; the result is sent once the response that made the call has ended. */
  respond(call: LiveFunctionCall, response: Record<string, unknown>): void {
    this.outputs.push({ call_id: call.id, output: JSON.stringify(response) })
    this.flushOutputs()
  }

  /** Add a workspace note to the conversation; an announced note also asks for a response. */
  note(note: SessionNote): boolean {
    if (!this.started || this.responding || this.playing) return false
    this.send(message('system', noteTurn(note)))
    if (note.announce) this.send({ type: 'response.create' })
    return true
  }

  /** Add earlier conversation turns to the conversation as the model's memory. */
  seed(turns: readonly MemoryTurn[]): boolean {
    if (!this.started) return false
    for (const turn of turns) this.send(message(turn.role === 'model' ? 'assistant' : turn.role === 'note' ? 'system' : 'user', turn.text))
    return true
  }

  private send(event: Record<string, unknown>): void {
    if (this.abort.signal.aborted || !this.started || this.channel?.readyState !== 'open') return
    this.channel.send(JSON.stringify(event))
  }

  private flushOutputs(): void {
    if (this.responding || this.outputs.length === 0) return
    for (const output of this.outputs.splice(0)) this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', ...output } })
    this.send({ type: 'response.create' })
  }

  private async connect(): Promise<void> {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false })
    } catch (error) {
      if (!this.abort.signal.aborted) this.events.onMicrophoneError(detail(error))
      return
    }
    if (this.abort.signal.aborted) {
      for (const track of stream.getTracks()) track.stop()
      return
    }
    this.stream = stream
    this.setMuted(this.muted)
    this.audio = new Audio()
    this.cancelTimeout = this.deps.later(CONNECT_TIMEOUT_MS, () => { this.close('WebRTC connection timed out') })
    await this.dial(this.deps.tcpOnly())
  }

  /**
   * Open a peer connection and a session for it.
   * @param tcp - keep only the TCP candidates of the answer.
   */
  private async dial(tcp: boolean): Promise<void> {
    const { signal } = this.abort
    const peer = this.peer = new RTCPeerConnection()
    this.started = false
    this.channel = undefined
    this.sender = peer.addTransceiver('audio', { direction: 'sendrecv' }).sender
    peer.ontrack = ({ track }) => {
      if (signal.aborted || peer !== this.peer || track.kind !== 'audio' || this.audio === undefined) return
      this.audio.srcObject = new MediaStream([track])
      void this.audio.play().catch((error: unknown) => { this.close(detail(error)) })
    }
    peer.onconnectionstatechange = () => {
      if (peer === this.peer && ['disconnected', 'failed', 'closed'].includes(peer.connectionState)) this.close(`WebRTC ${peer.connectionState}`)
    }
    this.bind(peer, peer.createDataChannel('oai-events'))
    await peer.setLocalDescription(await peer.createOffer())
    signal.throwIfAborted()
    const offer = peer.localDescription?.sdp
    if (!offer) throw new Error('missing local SDP offer')
    const answer = await this.deps.answer(offer, signal)
    signal.throwIfAborted()
    const overTcp = tcpCandidates(answer)
    await peer.setRemoteDescription({ type: 'answer', sdp: tcp && overTcp !== undefined ? overTcp : answer })
    if (tcp || overTcp === undefined) return
    // A network that passes the connectivity checks over UDP may still drop the handshake that follows them.
    this.cancelFallback = this.deps.later(UDP_WAIT_MS, () => {
      if (signal.aborted || peer !== this.peer || peer.connectionState === 'connected') return
      this.deps.rememberTcp()
      peer.close()
      void this.dial(true).catch((error: unknown) => { this.close(detail(error)) })
    })
  }

  private bind(peer: RTCPeerConnection, channel: RTCDataChannel): void {
    channel.onclose = () => { if (peer === this.peer && this.started) this.close('WebRTC event channel closed') }
    channel.onmessage = ({ data }) => {
      if (this.abort.signal.aborted || peer !== this.peer || typeof data !== 'string') return
      let event: RealtimeEvent
      try { event = JSON.parse(data) as RealtimeEvent } catch { return }
      if (event.type === 'session.created') {
        if (this.started) return
        this.channel = channel
        this.started = true
        void this.begin().catch((error: unknown) => { this.close(detail(error)) })
      } else if (event.type === 'error' && !this.started) {
        this.close(modelError(event.error))
      } else if (this.started) {
        this.receive(event)
      }
    }
  }

  /** The session exists: send the microphone. */
  private async begin(): Promise<void> {
    const track = this.stream?.getAudioTracks()[0]
    if (!this.sender || !track) throw new Error('missing microphone track')
    await this.sender.replaceTrack(track)
    if (this.abort.signal.aborted) return
    this.cancelTimeout?.()
    this.cancelFallback?.()
    this.events.onState('live')
  }

  private receive(event: RealtimeEvent): void {
    switch (event.type) {
      case 'input_audio_buffer.speech_stopped':
        this.awaiting = true
        this.cancelAwait?.()
        this.cancelAwait = this.deps.later(TRANSCRIPT_WAIT_MS, () => { this.release() })
        break
      case 'conversation.item.input_audio_transcription.completed':
      case 'conversation.item.input_audio_transcription.failed':
        if (event.transcript?.trim()) this.events.onUserUtterance(event.transcript.trim())
        this.release()
        break
      case 'input_audio_buffer.speech_started':
        this.interrupted = true
        this.held = []
        if (this.audio) this.audio.muted = true
        this.events.onInterrupted()
        break
      case 'response.created':
        this.responding = true
        this.interrupted = false
        if (this.audio) this.audio.muted = false
        break
      case 'response.function_call_arguments.done':
        if (event.call_id && event.name) this.events.onFunctionCall({ id: event.call_id, name: event.name, args: parseArguments(event.arguments) })
        break
      case 'response.output_audio_transcript.delta':
        if (event.delta && !this.interrupted) {
          this.open = true
          this.events.onSpeaking(true)
          if (this.awaiting) this.held.push(event.delta)
          else this.events.onTranscript('model', event.delta)
        }
        break
      case 'output_audio_buffer.started':
        this.playing = true
        break
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        this.playing = false
        if (!this.responding) this.endTurn()
        break
      case 'response.done':
        this.responding = false
        if (event.response?.status === 'failed') {
          this.close(modelError(event.response.status_details?.error))
          return
        }
        if (event.response?.status === 'cancelled' && !this.interrupted) this.events.onInterrupted()
        // The reply's audio may still be playing; its end closes the turn.
        if (!this.playing) this.endTurn()
        this.flushOutputs()
        break
      case 'error':
        // An error of a running session concerns one command; the session stays open.
        console.warn(`dsh-livechat: ${modelError(event.error)}`)
        break
    }
  }

  /** The transcript of the user's speech arrived, or is no longer waited for: hand on the reply text held for it. */
  private release(): void {
    this.cancelAwait?.()
    this.awaiting = false
    for (const delta of this.held.splice(0)) this.events.onTranscript('model', delta)
  }

  /** The model's reply ended: generated, and played when the service reports playback. */
  private endTurn(): void {
    if (!this.open) return
    this.release()
    this.open = false
    this.events.onSpeaking(false)
    this.events.onTurnComplete()
  }

  private close(reason?: string): void {
    if (this.abort.signal.aborted) return
    this.abort.abort()
    this.cancelTimeout?.()
    this.cancelFallback?.()
    this.cancelAwait?.()
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    this.peer?.close()
    if (this.audio) {
      this.audio.pause()
      this.audio.srcObject = null
    }
    this.events.onState('closed', reason)
  }
}
