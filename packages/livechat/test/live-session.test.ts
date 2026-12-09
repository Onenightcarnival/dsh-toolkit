import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeFrame, LiveSession, STALL_COOLDOWN_MS, STALL_MS, type LiveState, type SocketLike, type Ticket } from '../src/client/live-session.ts'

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
      onFunctionCall: (call) => { log.push(`call:${call.id}:${call.name}:${JSON.stringify(call.args)}`) },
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

test('a function call is answered once, and a withdrawn one not at all', async () => {
  const h = harness()
  h.session.start()
  const socket = await h.goLive()
  socket.receive({ toolCall: { functionCalls: [{ id: 'c1', name: 'start_task', args: { instruction: '查资料' } }, { id: 'c2', name: 'stop_task' }] } })
  assert.deepEqual(h.log.filter(entry => entry.startsWith('call')), ['call:c1:start_task:{"instruction":"查资料"}', 'call:c2:stop_task:{}'])
  socket.receive({ toolCallCancellation: { ids: ['c2'] } })
  const before = socket.sent.length
  h.session.respond({ id: 'c1', name: 'start_task', args: {} }, { result: 'Started.' })
  h.session.respond({ id: 'c1', name: 'start_task', args: {} }, { result: 'again' })
  h.session.respond({ id: 'c2', name: 'stop_task', args: {} }, { result: 'Stopped.' })
  assert.deepEqual(socket.sent.slice(before), [
    { toolResponse: { functionResponses: [{ id: 'c1', name: 'start_task', response: { result: 'Started.' } }] } },
  ])
})

test('a background note joins the context and an announced one asks for a reply', async () => {
  const h = harness()
  h.session.start()
  assert.equal(h.session.note({ text: 'too early', announce: false }), false)
  const socket = await h.goLive()
  const before = socket.sent.length
  assert.equal(h.session.note({ text: 'Progress: reading', announce: false }), true)
  assert.equal(h.session.note({ text: 'The work is finished.', announce: true }), true)
  assert.deepEqual(socket.sent.slice(before), [
    { clientContent: { turns: [{ role: 'user', parts: [{ text: '[system note] Progress: reading' }] }], turnComplete: false } },
    { clientContent: { turns: [{ role: 'user', parts: [{ text: '[system note] (tell the user) The work is finished.' }] }], turnComplete: true } },
  ])
})

test('memory turns are handed over as context without asking for a reply', async () => {
  const h = harness()
  h.session.start()
  assert.equal(h.session.seed([{ role: 'user', text: 'early' }]), false)
  const socket = await h.goLive()
  const before = socket.sent.length
  assert.equal(h.session.seed([{ role: 'user', text: '[system note] record' }, { role: 'model', text: '好的。' }]), true)
  assert.deepEqual(socket.sent.slice(before), [{
    clientContent: {
      turns: [{ role: 'user', parts: [{ text: '[system note] record' }] }, { role: 'model', parts: [{ text: '好的。' }] }],
      turnComplete: false,
    },
  }])
})

/** 80 ms of 16 kHz PCM at a constant level. */
function pcm(amplitude: number): Uint8Array {
  const bytes = new Uint8Array(2560)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < 1280; index += 1) view.setInt16(index * 2, Math.round((index % 2 === 0 ? 1 : -1) * amplitude * 32767), true)
  return bytes
}

/** Send audio for a stretch of time, one 80 ms message at a time. */
function stream(h: Harness, amplitude: number, ms: number): void {
  for (let sent = 0; sent < ms; sent += 80) {
    h.clock.now += 80
    h.session.sendAudio(pcm(amplitude))
  }
}

function audioSent(socket: FakeSocket): number {
  return socket.sent.filter(message => 'realtimeInput' in message).length
}

test('a server that stays silent after an utterance is replaced, and the utterance is sent again', async () => {
  const h = harness()
  h.session.start()
  const first = await h.goLive()
  first.receive({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } })
  stream(h, 0, 1000)
  stream(h, 0.2, 1200)
  stream(h, 0, STALL_MS - 80)
  assert.equal(h.sockets.length, 1)
  stream(h, 0, 160)
  assert.equal(first.closed, true)
  assert.equal(h.log.at(-1), 'reconnecting')
  const second = await h.goLive()
  assert.deepEqual((second.sent[0] as { setup: { sessionResumption: unknown } }).setup.sessionResumption, { handle: 'h1' })
  // The utterance and the silence after it reach the new connection.
  assert.equal(audioSent(second), (1200 + STALL_MS) / 80)
  assert.equal(h.log.at(-1), 'live')
})

test('a server that reacts to speech is left alone, and so is a sound too short to be speech', async () => {
  const h = harness()
  h.session.start()
  const socket = await h.goLive()
  stream(h, 0.2, 1200)
  socket.receive({ voiceActivity: { type: 'ACTIVITY_START' } })
  stream(h, 0, STALL_MS + 400)
  assert.equal(h.sockets.length, 1)
  stream(h, 0.2, 240)
  stream(h, 0, STALL_MS + 400)
  assert.equal(h.sockets.length, 1)
})

test('recoveries from a stall are spaced out', async () => {
  const h = harness()
  h.session.start()
  await h.goLive()
  stream(h, 0.2, 1200)
  stream(h, 0, STALL_MS + 80)
  assert.equal(h.sockets.length, 2)
  await h.goLive()
  stream(h, 0.2, 1200)
  stream(h, 0, STALL_MS + 80)
  assert.equal(h.sockets.length, 2, 'a sound the server ignores does not reconnect in a loop')
  stream(h, 0, STALL_COOLDOWN_MS)
  stream(h, 0.2, 1200)
  stream(h, 0, STALL_MS + 80)
  assert.equal(h.sockets.length, 3)
})
