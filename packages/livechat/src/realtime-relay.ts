import { WebSocket, type RawData } from 'ws'
import type { doubaoSetup } from './doubao.ts'
import { qwenRefusal, type qwenLiveSetup, type qwenSetup } from './qwen.ts'

const BUFFER_LIMIT = 2 * 1024 * 1024

export function relayError(browser: WebSocket, message: string): void {
  if (browser.readyState !== WebSocket.OPEN) return
  browser.send(JSON.stringify({ type: 'error', error: { message } }))
  browser.close(1011)
}

/** Bridge one browser to one realtime session. Closing either connection releases the other. */
export function relayRealtime(browser: WebSocket, url: string, key: string, setup: ReturnType<typeof qwenSetup | typeof qwenLiveSetup | typeof doubaoSetup>): void {
  const doubao = setup.type === 'session.create'
  const provider = doubao ? 'Volcengine' : 'Bailian'
  const upstream = new WebSocket(url, {
    headers: doubao ? { 'X-Api-Key': key } : { authorization: `Bearer ${key}` },
    handshakeTimeout: 20_000, maxPayload: BUFFER_LIMIT, perMessageDeflate: false,
  })
  let initialized = false
  if (doubao) upstream.once('open', () => {
    initialized = true
    upstream.send(JSON.stringify(setup))
  })
  const fail = (reason: string): void => {
    relayError(browser, reason)
    upstream.terminate()
  }

  const forward = (target: WebSocket, data: RawData): void => {
    if (target.readyState !== WebSocket.OPEN) return
    if (target.bufferedAmount > BUFFER_LIMIT) { fail(provider + ' WebSocket relay buffer is full'); return }
    target.send(data, { binary: false })
  }

  upstream.on('message', (data: Buffer, binary) => {
    if (binary) { fail('Expected a ' + provider + ' JSON event'); return }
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
    if (binary || !initialized) { fail('Unexpected ' + provider + ' client frame'); return }
    if (doubao && upstream.bufferedAmount > 64 * 1024 && data.subarray(0, 48).toString().includes('input_image_buffer.append')) return
    forward(upstream, data)
  })

  upstream.on('unexpected-response', (_request, response) => {
    const chunks: Buffer[] = []
    let length = 0
    const header = doubao ? response.headers['x-tt-logid'] : response.headers['x-request-id'] ?? response.headers['x-acs-request-id']
    const refused = (): void => {
      const status = response.statusCode ?? 502
      const body = Buffer.concat(chunks).toString()
      const id = typeof header === 'string' ? header : undefined
      if (!doubao) { fail(qwenRefusal(status, id, body, key)); return }
      let fields: { message?: unknown; error?: { message?: unknown } } | undefined
      try { fields = JSON.parse(body) as typeof fields } catch { /* Non-JSON gateway response. */ }
      const message = fields?.error?.message ?? fields?.message
      const detail = typeof message === 'string' ? message.replaceAll(key, '[redacted]').slice(0, 250) : ''
      fail(['Volcengine HTTP ' + String(status), detail, id].filter(Boolean).join(' · '))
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
    relayError(browser, `${provider} closed the connection (${String(code)}) ${reason.toString().replaceAll(key, '[redacted]')}`.trim())
  })
  // Keep a muted call active through idle TCP proxies and detect a lost upstream.
  let alive = true
  upstream.on('pong', () => { alive = true })
  const heartbeat = setInterval(() => {
    if (upstream.readyState !== WebSocket.OPEN) return
    if (!alive) { fail(provider + ' WebSocket heartbeat timed out'); return }
    alive = false
    upstream.ping()
  }, 30_000)
  browser.once('close', () => {
    clearInterval(heartbeat)
    upstream.close(1000)
  })
}
