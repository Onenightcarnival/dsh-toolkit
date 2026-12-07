import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeFrame, LiveSession, type LiveState, type SocketLike, type Ticket } from '../src/client/live-session.ts'

class FakeSocket implements SocketLike {
  binaryType = ''
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  readonly sent: Array<Record<string, unknown>> = []
  closed = false
  readonly url: string

  constructor(url: string) {
    this.url = url
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(): void {
    this.closed = true
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

interface Harness {
  session: LiveSession
  sockets: FakeSocket[]
  log: string[]
  tickets: number
  clock: { now: number }
  /** Run pending promise callbacks. */
  settle(): Promise<void>
  /** Open the latest socket and complete its setup. */
  goLive(): Promise<FakeSocket>
}

function harness(ticket: (count: number) => Ticket | Error = count => ({
  url: `wss://example.test/ws?access_token=t${String(count)}`,
  setup: { setup: { model: 'models/m', sessionResumption: {} } },
  expiresAt: 30 * 60 * 1000,
})): Harness {
  const sockets: FakeSocket[] = []
  const log: string[] = []
  const clock = { now: 0 }
  const h: Harness = {
    sockets, log, clock, tickets: 0,
    session: new LiveSession({
      ticket: async () => {
        h.tickets += 1
        const next = ticket(h.tickets)
        if (next instanceof Error) throw next
        return next
      },
      open: (url) => {
        const socket = new FakeSocket(url)
        sockets.push(socket)
        return socket
      },
      now: () => clock.now,
      delay: async (ms) => { log.push(`delay:${String(ms)}`) },
      onState: (state: LiveState, error) => { log.push(error === undefined ? state : `${state}:${error}`) },
      onAudio: (bytes, rate) => { log.push(`audio:${String(bytes.length)}@${String(rate)}`) },
      onInterrupted: () => { log.push('interrupted') },
      onTranscript: (role, text) => { log.push(`${role}:${text}`) },
      onTurnComplete: () => { log.push('turn-complete') },
      onToolCall: (call) => { log.push(`call:${call.id}:${call.name}:${JSON.stringify(call.args)}`) },
      onToolCancel: (ids) => { log.push(`cancel:${ids.join(',')}`) },
    }),
    settle: async () => { for (let turn = 0; turn < 10; turn += 1) await Promise.resolve() },
    goLive: async () => {
      await h.settle()
      const socket = sockets.at(-1)
      assert.ok(socket)
      socket.onopen?.()
      socket.receive({ setupComplete: {} })
      return socket
    },
  }
  return h
}

test('decodeFrame reads text and binary JSON frames', () => {
  assert.deepEqual(decodeFrame('{"setupComplete":{}}'), { setupComplete: {} })
  assert.deepEqual(decodeFrame(new TextEncoder().encode('{"goAway":{}}').buffer), { goAway: {} })
  assert.equal(decodeFrame('not json'), undefined)
  assert.equal(decodeFrame(42), undefined)
})

test('a call sends its setup, goes live and exchanges audio and transcripts', async () => {
  const h = harness()
  h.session.start()
  const socket = await h.goLive()
  assert.equal(socket.binaryType, 'arraybuffer')
  assert.deepEqual(socket.sent[0], { setup: { model: 'models/m', sessionResumption: {} } })
  assert.deepEqual(h.log, ['connecting', 'live'])
  h.session.sendAudio(Uint8Array.of(1, 2, 3, 4))
  assert.deepEqual(socket.sent[1], { realtimeInput: { audio: { data: 'AQIDBA==', mimeType: 'audio/pcm;rate=16000' } } })
  h.session.pauseAudio()
  assert.deepEqual(socket.sent[2], { realtimeInput: { audioStreamEnd: true } })
  socket.receive({ serverContent: { inputTranscription: { text: '你好' } } })
  socket.receive({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAAAA==' } }] }, outputTranscription: { text: '你好！' } } })
  socket.receive({ serverContent: { turnComplete: true } })
  socket.receive({ serverContent: { interrupted: true } })
  assert.deepEqual(h.log.slice(2), ['user:你好', 'audio:4@24000', 'model:你好！', 'turn-complete', 'interrupted'])
})

test('audio is dropped until the setup completes', async () => {
  const h = harness()
  h.session.start()
  await h.settle()
  h.sockets[0]?.onopen?.()
  h.session.sendAudio(Uint8Array.of(1, 2))
  assert.equal(h.sockets[0]?.sent.length, 1)
})

test('goAway moves to a new connection that resumes with the latest handle and the same ticket', async () => {
  const h = harness()
  h.session.start()
  const first = await h.goLive()
  first.receive({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } })
  first.receive({ sessionResumptionUpdate: { newHandle: 'ignored', resumable: false } })
  first.receive({ goAway: { timeLeft: '5s' } })
  assert.equal(first.closed, true)
  const second = await h.goLive()
  assert.notEqual(second, first)
  assert.equal(h.tickets, 1)
  assert.deepEqual(second.sent[0], { setup: { model: 'models/m', sessionResumption: { handle: 'h1' } } })
  assert.deepEqual(h.log, ['connecting', 'live', 'reconnecting', 'live'])
  first.receive({ serverContent: { turnComplete: true } })
  assert.equal(h.log.includes('turn-complete'), false)
})

test('a ticket near its expiry is replaced on reconnection', async () => {
  const h = harness()
  h.session.start()
  const first = await h.goLive()
  h.clock.now = 29 * 60 * 1000 + 30_000
  first.receive({ goAway: {} })
  await h.goLive()
  assert.equal(h.tickets, 2)
  assert.ok(h.sockets[1]?.url.endsWith('t2'))
})

test('an unannounced close of a live call reconnects up to three times, then fails', async () => {
  const h = harness()
  h.session.start()
  let socket = await h.goLive()
  for (const attempt of [1, 2, 3]) {
    socket.onclose?.({ code: 1006, reason: '' })
    await h.settle()
    assert.equal(h.sockets.length, attempt + 1)
    socket = h.sockets.at(-1) as FakeSocket
    socket.onopen?.()
  }
  socket.onclose?.({ code: 1011, reason: 'internal error' })
  await h.settle()
  assert.deepEqual(h.log, [
    'connecting', 'live',
    'reconnecting', 'delay:600', 'reconnecting', 'delay:1200', 'reconnecting', 'delay:1800',
    'closed:internal error (1011)',
  ])
  assert.equal(h.sockets.length, 4)
})

test('a connection refused before it was ever live fails with the close reason', async () => {
  const h = harness()
  h.session.start()
  await h.settle()
  h.sockets[0]?.onopen?.()
  h.sockets[0]?.onclose?.({ code: 1008, reason: 'API key expired' })
  await h.settle()
  assert.deepEqual(h.log, ['connecting', 'closed:API key expired (1008)'])
  assert.equal(h.sockets.length, 1)
})

test('a ticket failure ends the call with its reason', async () => {
  const h = harness(() => new Error('credential GOOGLE_API_KEY is not set'))
  h.session.start()
  await h.settle()
  assert.deepEqual(h.log, ['connecting', 'closed:credential GOOGLE_API_KEY is not set'])
})

test('stop closes the socket once and silences later events', async () => {
  const h = harness()
  h.session.start()
  const socket = await h.goLive()
  h.session.stop()
  h.session.stop()
  assert.equal(socket.closed, true)
  assert.equal(socket.onmessage, null)
  h.session.sendAudio(Uint8Array.of(1, 2))
  assert.equal(socket.sent.length, 1)
  assert.deepEqual(h.log, ['connecting', 'live', 'closed'])
})

test('function calls and their cancellation reach the call, and responses and text go out when live', async () => {
  const h = harness()
  h.session.start()
  await h.settle()
  assert.equal(h.session.respond({ id: 'c0', name: 'run_task' }, {}), false)
  assert.equal(h.session.sendText('early'), false)
  const socket = await h.goLive()
  assert.equal(h.session.connection, 1)
  socket.receive({ toolCall: { functionCalls: [{ id: 'c1', name: 'run_task', args: { instruction: '列出文件' } }, { name: 'no id' }, { id: 'c2', name: 'task_status' }] } })
  socket.receive({ toolCallCancellation: { ids: ['c1', 7] } })
  assert.deepEqual(h.log.slice(2), ['call:c1:run_task:{"instruction":"列出文件"}', 'call:c2:task_status:{}', 'cancel:c1'])
  assert.equal(h.session.respond({ id: 'c2', name: 'task_status' }, { state: 'running' }), true)
  assert.equal(h.session.sendText('结果'), true)
  assert.deepEqual(socket.sent.slice(1), [
    { toolResponse: { functionResponses: [{ id: 'c2', name: 'task_status', response: { state: 'running' } }] } },
    { realtimeInput: { text: '结果' } },
  ])
  socket.receive({ goAway: {} })
  await h.goLive()
  assert.equal(h.session.connection, 2)
})
