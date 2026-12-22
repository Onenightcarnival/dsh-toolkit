import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { doubaoSetup } from '../src/doubao.ts'
import { DEFAULT_SETTINGS } from '../src/protocol.ts'
import { qwenSetup } from '../src/qwen.ts'
import { relayRealtime } from '../src/realtime-relay.ts'

test('Qwen relay authenticates upstream, configures it, forwards text frames both ways and hangs up', { timeout: 5000 }, async (t) => {
  const servers = await Promise.all([listen(), listen()])
  const [relay, service] = servers
  t.after(() => {
    for (const server of servers) {
      for (const ws of server.clients) ws.terminate()
      server.close()
    }
  })
  const setup = qwenSetup(DEFAULT_SETTINGS, true)
  const audio = { type: 'input_audio_buffer.append', audio: 'AQI=' }
  const reply = { type: 'response.audio.delta', delta: 'AwQ=' }
  const received: string[] = []
  let auth: string | undefined
  const ended = new Promise<number>((resolve) => {
    service.on('connection', (upstream, req) => {
      auth = req.headers.authorization
      upstream.once('close', resolve)
      upstream.on('message', (data: Buffer, binary) => {
        assert.equal(binary, false)
        received.push(data.toString())
        upstream.send(JSON.stringify(received.length === 1 ? { type: 'session.updated' } : reply))
      })
      upstream.send('{"type":"session.created"}')
    })
  })
  relay.on('connection', browser => relayRealtime(browser, url(service), 'test-key', setup))
  const client = new WebSocket(url(relay))
  t.after(() => { client.terminate() })
  const seen: string[] = []
  client.on('message', (data: Buffer, binary) => {
    assert.equal(binary, false)
    const event = JSON.parse(data.toString()) as { type: string }
    seen.push(event.type)
    if (event.type === 'session.updated') client.send(JSON.stringify(audio))
    if (event.type === 'response.audio.delta') client.close()
  })
  assert.equal(await ended, 1000)
  assert.equal(auth, 'Bearer test-key')
  assert.deepEqual(received, [JSON.stringify(setup), JSON.stringify(audio)])
  assert.deepEqual(seen, ['session.created', 'session.updated', 'response.audio.delta'])
})

async function listen(): Promise<WebSocketServer> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  return server
}

function url(server: WebSocketServer): string {
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return `ws://127.0.0.1:${String(address.port)}`
}

test('Doubao relay creates the session on open and keeps the key in the upstream handshake', { timeout: 5000 }, async (t) => {
  const [relay, service] = await Promise.all([listen(), listen()])
  const setup = doubaoSetup(DEFAULT_SETTINGS, true)
  t.after(() => {
    for (const server of [relay, service]) {
      for (const ws of server.clients) ws.terminate()
      server.close()
    }
  })
  service.on('connection', (upstream, req) => {
    assert.equal(req.headers['x-api-key'], 'test-key')
    assert.equal(req.headers.authorization, undefined)
    upstream.once('message', (data: Buffer) => {
      assert.deepEqual(JSON.parse(data.toString()), setup)
      upstream.send('{"type":"session.created"}')
      upstream.once('message', (frame: Buffer) => upstream.send(frame.toString()))
    })
  })
  relay.on('connection', browser => relayRealtime(browser, url(service), 'test-key', setup))
  const client = new WebSocket(url(relay))
  t.after(() => { client.terminate() })
  assert.equal(String((await once(client, 'message'))[0]), '{"type":"session.created"}')
  const frame = '{"type":"input_image_buffer.append","image":"jpeg"}'
  client.send(frame)
  assert.equal(String((await once(client, 'message'))[0]), frame)
})
