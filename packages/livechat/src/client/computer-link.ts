import { LIVE_COMPUTER_SOCKET_API, type ComputerEvent, type ComputerMessage } from '../protocol.ts'
import { relayUrl } from './relay-socket.ts'

/** A task on the user's computer that runs on the host for as long as its connection lasts. */
export class ComputerLink {
  private readonly socket: WebSocket
  private readonly early: ComputerMessage[] = []

  /** @param onEvent - receives the events of the run; the last one is `done`, `failed` or `stopped`. */
  constructor(private readonly onEvent: (event: ComputerEvent) => void, open = () => new WebSocket(relayUrl(LIVE_COMPUTER_SOCKET_API))) {
    const socket = this.socket = open()
    socket.onopen = () => { for (const message of this.early.splice(0)) socket.send(JSON.stringify(message)) }
    socket.onmessage = ({ data }) => {
      let event: ComputerEvent | { type: 'error'; error?: { message?: string } }
      try { event = JSON.parse(String(data)) as typeof event } catch { return }
      if (event.type === 'error') this.end({ type: 'failed', text: event.error?.message ?? 'the host refused the task' })
      else if (event.type === 'step' || event.type === 'ask') this.onEvent(event)
      else this.end(event)
    }
    socket.onclose = ({ reason }) => { this.end({ type: 'failed', text: reason || 'the connection to the host was lost' }) }
  }

  /** The goal of the task, then answers and additions of the user. */
  say(message: ComputerMessage): void {
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(message))
    else this.early.push(message)
  }

  /** Stop the task; no event follows. */
  stop(): void {
    this.socket.onopen = this.socket.onmessage = this.socket.onclose = null
    this.socket.close()
  }

  private end(event: ComputerEvent): void {
    this.stop()
    this.onEvent(event)
  }
}
