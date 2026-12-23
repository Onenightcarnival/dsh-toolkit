/**
 * A call to an OpenAI voice model over WebRTC, shared by the Realtime and the GPT-Live session. RTP carries audio and the
 * data channel carries events. The session is configured on the host when the SDP offer is exchanged.
 */
import type { LiveFunctionCall } from '../protocol.ts'
import type { MemoryTurn } from './notes.ts'
import type { SessionEvents, SessionLike, SessionNote } from './controller.ts'

export interface WebRtcDeps {
  /** Exchange the SDP offer for the answer of a configured session. */
  answer(sdp: string, signal: AbortSignal, memory: readonly MemoryTurn[]): Promise<string>
  /** Whether calls connect over TCP candidates only. */
  tcpOnly(): boolean
  /** Keep connecting over TCP candidates only. */
  rememberTcp(): void
  /** Run a callback after a delay; the returned function cancels it. */
  later(ms: number, run: () => void): () => void
}

export interface ServiceFailure { code?: string | null; message?: string }

/** An event of the data channel. */
export interface ServiceEvent {
  type: string
  error?: ServiceFailure
}

/** Time the call may take to reach the model. */
const CONNECT_TIMEOUT_MS = 35_000
/** Time a connection offered UDP and TCP candidates may take before it is redialled over TCP only. */
export const UDP_WAIT_MS = 6000
/** Time a connection that lost contact may take to recover before the call ends. */
export const RECOVERY_MS = 8000

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Arguments of a function call.
 * @param text - the arguments as the model wrote them.
 * @returns the parsed object; empty when the text is no JSON object.
 */
export function parseArguments(text: string | undefined): Record<string, unknown> {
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

export abstract class WebRtcCall<Event extends ServiceEvent> implements SessionLike {
  readonly separateNotes = true
  /** Service name that heads the reason of a failure. */
  protected abstract readonly service: string
  /** Event that tells that the session exists. */
  protected abstract readonly startedEvent: string
  protected readonly abort = new AbortController()
  protected audio?: HTMLAudioElement
  /** The session accepts commands. */
  protected started = false
  /** Earlier conversation turns the session opens with. */
  protected memory: readonly MemoryTurn[] = []
  private peer?: RTCPeerConnection
  private stream?: MediaStream
  private sender?: RTCRtpSender
  private channel?: RTCDataChannel
  private muted = false
  private cancelTimeout?: () => void
  private cancelFallback?: () => void
  private cancelRecovery?: () => void

  constructor(protected readonly events: SessionEvents, protected readonly deps: WebRtcDeps) {}

  abstract respond(call: LiveFunctionCall, response: Record<string, unknown>): void
  abstract note(note: SessionNote): boolean
  abstract seed(turns: readonly MemoryTurn[]): boolean
  /** Handle an event of the running session. */
  protected abstract receive(event: Event): void
  /** The call ended: cancel what the session waits for. */
  protected abstract ended(): void

  start(): void {
    void this.connect().catch((error: unknown) => { this.close(detail(error)) })
  }

  stop(): void { this.close() }

  setMuted(muted: boolean): void {
    this.muted = muted
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted
  }

  protected failure(error?: ServiceFailure): string {
    return [this.service, error?.code, error?.message].filter(Boolean).join(' · ')
  }

  protected send(event: Record<string, unknown>): void {
    if (this.abort.signal.aborted || !this.started || this.channel?.readyState !== 'open') return
    this.channel.send(JSON.stringify(event))
  }

  /** Add what the session needs besides audio to a connection before its offer is made. */
  protected prepare(_peer: RTCPeerConnection): void { /* Audio alone by default. */ }

  /** Let go of the connection of an ended call. */
  protected release(peer: RTCPeerConnection): void { peer.close() }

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
      if (peer !== this.peer) return
      this.cancelRecovery?.()
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') this.close(`WebRTC ${peer.connectionState}`)
      // Contact lost for a moment comes back by itself.
      else if (peer.connectionState === 'disconnected') this.cancelRecovery = this.deps.later(RECOVERY_MS, () => { this.close('WebRTC disconnected') })
    }
    this.prepare(peer)
    this.bind(peer, peer.createDataChannel('oai-events'))
    await peer.setLocalDescription(await peer.createOffer())
    signal.throwIfAborted()
    const offer = peer.localDescription?.sdp
    if (!offer) throw new Error('missing local SDP offer')
    const answer = await this.deps.answer(offer, signal, this.memory)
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
      let event: Event
      try { event = JSON.parse(data) as Event } catch { return }
      if (event.type === this.startedEvent) {
        if (this.started) return
        this.channel = channel
        this.started = true
        void this.begin().catch((error: unknown) => { this.close(detail(error)) })
      } else if (event.type === 'error' && !this.started) {
        this.close(this.failure(event.error))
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

  protected close(reason?: string): void {
    if (this.abort.signal.aborted) return
    this.abort.abort()
    this.cancelTimeout?.()
    this.cancelFallback?.()
    this.cancelRecovery?.()
    this.ended()
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    if (this.peer) this.release(this.peer)
    if (this.audio) {
      this.audio.pause()
      this.audio.srcObject = null
    }
    this.events.onState('closed', reason)
  }
}
