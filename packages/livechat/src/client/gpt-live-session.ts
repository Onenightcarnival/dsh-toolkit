import { NOTE_PREFIX } from '../instructions.ts'
import type { LiveFunctionCall } from '../protocol.ts'
import type { SessionNote } from './controller.ts'
import { DuplexCall } from './duplex-call.ts'
import { noteTurn } from './notes.ts'
import { parseArguments, type ServiceEvent, type ServiceFailure } from './webrtc-call.ts'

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

/** Parts of a text of at most {@link CONTEXT_CHARS} characters. */
function parts(text: string): string[] {
  const chars = Array.from(text)
  return Array.from({ length: Math.ceil(chars.length / CONTEXT_CHARS) }, (_, index) => chars.slice(index * CONTEXT_CHARS, (index + 1) * CONTEXT_CHARS).join(''))
}

/**
 * One GPT-Live call. The voice model listens and speaks at the same time and delegates requests; the backend model of
 * the session takes them and calls the task functions, whose results continue its response. Workspace notes enter the
 * voice model's context at any time: an announced one as commentary it tells the user, any other one as silent context.
 */
export class GptLiveSession extends DuplexCall<GptLiveEvent> {
  protected readonly service = 'GPT-Live'
  protected readonly startedEvent = 'session.started'
  /** Function calls of the backend that have no result yet. */
  private readonly calls = new Set<string>()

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

  protected farewell(): void { this.send({ type: 'session.close' }) }

  protected sharing(on: boolean): void {
    this.context('instructions', on
      ? 'The user is sharing the screen now. Use the new pictures as the current view. Do not announce this change.'
      : 'The user stopped sharing the screen. Treat earlier pictures as history; you have no live view now. Do not announce this change.')
  }

  protected receive(event: GptLiveEvent): void {
    switch (event.type) {
      case 'session.input_transcript.delta':
        this.utterances.add('user', event.delta ?? '', event.start_ms, event.end_ms)
        break
      case 'session.output_transcript.delta':
        this.utterances.add('model', event.delta ?? '', event.start_ms, event.end_ms)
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
}
