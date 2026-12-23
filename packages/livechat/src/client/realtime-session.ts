import type { LiveFunctionCall } from '../protocol.ts'
import type { SessionNote } from './controller.ts'
import { noteTurn, type MemoryTurn } from './notes.ts'
import { parseArguments, WebRtcCall, type ServiceEvent, type ServiceFailure } from './webrtc-call.ts'

interface RealtimeEvent extends ServiceEvent {
  delta?: string
  transcript?: string
  call_id?: string
  name?: string
  arguments?: string
  response?: { status?: string; status_details?: { error?: ServiceFailure } }
}

/** Longest time the model's reply text is held for the transcript of the speech it answers. */
export const TRANSCRIPT_WAIT_MS = 3000

/** A conversation message item of one side, or of the workspace as `system`. */
function message(role: 'user' | 'assistant' | 'system', text: string): Record<string, unknown> {
  return { type: 'conversation.item.create', item: { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] } }
}

/**
 * One OpenAI Realtime call: the data channel carries model events, function calls and their results. Workspace notes and
 * the memory enter the conversation as message items; an announced note also asks for a response. Notes are system
 * messages: as user messages their English turns the model's replies to English.
 */
export class RealtimeSession extends WebRtcCall<RealtimeEvent> {
  protected readonly service = 'OpenAI Realtime'
  protected readonly startedEvent = 'session.created'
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

  private flushOutputs(): void {
    if (this.responding || this.outputs.length === 0) return
    for (const output of this.outputs.splice(0)) this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', ...output } })
    this.send({ type: 'response.create' })
  }

  protected receive(event: RealtimeEvent): void {
    switch (event.type) {
      case 'input_audio_buffer.speech_stopped':
        this.awaiting = true
        this.cancelAwait?.()
        this.cancelAwait = this.deps.later(TRANSCRIPT_WAIT_MS, () => { this.releaseText() })
        break
      case 'conversation.item.input_audio_transcription.completed':
      case 'conversation.item.input_audio_transcription.failed':
        if (event.transcript?.trim()) this.events.onUserUtterance(event.transcript.trim())
        this.releaseText()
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
          this.close(this.failure(event.response.status_details?.error))
          return
        }
        if (event.response?.status === 'cancelled' && !this.interrupted) this.events.onInterrupted()
        // The reply's audio may still be playing; its end closes the turn.
        if (!this.playing) this.endTurn()
        this.flushOutputs()
        break
      case 'error':
        // An error of a running session concerns one command; the session stays open.
        console.warn(`dsh-livechat: ${this.failure(event.error)}`)
        break
    }
  }

  /** The transcript of the user's speech arrived, or is no longer waited for: hand on the reply text held for it. */
  private releaseText(): void {
    this.cancelAwait?.()
    this.awaiting = false
    for (const delta of this.held.splice(0)) this.events.onTranscript('model', delta)
  }

  /** The model's reply ended: generated, and played when the service reports playback. */
  private endTurn(): void {
    if (!this.open) return
    this.releaseText()
    this.open = false
    this.events.onSpeaking(false)
    this.events.onTurnComplete()
  }

  protected ended(): void { this.cancelAwait?.() }
}
