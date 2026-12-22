import { NOTE_PREFIX } from '../instructions.ts'
import { LIVE_DOUBAO_SOCKET_API, type InteractionMode, type LiveFunctionCall } from '../protocol.ts'
import { relayUrl } from './relay-socket.ts'
import { base64ToBytes, bytesToBase64 } from './base64.ts'
import type { SessionEvents, SessionLike, SessionNote } from './controller.ts'
import { noteTurn, type MemoryTurn } from './notes.ts'

interface ToolItem {
  call_id: string
  name: string
  arguments: string
}

interface DoubaoEvent {
  type: string
  text?: string
  transcript?: string
  delta?: string
  items?: ToolItem[]
  error?: { code?: string; message?: string }
  message?: string
  status_code?: number
}

interface Batch {
  ids: string[]
  results: Map<string, string>
}

function parseArgs(raw: string): Record<string, unknown> | undefined {
  try {
    const args: unknown = JSON.parse(raw)
    if (args && typeof args === 'object' && !Array.isArray(args)) return args as Record<string, unknown>
  } catch { /* Invalid arguments return an error to the model. */ }
  return undefined
}

export class DoubaoSession implements SessionLike {
  readonly separateNotes = true
  readonly framesPerMessage = 1
  private socket?: WebSocket
  private timer?: ReturnType<typeof setTimeout>
  private live = false
  private closed = false
  private muted = false
  private announcing = false
  private serial = 0
  private transcribing = false
  private heldText = ''
  private textTimer?: ReturnType<typeof setTimeout>
  private responding = false
  private readonly batches = new Map<string, Batch>()
  private readonly seen = new Set<string>()

  constructor(private readonly events: SessionEvents, private readonly open = () => new WebSocket(relayUrl(LIVE_DOUBAO_SOCKET_API))) {}

  start(): void {
    try {
      const socket = this.socket = this.open()
      this.timer = setTimeout(() => { this.close('SeedRealtime setup timed out') }, 35_000)
      socket.onclose = ({ code, reason }) => { this.close(reason || `SeedRealtime closed (${String(code)})`) }
      socket.onerror = () => { this.close('Could not connect to the local SeedRealtime relay') }
      socket.onmessage = ({ data }) => {
        if (this.closed || typeof data !== 'string') return
        try { this.receive(JSON.parse(data) as DoubaoEvent) } catch { this.close('Invalid SeedRealtime event') }
      }
    } catch (error) {
      const reason = error instanceof DOMException ? error.name : 'DSH WebSocket host unavailable'
      this.close('Could not open the local SeedRealtime relay · ' + reason)
    }
  }

  stop(): void {
    if (this.live) this.send({ type: 'session.close' })
    this.close()
  }

