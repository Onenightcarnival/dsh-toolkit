import { realtimeTools } from '../instructions.ts'
import type { LiveFunctionCall } from '../protocol.ts'
import { withoutWordSpaces } from '../text.ts'
import type { SessionNote } from './controller.ts'
import { DuplexCall } from './duplex-call.ts'
import type { Side } from './utterances.ts'
import type { ServiceEvent } from './webrtc-call.ts'

interface GeminiDuplexEvent extends ServiceEvent {
  transcript_id?: string
  source?: string
  transcription_type?: string
  text?: string
  call_id?: string
  name?: string
  arguments?: unknown
  status?: string
}

/** Time after a change of the work before the functions describe it. */
export const STATE_DELAY_MS = 500

/** A message holds one event, or a list of them. */
type Message = { event_type?: string } | { events: ReadonlyArray<{ event_type?: string }> }

/**
 * One Gemini Live Duplex call. The voice model listens and speaks at the same time; the reasoning model of the service
 * calls the task functions. The service takes no text during a call, and the model speaks of the work only when asked:
 * a workspace note rewrites the state in the description of `task_status`. The service moves long calls to a new
 * connection now and then.
 */
export class GeminiDuplexSession extends DuplexCall<GeminiDuplexEvent> {
  protected readonly service = 'Gemini Live Duplex'
  protected readonly startedEvent = undefined
  protected override readonly channelLabel = 'events'
  /** Function calls that have no result yet. */
  private readonly calls = new Set<string>()
  /** Side of every open transcript. */
  private readonly transcripts = new Map<string, Side>()
  /** State of the work the functions describe next. */
  private state?: string
  private cancelUpdate?: () => void
  /** Latest text of each side. */
  private readonly said = new Map<Side, string>()

  respond(call: LiveFunctionCall, response: Record<string, unknown>): void {
    if (!this.calls.delete(call.id)) return
    this.send({ event_type: 'function_result', call_id: call.id, name: call.name, is_error: false, result: response })
  }

  /** Describe the work in the functions. Changes that follow each other closely make one update. */
  note({ state }: SessionNote): boolean {
    if (!this.started) return false
    this.state = state
    this.cancelUpdate?.()
    this.cancelUpdate = this.deps.later(STATE_DELAY_MS, () => { this.send({ event_type: 'interaction.update', tools: realtimeTools(this.state) }) })
    return true
  }

  protected override ended(): void {
    super.ended()
    this.cancelUpdate?.()
  }

  protected farewell(): void { this.send({ event_type: 'interaction.complete' }) }

  /** The service notices by itself that pictures arrive or stay out. */
  protected sharing(): void { /* Nothing to send. */ }

  protected override decode(text: string): readonly GeminiDuplexEvent[] {
    const message = JSON.parse(text) as Message
    const events = 'events' in message ? message.events : [message]
    return events.map(event => ({ ...event, type: event.event_type ?? '' }))
  }

  protected receive(event: GeminiDuplexEvent): void {
    switch (event.type) {
      case 'output.transcript.start':
        if (event.transcript_id !== undefined) this.transcripts.set(event.transcript_id, event.source === 'user' ? 'user' : 'model')
        break
      case 'output.transcript.delta':
        // Interim text is sent again in its final wording.
        if (event.transcription_type !== 'interim') this.transcribe(this.transcripts.get(event.transcript_id ?? '') ?? 'model', event.text ?? '')
        break
      case 'output.transcript.stop':
        this.transcripts.delete(event.transcript_id ?? '')
        break
      case 'function_call':
        this.functionCall(event)
        break
      case 'interaction.requires_reconnection':
        this.transcripts.clear()
        this.reconnect()
        break
      case 'interaction.status_update':
        if (event.status === 'failed') this.close(this.complaint ?? this.failure({ message: 'the session failed' }))
        break
      case 'interaction.completed':
      case 'interaction.cancelled':
        this.close(this.complaint)
        break
      case 'error':
        this.complaint = this.failure(event.error)
        console.warn(`dsh-livechat: ${this.complaint}`)
        break
    }
  }

  private transcribe(side: Side, fragment: string): void {
    const text = withoutWordSpaces(fragment, this.said.get(side))
    if (text !== '') this.said.set(side, text)
    this.utterances.add(side, text)
  }

  private functionCall({ call_id: id, name, arguments: args }: GeminiDuplexEvent): void {
    if (!id || !name) return
    this.calls.add(id)
    this.events.onFunctionCall({ id, name, args: typeof args === 'object' && args !== null && !Array.isArray(args) ? args as Record<string, unknown> : {} })
  }
}
