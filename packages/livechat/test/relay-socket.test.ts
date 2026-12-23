import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { WebSocketServer } from 'ws'
import type { SessionEvents } from '../src/client/controller.ts'
import { DoubaoSession } from '../src/client/doubao-session.ts'
import { QwenSession } from '../src/client/qwen-session.ts'
import { relayUrl } from '../src/client/relay-socket.ts'
import { LIVE_DOUBAO_SOCKET_API, LIVE_QWEN_SOCKET_API } from '../src/protocol.ts'

test('relay uses the host protocol and port without inheriting page parameters', () => {
  for (const path of [LIVE_DOUBAO_SOCKET_API, LIVE_QWEN_SOCKET_API] as const) {
    assert.equal(relayUrl(path, 'http://127.0.0.1:8080/ui/?token=test#tab'), 'ws://127.0.0.1:8080' + path)
    assert.equal(relayUrl(path, 'https://localhost:9443/'), 'wss://localhost:9443' + path)
    assert.equal(relayUrl(path, 'ws://[::1]:3000/'), 'ws://[::1]:3000' + path)
    assert.throws(() => relayUrl(path, 'dsh-app://app/'), /host unavailable/)
  }
})

test('desktop sessions connect through the injected host with the default WebSocket constructor', { timeout: 5000 }, async (t) => {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const host = globalThis as typeof globalThis & { __DSH_TRANSPORT__?: { streamBaseUrl: string } }
  t.after(() => {
    delete host.__DSH_TRANSPORT__
    for (const client of relay.clients) client.terminate()
    relay.close()
  })
  await once(relay, 'listening')
  const address = relay.address()
  assert.ok(address && typeof address === 'object')
  host.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:' + String(address.port) }
  const paths: Array<string | undefined> = []
  relay.on('connection', (socket, req) => {
    paths.push(req.url)
    socket.send(JSON.stringify({ type: req.url === LIVE_DOUBAO_SOCKET_API ? 'session.created' : 'session.updated' }))
  })
  for (const Session of [DoubaoSession, QwenSession]) {
    let notify!: SessionEvents['onState']
    const ready = new Promise<void>((resolve, reject) => {
      notify = (state, reason) => {
        if (state === 'live') resolve()
        if (state === 'closed') reject(new Error(reason))
      }
    })
    const events: SessionEvents = {
      onState: notify,
      onAudio: () => {}, onInterrupted: () => {}, onTranscript: () => {}, onTurnComplete: () => {},
      onFunctionCall: () => {}, onSpeaking: () => {}, onMicrophoneError: () => {}, onUserUtterance: () => {}, onUtteranceEnd: () => {},
    }
    const session = new Session(events)
    try {
      session.start()
      await ready
    } finally {
      session.stop()
    }
  }
  assert.deepEqual(paths, [LIVE_DOUBAO_SOCKET_API, LIVE_QWEN_SOCKET_API])
})
