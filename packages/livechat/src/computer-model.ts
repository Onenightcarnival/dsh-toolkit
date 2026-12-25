/** The model that operates the computer, over one Responses WebSocket: each turn sends only what is new. */
import { WebSocket } from 'ws'

export type InputItem = Readonly<Record<string, unknown>>

/** An item of the model's output, with the fields a run reads. */
export interface OutputItem {
  readonly type: string
  readonly call_id?: string
  readonly name?: string
  readonly arguments?: string
  readonly actions?: readonly unknown[]
  readonly pending_safety_checks?: ReadonlyArray<{ readonly id: string; readonly message?: string | null }>
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>
}

export interface ComputerModel {
  /** The output of the next turn. */
  next(input: readonly InputItem[]): Promise<readonly OutputItem[]>
  close(): void
}

interface ServerEvent {
  type: string
  response?: { id: string; output: OutputItem[]; error?: { message?: string } | null; incomplete_details?: { reason?: string } | null }
  error?: { code?: string; message?: string }
}

/** Time one turn may take. */
const TURN_TIMEOUT_MS = 90_000

/** Address of the Responses WebSocket under an API root. */
export function responsesURL(baseURL: string): string {
  return `${baseURL.replace(/^http/, 'ws')}/v1/responses`
}

export class ResponsesModel implements ComputerModel {
  private readonly socket: WebSocket
  private readonly opened: Promise<void>
  private previous?: string
  private settle?: { resolve: (output: readonly OutputItem[]) => void; reject: (error: Error) => void }

  /**
   * @param request - fields every turn repeats: the model, its instructions and tools.
   * @param key - API key; it stays out of errors.
   */
  constructor(url: string, private readonly key: string, private readonly request: Readonly<Record<string, unknown>>) {
    const socket = this.socket = new WebSocket(url, { headers: { authorization: `Bearer ${key}` }, handshakeTimeout: 20_000, perMessageDeflate: false })
    this.opened = new Promise((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('unexpected-response', (_request, response) => {
        response.resume()
        reject(new Error(`OpenAI HTTP ${String(response.statusCode)}`))
        socket.terminate()
      })
      socket.once('error', (error) => { reject(this.clean(error.message)) })
    })
    this.opened.catch(() => undefined)
    socket.on('error', (error) => { this.fail(this.clean(error.message)) })
    socket.on('close', (code) => { this.fail(new Error(`OpenAI closed the connection (${String(code)})`)) })
    socket.on('message', (data: Buffer) => { this.receive(JSON.parse(data.toString()) as ServerEvent) })
  }

  async next(input: readonly InputItem[]): Promise<readonly OutputItem[]> {
    await this.opened
    const turn = new Promise<readonly OutputItem[]>((resolve, reject) => { this.settle = { resolve, reject } })
    const timer = setTimeout(() => { this.fail(new Error('the model did not answer in time')) }, TURN_TIMEOUT_MS)
    // The screen is not stored: the connection keeps the conversation.
    this.socket.send(JSON.stringify({ type: 'response.create', ...this.request, store: false, input, ...(this.previous === undefined ? {} : { previous_response_id: this.previous }) }))
    try { return await turn } finally { clearTimeout(timer) }
  }

  close(): void {
    this.fail(new Error('the run has ended'))
    this.socket.on('error', () => undefined)
    this.socket.terminate()
  }

  private clean(message: string): Error { return new Error(message.replaceAll(this.key, '[redacted]').slice(0, 300)) }

  private fail(error: Error): void {
    this.settle?.reject(error)
    this.settle = undefined
  }

  private receive({ type, response, error }: ServerEvent): void {
    if (type === 'error') { this.fail(this.clean(['OpenAI', error?.code, error?.message].filter(Boolean).join(' · '))) }
    if (type === 'response.failed' || type === 'response.incomplete') {
      this.fail(this.clean(`OpenAI · ${response?.error?.message ?? response?.incomplete_details?.reason ?? type}`))
    }
    if (type !== 'response.completed' || response === undefined) return
    this.previous = response.id
    this.settle?.resolve(response.output)
    this.settle = undefined
  }
}
