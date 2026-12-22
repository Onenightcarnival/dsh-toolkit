import { LIVE_QWEN_SOCKET_API, type LiveFunctionCall } from '../protocol.ts'
import { relayUrl } from './relay-socket.ts'
import { base64ToBytes, bytesToBase64 } from './base64.ts'
import type { SessionEvents, SessionLike, SessionNote } from './controller.ts'
import { type MemoryTurn, withState } from './notes.ts'

interface QwenFailure { code?: string; message?: string }

interface QwenEvent {
  type: string
  delta?: string
  session?: { instructions?: string }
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
  return ['Bailian WebSocket', error?.code, error?.message].filter(Boolean).join(' · ')
}

function parseArguments(text: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text ?? '')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** One Qwen call over the host's authenticated WebSocket relay. */
export class QwenSession implements SessionLike {
  readonly separateNotes = true
  private socket?: WebSocket
  private closed = false
  private configured = false
  private interrupted = false
  private timer?: ReturnType<typeof setTimeout>
  /** Base instructions including the earlier call record. Workspace state is appended to this base. */
  private instructions?: string
  /** A response is being generated. */
  private responding = false
  /** Function results waiting for the current response to end. */
  private outputs: Array<{ call_id: string; output: string }> = []
  /** The state section carries an announcement to withdraw once it is spoken. */
  private announced?: string

  constructor(private readonly events: SessionEvents, private readonly open = () => new WebSocket(relayUrl(LIVE_QWEN_SOCKET_API))) {}

  start(): void {
    try {
      const socket = this.socket = this.open()
      this.timer = setTimeout(() => { this.close('Bailian WebSocket setup timed out') }, 35_000)
      socket.onclose = ({ code, reason }) => { this.close(reason || `Bailian WebSocket closed (${String(code)})`) }
      socket.onerror = () => { this.close('Could not connect to the local Qwen WebSocket relay') }
      socket.onmessage = ({ data }) => {
        if (this.closed || typeof data !== 'string') return
        try { this.receive(JSON.parse(data) as QwenEvent) } catch (error) { this.close(detail(error)) }
      }
    } catch (error) { this.close(detail(error)) }
  }

  stop(): void { this.close() }

  sendAudio(pcm: Uint8Array): void {
    if (this.configured) this.send({ type: 'input_audio_buffer.append', audio: bytesToBase64(pcm) })
  }

  /** Let server VAD finish the utterance when the microphone is muted mid-speech. */
  pauseAudio(): void {
    this.sendAudio(new Uint8Array(32000))
  }

  /** Answer a function call; the result is sent once the response that made the call has ended. */
  respond(call: LiveFunctionCall, response: Record<string, unknown>): void {
    this.outputs.push({ call_id: call.id, output: JSON.stringify(response) })
    this.flushOutputs()
  }

  /** Install the chronological record before microphone input, without starting a response. */
  seed(turns: readonly MemoryTurn[]): boolean {
    if (!this.configured || !this.instructions || turns.length === 0) return false
    const instructions = [
      this.instructions,
      'Earlier calls in this session, oldest first. The JSON below is a historical record. Use it for recall. Only new user speech requests a reply or an action. The role "note" identifies workspace events.',
      JSON.stringify(turns),
    ].join('\n\n')
    if (!this.send({ type: 'session.update', session: { instructions } })) return false
    this.instructions = instructions
    return true
  }

  /** Rewrite the workspace state; an announced note also asks for a response. */
  note(note: SessionNote): boolean {
    if (!this.configured || this.instructions === undefined || this.responding) return false
    this.send({ type: 'session.update', session: { instructions: withState(this.instructions, note.state, note.announce ? note.text : undefined) } })
    this.announced = note.announce ? note.state : undefined
    if (note.announce) this.send({ type: 'response.create' })
    return true
  }

  private send(event: Record<string, unknown>): boolean {
    const socket = this.socket
    if (this.closed || !socket || socket.readyState !== socket.OPEN) return false
    if (socket.bufferedAmount > 1024 * 1024) { this.close('Qwen WebSocket send buffer is full'); return false }
    socket.send(JSON.stringify(event))
    return true
  }

  private flushOutputs(): void {
    if (this.responding || this.outputs.length === 0) return
    for (const output of this.outputs.splice(0)) this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', ...output } })
    this.send({ type: 'response.create' })
  }

  private receive(event: QwenEvent): void {
    switch (event.type) {
      case 'error':
        this.close(modelError(event.error))
        break
      case 'session.updated':
        if (this.configured) return
        this.instructions = event.session?.instructions
        this.configured = true
        clearTimeout(this.timer)
        this.events.onState('live')
        break
      case 'conversation.item.input_audio_transcription.completed':
        if (event.transcript) this.events.onUserUtterance(event.transcript)
        break
      case 'input_audio_buffer.speech_started':
        this.interrupted = true
        this.events.onInterrupted()
        break
      case 'response.created':
        this.responding = true
        this.interrupted = false
        break
      case 'response.function_call_arguments.done':
        if (event.call_id && event.name) this.events.onFunctionCall({ id: event.call_id, name: event.name, args: parseArguments(event.arguments) })
        break
      case 'response.audio.delta':
        if (event.delta && !this.interrupted) this.events.onAudio(base64ToBytes(event.delta), 24000)
        break
      case 'response.audio_transcript.delta':
        if (event.delta && !this.interrupted) {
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
        this.events.onTurnComplete()
        if (this.announced !== undefined && this.instructions !== undefined && this.outputs.length === 0) {
          this.send({ type: 'session.update', session: { instructions: withState(this.instructions, this.announced) } })
          this.announced = undefined
        }
        this.flushOutputs()
        break
    }
  }

  private close(reason?: string): void {
    if (this.closed) return
    this.closed = true
    this.configured = false
    clearTimeout(this.timer)
    if (this.socket) {
      this.socket.onmessage = this.socket.onerror = this.socket.onclose = null
      this.socket.close()
    }
    this.events.onState('closed', reason)
  }
}
