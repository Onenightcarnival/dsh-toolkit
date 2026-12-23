import { LIVE_SCREEN_SOCKET_API } from '../protocol.ts'
import { bytesToBase64 } from './base64.ts'
import { relayUrl } from './relay-socket.ts'
import type { ScreenCapture, ScreenEnd } from './screen.ts'

/** Capture by the desktop helper on the host. The first JPEG confirms the user's selection and a live capture. */
export class HelperScreen implements ScreenCapture {
  private socket?: WebSocket
  private finish?: () => void

  constructor(private readonly open = () => new WebSocket(relayUrl(LIVE_SCREEN_SOCKET_API))) {}

  start(frame: (jpeg: string) => void, ended: ScreenEnd): Promise<void> {
    return new Promise<void>((resolve) => {
      this.finish = resolve
      let socket: WebSocket
      try {
        socket = this.socket = this.open()
      } catch {
        ended('bridge')
        resolve()
        return
      }
      socket.binaryType = 'arraybuffer'
      socket.onmessage = ({ data }) => {
        if (this.socket !== socket) return
        if (!(data instanceof ArrayBuffer)) { ended('bridge'); return }
        frame(bytesToBase64(new Uint8Array(data)))
        resolve()
      }
      socket.onerror = () => { if (this.socket === socket) ended('bridge') }
      socket.onclose = ({ reason }) => {
        if (this.socket !== socket) return
        if (reason === 'stop') ended()
        else if (reason === 'denied' || reason === 'failed' || reason === 'unavailable') ended(reason)
        else ended('bridge')
      }
    })
  }

  stop(): void {
    const socket = this.socket
    this.socket = undefined
    this.finish?.()
    this.finish = undefined
    if (!socket) return
    socket.onmessage = socket.onerror = socket.onclose = null
    socket.close()
  }
}
