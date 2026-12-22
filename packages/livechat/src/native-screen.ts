import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'

const MAX_FRAME = 1024 * 1024

/** Each stdout record is a little-endian byte count followed by one JPEG. */
export class FrameReader {
  private readonly header = Buffer.alloc(4)
  private filled = 0
  private jpeg?: Buffer

  push(chunk: Buffer, emit: (jpeg: Buffer) => void): void {
    let offset = 0
    while (offset < chunk.length) {
      const target = this.jpeg ?? this.header
      const count = Math.min(target.length - this.filled, chunk.length - offset)
      chunk.copy(target, this.filled, offset, offset + count)
      offset += count
      this.filled += count
      if (this.filled < target.length) return
      this.filled = 0
      if (!this.jpeg) {
        const size = this.header.readUInt32LE()
        if (size < 4 || size > MAX_FRAME) throw new Error('Invalid capture frame size')
        this.jpeg = Buffer.allocUnsafe(size)
      } else {
        if (target.readUInt16BE(0) !== 0xffd8 || target.readUInt16BE(target.length - 2) !== 0xffd9) throw new Error('Invalid JPEG')
        this.jpeg = undefined
        emit(target)
      }
    }
  }
}

function launch(): ChildProcessWithoutNullStreams {
  const executable = fileURLToPath(new URL('./dsh-screen-win32-x64.exe', import.meta.url))
  return spawn(executable, [], {
    shell: false, stdio: 'pipe',
    env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
  })
}

/** One authenticated socket per picker. The helper receives no credentials or source identifiers. */
export function nativeScreen(socket: WebSocket, start = launch): void {
  const reader = new FrameReader()
  let child: ChildProcessWithoutNullStreams | undefined
  let closed = false
  let alive = true

  function finish(reason: string): void {
    if (closed) return
    closed = true
    clearInterval(heartbeat)
    if (child) {
      child.stdin.end()
      if (child.exitCode === null && !child.killed) child.kill()
    }
    if (socket.readyState === WebSocket.OPEN) socket.close(1000, reason)
  }

  const heartbeat = setInterval(() => {
    if (!alive || socket.readyState !== WebSocket.OPEN) { finish('bridge'); return }
    alive = false
    socket.ping()
  }, 10_000)
  socket.on('pong', () => { alive = true })
  socket.once('close', () => { finish('stop') })
  socket.once('error', () => { finish('bridge') })
  socket.once('message', () => { finish('stop') })

  try {
    child = start()
    child.once('error', () => { finish('unavailable') })
    child.stdin.on('error', () => { finish('failed') })
    child.stderr.resume()
    child.stdout.on('error', () => { finish('failed') })
    child.stdout.on('data', (data: Buffer) => {
      if (closed) return
      try {
        reader.push(data, (jpeg) => {
          if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 65536) socket.send(jpeg, { binary: true })
        })
      } catch { finish('failed') }
    })
    child.once('close', (code) => {
      const reasons = ['stop', 'stop', 'denied', 'unavailable']
      finish(reasons[code ?? -1] ?? 'failed')
    })
  } catch { finish('unavailable') }
}