  private close(reason?: string): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.textTimer)
    this.live = false
    clearTimeout(this.timer)
    if (this.socket) {
      this.socket.onmessage = this.socket.onerror = this.socket.onclose = null
      this.socket.close()
    }
    this.events.onState('closed', reason)
  }

  private send(event: Record<string, unknown>): boolean {
    const socket = this.socket
    if (!this.live || !socket || socket.readyState !== socket.OPEN) return false
    if (socket.bufferedAmount > 1024 * 1024) { this.close('SeedRealtime send buffer is full'); return false }
    socket.send(JSON.stringify(event))
    return true
  }

  sendAudio(pcm: Uint8Array): void {
    if (!this.muted) this.send({ type: 'input_audio_buffer.append', audio: bytesToBase64(pcm) })
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return
    this.muted = muted
    this.send({ type: muted ? 'input_audio_mute.commit' : 'input_audio_unmute.commit' })
  }

  sendVideoFrame(image: string): void {
    if (this.socket && this.socket.bufferedAmount < 64 * 1024) this.send({ type: 'input_image_buffer.append', image })
  }

  /** Context items are complete user/assistant pairs. */
  private context(text: string): boolean {
    const item = (role: string, value: string) => ({
      type: 'message', id: String(++this.serial), role, content: [{ type: 'input_text', text: value }],
    })
    return this.send({ type: 'conversation.item.create', items: [
      item('user', text), item('assistant', 'Noted.'),
    ] })
  }

  seed(turns: readonly MemoryTurn[]): boolean {
    return turns.length > 0 && this.context(NOTE_PREFIX + ' Earlier calls for recall only. ' + JSON.stringify(turns))
  }

  note(note: SessionNote, mode: InteractionMode): boolean {
    if (mode === 'duplex') return this.context(noteTurn(note))
    if (this.responding || this.announcing || !this.context(NOTE_PREFIX + ' ' + note.text)) return false
    if (note.announce) {
      this.announcing = true
      this.send({ type: 'speech_text_buffer.replacement.commit', speech_id: String(++this.serial), text: note.spoken ?? note.text })
    }
    return true
  }

  private calls(items: ToolItem[]): void {
    const pending = items.filter(({ call_id: id, name }) => {
      if (!id || !name || this.seen.has(id)) return false
      this.seen.add(id)
      return true
    })
    const batch: Batch = { ids: pending.map(item => item.call_id), results: new Map() }
    for (const { call_id: id, name, arguments: raw } of pending) {
      this.batches.set(id, batch)
      const args = parseArgs(raw)
      if (args) this.events.onFunctionCall({ id, name, args })
      else this.respond({ id, name, args: {} }, { error: 'Invalid function arguments' })
    }
  }

  respond(call: LiveFunctionCall, response: Record<string, unknown>): void {
    const batch = this.batches.get(call.id)
    if (!batch) return
    this.batches.delete(call.id)
    batch.results.set(call.id, JSON.stringify(response))
    if (batch.ids.length !== batch.results.size) return
    this.send({
      type: 'conversation.item.create',
      items: batch.ids.map(id => ({ role: 'tool', call_id: id, content: [{ type: 'input_text', text: batch.results.get(id) }] })),
    })
  }

  private releaseText(): void {
    clearTimeout(this.textTimer)
    this.textTimer = undefined
    if (this.heldText) this.events.onTranscript('model', this.heldText)
    this.heldText = ''
  }

  private receive(event: DoubaoEvent): void {
    switch (event.type) {
      case 'error':
        this.close(['SeedRealtime', event.error?.code ?? event.status_code, event.error?.message ?? event.message].filter(Boolean).join(' · '))
        break
      case 'session.closed':
        this.close()
        break
      case 'session.created':
        if (this.live) return
        clearTimeout(this.timer)
        this.live = true
        if (this.muted) this.send({ type: 'input_audio_mute.commit' })
        this.events.onState('live')
        break
      case 'conversation.item.input_audio_transcription.started':
        this.transcribing = true
        break
      case 'conversation.item.input_audio_transcription.failed':
      case 'conversation.item.input_audio_transcription.completed': {
        this.transcribing = false
        const text = event.text || event.transcript
        if (event.type === 'conversation.item.input_audio_transcription.completed' && text) this.events.onUserUtterance(text)
        this.releaseText()
        break
      }
      case 'response.output_audio.done':
        if (this.announcing && !this.responding) {
          this.announcing = false
          this.events.onTurnComplete()
        }
        break
      case 'response.created':
        this.responding = true
        if (this.transcribing && this.textTimer === undefined) {
          this.textTimer = setTimeout(() => { this.releaseText() }, 3000)
        }
        break
      case 'response.canceled':
      case 'response.done':
        if (!this.responding && !this.announcing) return
        this.releaseText()
        this.announcing = false
        this.responding = false
        if (event.type === 'response.canceled') this.events.onInterrupted()
        this.events.onTurnComplete()
        break
      case 'response.output_audio.delta':
        if ((this.responding || this.announcing) && event.delta) this.events.onAudio(base64ToBytes(event.delta), 24000)
        break
      case 'response.output_text.delta':
        if (!this.responding || !event.delta) return
        if (this.textTimer === undefined) this.events.onTranscript('model', event.delta)
        else this.heldText += event.delta
        break
      case 'response.function_call_arguments.done':
        this.calls(event.items ?? [])
        break
    }
  }
}
