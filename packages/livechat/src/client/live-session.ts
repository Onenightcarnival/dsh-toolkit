/**
 * One Gemini Live call over its WebSocket: setup, realtime audio in, audio and
 * transcripts out, interruption, and reconnection with the resumption handle
 * when the server announces or causes a disconnect.
 */
import { base64ToBytes, bytesToBase64 } from './base64.ts'

/** The WebSocket surface the call uses. */
export interface SocketLike {
  binaryType: string
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number; reason: string }) => void) | null
  send(data: string): void
  close(): void
}

/** What the host returns to open a connection. */
export interface Ticket {
  readonly url: string
  /** `{ setup: … }` without a resumption handle. */
  readonly setup: Record<string, unknown>
  /** Unix milliseconds after which the ticket's token is rejected. */
  readonly expiresAt: number
}

/** `connecting`: first connection. `live`: audio flows. `reconnecting`: resuming. `closed`: over, with the reason when it failed. */
export type LiveState = 'connecting' | 'live' | 'reconnecting' | 'closed'

export interface LiveSessionDeps {
  /** Request a ticket from the host. */
  ticket(): Promise<Ticket>
  /** Open a socket. */
  open(url: string): SocketLike
  /** Current Unix milliseconds. */
  now(): number
  /** Resolve after a delay. */
  delay(ms: number): Promise<void>
  onState(state: LiveState, error?: string): void
  /** Reply audio: 16-bit mono PCM at `sampleRate`. */
  onAudio(bytes: Uint8Array, sampleRate: number): void
  /** The user's speech cut the reply off; queued audio is obsolete. */
  onInterrupted(): void
  /** Transcript text of one side, in arrival order. */
  onTranscript(role: 'user' | 'model', text: string): void
  /** The model finished its turn. */
  onTurnComplete(): void
  /** The model called a declared function. */
  onToolCall(call: ToolCall): void
  /** The model withdrew function calls it no longer waits for. */
  onToolCancel(ids: readonly string[]): void
}

/** One function call of the model. */
export interface ToolCall {
  readonly id: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
}

/** Sample rate of microphone audio sent to the model. */
export const INPUT_SAMPLE_RATE = 16000
const INPUT_MIME = `audio/pcm;rate=${String(INPUT_SAMPLE_RATE)}`
const DEFAULT_OUTPUT_SAMPLE_RATE = 24000
/** Reconnections attempted after an unannounced close. */
const MAX_RECONNECTS = 3
const RECONNECT_DELAY_MS = 600
/** A ticket this close to expiry is not reused. */
const TICKET_MARGIN_MS = 60_000

interface ServerContent {
  modelTurn?: { parts?: Array<{ inlineData?: { mimeType?: unknown; data?: unknown } }> }
  interrupted?: unknown
  turnComplete?: unknown
  inputTranscription?: { text?: unknown }
  outputTranscription?: { text?: unknown }
}

interface ServerMessage {
  setupComplete?: unknown
  serverContent?: ServerContent
  sessionResumptionUpdate?: { newHandle?: unknown; resumable?: unknown }
  goAway?: unknown
  toolCall?: { functionCalls?: Array<{ id?: unknown; name?: unknown; args?: unknown }> }
  toolCallCancellation?: { ids?: unknown }
}

function sampleRateOf(mimeType: unknown): number {
  const match = typeof mimeType === 'string' ? /rate=(\d+)/.exec(mimeType) : null
  const rate = match === null ? Number.NaN : Number(match[1])
  return Number.isInteger(rate) && rate >= 8000 && rate <= 192_000 ? rate : DEFAULT_OUTPUT_SAMPLE_RATE
}

/**
 * Decode one socket frame into its JSON message.
 * @param data - frame payload: text or UTF-8 bytes.
 * @returns the message, or undefined when the frame is not a JSON object.
 */
export function decodeFrame(data: unknown): ServerMessage | undefined {
  let text: string
  if (typeof data === 'string') text = data
  else if (data instanceof ArrayBuffer) text = new TextDecoder().decode(data)
  else if (ArrayBuffer.isView(data)) text = new TextDecoder().decode(data)
  else return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined
  } catch {
    return undefined
  }
}

export class LiveSession {
  private readonly deps: LiveSessionDeps
  private socket: SocketLike | undefined
  private ticket: Ticket | undefined
  private handle: string | undefined
  /** Bumped by every connection attempt and by `stop`; stale callbacks compare against it. */
  private generation = 0
  private ready = false
  private everLive = false
  private stopped = false
  private reconnects = 0
  private connections = 0

  constructor(deps: LiveSessionDeps) {
    this.deps = deps
  }

  /** Open the call. */
  start(): void {
    this.deps.onState('connecting')
    void this.connect()
  }

  /** End the call. `onState('closed')` follows without an error. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.generation += 1
    this.ready = false
    this.release()
    this.deps.onState('closed')
  }

  /**
   * Send microphone audio; dropped while the connection is not live.
   * @param pcm - little-endian 16-bit mono PCM at 16 kHz.
   */
  sendAudio(pcm: Uint8Array): void {
    if (!this.ready) return
    this.socket?.send(JSON.stringify({ realtimeInput: { audio: { data: bytesToBase64(pcm), mimeType: INPUT_MIME } } }))
  }

