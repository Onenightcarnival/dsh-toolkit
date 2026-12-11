import { WebSocket, type RawData } from 'ws'
import { qwenRefusal, type qwenSetup } from './qwen.ts'

const BUFFER_LIMIT = 2 * 1024 * 1024

export function qwenRelayError(browser: WebSocket, message: string): void {
  if (browser.readyState !== WebSocket.OPEN) return
  browser.send(JSON.stringify({ type: 'error', error: { message } }))
  browser.close(1011)
}

/** Bridge one browser to one Bailian session. Closing either connection releases the other. */
export function relayQwen(browser: WebSocket, url: string, key: string, setup: ReturnType<typeof qwenSetup>): void {
  const upstream = new WebSocket(url, {
    headers: { authorization: `Bearer ${key}` },
    handshakeTimeout: 20_000, maxPayload: BUFFER_LIMIT, perMessageDeflate: false,
  })
  let initialized = false
  const fail = (reason: string): void => {
    qwenRelayError(browser, reason)
    upstream.terminate()
  }

  const forward = (target: WebSocket, data: RawData): void => {
    if (target.readyState !== WebSocket.OPEN) return
    if (target.bufferedAmount > BUFFER_LIMIT) { fail('Qwen WebSocket relay buffer is full'); return }
    target.send(data, { binary: false })
  }

  upstream.on('message', (data: Buffer, binary) => {
    if (binary) { fail('Expected a Bailian JSON event'); return }
    if (!initialized) {
      let event: { type?: string }
      try { event = JSON.parse(data.toString()) as typeof event } catch { fail('Invalid Bailian event'); return }
      if (event.type === 'session.created') {
        initialized = true
        upstream.send(JSON.stringify(setup))
      }
    }
    forward(browser, data)
  })
  browser.on('message', (data: Buffer, binary) => {
    if (binary || !initialized) { fail('Unexpected Qwen client frame'); return }
    forward(upstream, data)
  })

  upstream.on('unexpected-response', (_request, response) => {
    const chunks: Buffer[] = []
    let length = 0
    const header = response.headers['x-request-id'] ?? response.headers['x-acs-request-id']
    const refused = (): void => {
      fail(qwenRefusal(response.statusCode ?? 502, typeof header === 'string' ? header : undefined, Buffer.concat(chunks).toString(), key))
    }
    response.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > 16_384) { refused(); response.destroy(); return }
      chunks.push(chunk)
    })
    response.once('end', refused)
    response.once('error', refused)
  })
  upstream.on('error', (error: Error) => { fail(error.message.replaceAll(key, '[redacted]')) })
  upstream.on('close', (code, reason) => {
    qwenRelayError(browser, `Bailian closed the connection (${String(code)}) ${reason.toString().replaceAll(key, '[redacted]')}`.trim())
  })
  // Keep a muted call active through idle TCP proxies and detect a lost upstream.
  let alive = true
  upstream.on('pong', () => { alive = true })
  const heartbeat = setInterval(() => {
    if (upstream.readyState !== WebSocket.OPEN) return
    if (!alive) { fail('Bailian WebSocket heartbeat timed out'); return }
    alive = false
    upstream.ping()
  }, 30_000)
  browser.once('close', () => {
    clearInterval(heartbeat)
    upstream.close(1000)
  })
}
