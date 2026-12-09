import type { LiveFunctionCall } from '../protocol.ts'
import type { LiveApi } from './api.ts'
import type { SessionEvents, SessionLike, SessionNote } from './controller.ts'
import { withState } from './notes.ts'

interface QwenFailure { code?: string; message?: string }

interface QwenEvent {
  type: string
  delta?: string
  transcript?: string
  call_id?: string
  name?: string
  arguments?: string
  response?: { status?: string; status_details?: { error?: QwenFailure } }
  error?: QwenFailure
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function modelError(error?: QwenFailure): string {
  return ['Bailian WebRTC', error?.code, error?.message].filter(Boolean).join(' · ')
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
 * One Bailian WebRTC call. RTP carries audio and the data channel carries model events,
 * function calls and their results. Workspace notes rewrite the state section of the system instruction.
 */
export class QwenSession implements SessionLike {
  private readonly abort = new AbortController()
  private peer?: RTCPeerConnection
  private stream?: MediaStream
  private audio?: HTMLAudioElement
  private sender?: RTCRtpSender
  private channel?: RTCDataChannel
  private setup?: Record<string, unknown>
  private configured = false
  private muted = false
  private interrupted = false
  private timer?: ReturnType<typeof setTimeout>
  /** System instruction of the call, without the workspace state. */
  private instructions?: string
  /** A response is being generated. */
  private responding = false
  /** Function results waiting for the current response to end. */
  private outputs: Array<{ call_id: string; output: string }> = []
  /** The state section carries an announcement to withdraw once it is spoken. */
  private announced?: string

  constructor(private readonly events: SessionEvents, private readonly answer: LiveApi['qwenAnswer']) {}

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

  /** Rewrite the workspace state; an announced note also asks for a response. */
  note(note: SessionNote): boolean {
    if (!this.configured || this.instructions === undefined || this.responding) return false
    this.send({ type: 'session.update', session: { instructions: withState(this.instructions, note.state, note.announce ? note.text : undefined) } })
    this.announced = note.announce ? note.state : undefined
    if (note.announce) this.send({ type: 'response.create' })
    return true
  }

  private send(event: Record<string, unknown>): void {
    if (this.abort.signal.aborted || this.channel?.readyState !== 'open') return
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
    this.timer = setTimeout(() => { this.close('WebRTC connection timed out') }, 35_000)
    const peer = this.peer = new RTCPeerConnection()
    this.sender = peer.addTransceiver('audio', { direction: 'sendrecv' }).sender
    const audio = this.audio = new Audio()
    peer.ontrack = ({ track }) => {
      if (this.abort.signal.aborted || track.kind !== 'audio') return
      audio.srcObject = new MediaStream([track])
      void audio.play().catch((error: unknown) => { this.close(detail(error)) })
    }
    peer.onconnectionstatechange = () => {
      if (['disconnected', 'failed', 'closed'].includes(peer.connectionState)) this.close(`WebRTC ${peer.connectionState}`)
      else this.initialize()
    }
    peer.ondatachannel = ({ channel }) => { this.bind(channel) }
    this.bind(peer.createDataChannel('oai-events'))
    await peer.setLocalDescription(await peer.createOffer())
    await this.gatherIce(peer)
    this.abort.signal.throwIfAborted()
    const offer = peer.localDescription?.sdp
    if (!offer) throw new Error('missing local SDP offer')
    const answer = await this.answer(offer, this.abort.signal)
    this.abort.signal.throwIfAborted()
    this.setup = answer.setup
    await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
  }

  private async gatherIce(peer: RTCPeerConnection): Promise<void> {
    const { signal } = this.abort
    signal.throwIfAborted()
    if (peer.iceGatheringState === 'complete') return
    await new Promise<void>((resolve, reject) => {
      const check = (): void => {
        if (peer.iceGatheringState !== 'complete' && !signal.aborted) return
        peer.removeEventListener('icegatheringstatechange', check)
        signal.removeEventListener('abort', check)
        if (signal.aborted) reject(new Error('call ended'))
        else resolve()
      }
      peer.addEventListener('icegatheringstatechange', check)
      signal.addEventListener('abort', check)
    })
  }

  private bind(channel: RTCDataChannel): void {
    channel.onopen = () => { this.initialize() }
    channel.onclose = () => { if (channel === this.channel) this.close('WebRTC event channel closed') }
    channel.onmessage = ({ data }) => {
      if (this.abort.signal.aborted || typeof data !== 'string') return
      try {
        const event = JSON.parse(data) as QwenEvent
        if (event.type === 'error') {
          this.close(modelError(event.error))
        } else if (event.type === 'session.created') {
          this.channel = channel
          this.initialize()
        } else if (channel === this.channel) {
          this.receive(event)
        }
      } catch (error) { this.close(detail(error)) }
    }
  }

  private initialize(): void {
    if (this.abort.signal.aborted || !this.setup || this.peer?.connectionState !== 'connected' || this.channel?.readyState !== 'open') return
    this.channel.send(JSON.stringify({ ...this.setup, event_id: 'session_update' }))
    const instructions = (this.setup.session as { instructions?: unknown } | undefined)?.instructions
    if (typeof instructions === 'string') this.instructions = instructions
    this.setup = undefined
  }

  private receive(event: QwenEvent): void {
    switch (event.type) {
      case 'session.updated':
        if (this.configured || this.setup !== undefined) return
        this.configured = true
        void this.startMicrophone().catch((error: unknown) => { this.close(detail(error)) })
        break
      case 'conversation.item.input_audio_transcription.completed':
        if (event.transcript) this.events.onUserUtterance(event.transcript)
        break
      case 'input_audio_buffer.speech_started':
        this.interrupted = true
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
      case 'response.audio_transcript.delta':
        if (event.delta && !this.interrupted) {
          this.events.onSpeaking(true)
          this.events.onTranscript('model', event.delta)
        }
        break
      case 'response.done':
        this.responding = false
        if (event.response?.status === 'failed') {
          this.close(modelError(event.response.status_details?.error))
          return
        }
        if (event.response?.status === 'cancelled' && !this.interrupted) this.events.onInterrupted()
        this.events.onSpeaking(false)
        this.events.onTurnComplete()
        if (this.announced !== undefined && this.instructions !== undefined && this.outputs.length === 0) {
          this.send({ type: 'session.update', session: { instructions: withState(this.instructions, this.announced) } })
          this.announced = undefined
        }
        this.flushOutputs()
        break
    }
  }

  private async startMicrophone(): Promise<void> {
    const track = this.stream?.getAudioTracks()[0]
    if (!this.sender || !track) throw new Error('missing microphone track')
    await this.sender.replaceTrack(track)
    if (this.abort.signal.aborted) return
    clearTimeout(this.timer)
    this.events.onState('live')
  }

  private close(reason?: string): void {
    if (this.abort.signal.aborted) return
    this.abort.abort()
    clearTimeout(this.timer)
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    this.peer?.close()
    if (this.audio) {
      this.audio.pause()
      this.audio.srcObject = null
    }
    this.events.onState('closed', reason)
  }
}