  /** Number of connections that went live; a function call belongs to the connection it arrived on. */
  get connection(): number {
    return this.connections
  }

  /**
   * Answer a function call.
   * @param call - the call being answered.
   * @param response - result object handed to the model.
   * @returns false while the connection is not live.
   */
  respond(call: Pick<ToolCall, 'id' | 'name'>, response: Record<string, unknown>): boolean {
    if (!this.ready || this.socket === undefined) return false
    this.socket.send(JSON.stringify({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response }] } }))
    return true
  }

  /**
   * Send text to the model as user input.
   * @param text - the text.
   * @returns false while the connection is not live.
   */
  sendText(text: string): boolean {
    if (!this.ready || this.socket === undefined) return false
    this.socket.send(JSON.stringify({ realtimeInput: { text } }))
    return true
  }

  /** Tell the model the microphone stream paused, so it flushes what it buffered. */
  pauseAudio(): void {
    if (!this.ready) return
    this.socket?.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }))
  }

  private release(): void {
    const { socket } = this
    this.socket = undefined
    if (socket === undefined) return
    socket.onopen = null
    socket.onmessage = null
    socket.onclose = null
    try { socket.close() } catch { /* already closed */ }
  }

  private fail(reason: string): void {
    this.stopped = true
    this.generation += 1
    this.ready = false
    this.release()
    this.deps.onState('closed', reason)
  }

  private async connect(): Promise<void> {
    const generation = ++this.generation
    let ticket = this.ticket
    if (ticket === undefined || ticket.expiresAt - this.deps.now() < TICKET_MARGIN_MS) {
      try {
        ticket = await this.deps.ticket()
      } catch (error) {
        if (generation === this.generation) this.fail(error instanceof Error ? error.message : String(error))
        return
      }
      if (generation !== this.generation) return
      this.ticket = ticket
    }
    const socket = this.deps.open(ticket.url)
    this.socket = socket
    socket.binaryType = 'arraybuffer'
    const setup = ticket.setup.setup as Record<string, unknown> | undefined
    socket.onopen = () => {
      if (generation !== this.generation) return
      socket.send(JSON.stringify({ setup: { ...setup, sessionResumption: this.handle === undefined ? {} : { handle: this.handle } } }))
    }
    socket.onmessage = (event) => {
      if (generation !== this.generation) return
      const message = decodeFrame(event.data)
      if (message !== undefined) this.receive(message)
    }
    socket.onclose = (event) => {
      if (generation === this.generation) this.closed(event.code, event.reason)
    }
  }

  private receive(message: ServerMessage): void {
    if (message.setupComplete !== undefined) {
      this.ready = true
      this.everLive = true
      this.reconnects = 0
      this.connections += 1
      this.deps.onState('live')
    }
    const update = message.sessionResumptionUpdate
    if (update?.resumable === true && typeof update.newHandle === 'string' && update.newHandle !== '') this.handle = update.newHandle
    const content = message.serverContent
    if (content !== undefined) this.receiveContent(content)
    for (const call of message.toolCall?.functionCalls ?? []) {
      if (typeof call.id !== 'string' || typeof call.name !== 'string') continue
      const args = typeof call.args === 'object' && call.args !== null ? call.args as Record<string, unknown> : {}
      this.deps.onToolCall({ id: call.id, name: call.name, args })
    }
    const cancelled = message.toolCallCancellation?.ids
    if (Array.isArray(cancelled)) this.deps.onToolCancel(cancelled.filter((id): id is string => typeof id === 'string'))
    if (message.goAway !== undefined) this.resume()
  }

  private receiveContent(content: ServerContent): void {
    if (content.interrupted === true) this.deps.onInterrupted()
    for (const part of content.modelTurn?.parts ?? []) {
      const data = part.inlineData?.data
      if (typeof data === 'string' && data !== '') this.deps.onAudio(base64ToBytes(data), sampleRateOf(part.inlineData?.mimeType))
    }
    const heard = content.inputTranscription?.text
    if (typeof heard === 'string' && heard !== '') this.deps.onTranscript('user', heard)
    const said = content.outputTranscription?.text
    if (typeof said === 'string' && said !== '') this.deps.onTranscript('model', said)
    if (content.turnComplete === true) this.deps.onTurnComplete()
  }

  /** The server announced the end of this connection: move to a new one that resumes the session. */
  private resume(): void {
    this.ready = false
    this.release()
    this.deps.onState('reconnecting')
    void this.connect()
  }

  /** The connection closed without `stop`: resume a call that was live, fail one that never was. */
  private closed(code: number, reason: string): void {
    // A connection refused before its setup completed may have spent its ticket.
    if (!this.ready) this.ticket = undefined
    this.ready = false
    this.socket = undefined
    const detail = reason === '' ? `connection closed (${String(code)})` : `${reason} (${String(code)})`
    if (!this.everLive || this.reconnects >= MAX_RECONNECTS) {
      this.fail(detail)
      return
    }
    this.reconnects += 1
    const generation = ++this.generation
    this.deps.onState('reconnecting')
    void this.deps.delay(RECONNECT_DELAY_MS * this.reconnects).then(() => {
      if (generation === this.generation) void this.connect()
    })
  }
}
