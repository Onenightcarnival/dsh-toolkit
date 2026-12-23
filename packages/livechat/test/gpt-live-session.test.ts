import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { CONTEXT_CHARS, DRAIN_MS, GptLiveSession, UTTERANCE_GAP_MS } from '../src/client/gpt-live-session.ts'
import { harness as webrtcHarness, type Harness, type Peer } from './webrtc-harness.ts'

const harness = (t: TestContext): Harness<GptLiveSession> => webrtcHarness(t, 'session.started', (events, deps) => new GptLiveSession(events, deps))

/** Emit an event of the backend model. */
function backend(peer: Peer, event: Record<string, unknown>): void {
  peer.emit('response.event', { delegation_id: 'item_1', event })
}

function functionCall(peer: Peer, id: string, name: string, args: string): void {
  backend(peer, { type: 'response.output_item.done', item: { type: 'function_call', call_id: id, name, arguments: args } })
}

test('a GPT-Live call opens with its memory and takes none once it runs', async (t) => {
  const h = harness(t)
  const turns = [{ role: 'user', text: '登录页用手机号登录' }, { role: 'model', text: '好的。' }] as const
  assert.equal(h.session.seedsAtStart, true)
  assert.equal(h.session.seed(turns), true)
  const peer = await h.live()
  assert.deepEqual(h.memory, [turns])
  assert.equal(peer.attached, h.track)
  assert.deepEqual(h.log, ['live'])
  assert.deepEqual(peer.sent, [])
  assert.equal(h.session.seed(turns), false)
})

test('both sides are transcribed side by side, and a pause ends the utterance of its side alone', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  peer.emit('session.output_transcript.delta', { delta: ' 第一处是', start_ms: 1000, end_ms: 1200 })
  peer.emit('session.input_transcript.delta', { delta: ' 嗯', start_ms: 1200, end_ms: 1400 })
  peer.emit('session.output_transcript.delta', { delta: '超时提示', start_ms: 1400, end_ms: 1600 })
  assert.deepEqual(h.log.slice(1), ['speaking', 'model:第一处是', 'user:嗯', 'model:超时提示'])
  // The user speaks again after a pause on the session timeline, before the timer noticed it.
  peer.emit('session.input_transcript.delta', { delta: ' 对了', start_ms: 1400 + UTTERANCE_GAP_MS, end_ms: 3100 })
  assert.deepEqual(h.log.slice(-2), ['end:user', 'user:对了'])
  await h.elapse(UTTERANCE_GAP_MS)
  assert.deepEqual(h.log.slice(-3).sort(), ['end:model', 'end:user', 'quiet'])
  peer.emit('session.output_transcript.delta', { delta: ' 好', start_ms: 9000, end_ms: 9200 })
  assert.deepEqual(h.log.slice(-2), ['speaking', 'model:好'])
})

test('the backend\'s function calls are answered, and it continues once every call has its result', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  // The arguments alone do not identify a call; the finished item does.
  backend(peer, { type: 'response.function_call_arguments.done', arguments: '{}' })
  functionCall(peer, 'call_1', 'send_task', '{"instruction":"修注册页","mode":"replace"}')
  functionCall(peer, 'call_2', 'task_status', 'not json')
  assert.deepEqual(h.log.slice(1), ['call:call_1:send_task:{"instruction":"修注册页","mode":"replace"}', 'call:call_2:task_status:{}'])
  h.session.respond({ id: 'call_1', name: 'send_task', args: {} }, { result: 'Started.' })
  assert.deepEqual(peer.sent, [{ type: 'response.item.create', item: { type: 'function_call_output', call_id: 'call_1', output: '{"result":"Started."}' } }])
  h.session.respond({ id: 'call_2', name: 'task_status', args: {} }, { result: 'Nothing is running.' })
  h.session.respond({ id: 'call_2', name: 'task_status', args: {} }, { result: 'again' })
  assert.deepEqual(peer.sent.map(event => event.type), ['response.item.create', 'response.item.create', 'response.create'])
})

test('notes enter the context at any time: announced ones as commentary, long ones in parts', async (t) => {
  const h = harness(t)
  assert.equal(h.session.note({ text: 'early', announce: false, state: '' }), false)
  const peer = await h.live()
  peer.emit('session.output_transcript.delta', { delta: '正在说', start_ms: 0, end_ms: 200 })
  assert.equal(h.session.note({ text: 'Progress: 读取', announce: false, state: '' }), true)
  assert.equal(h.session.note({ text: 'The work is finished.', announce: true, state: '' }), true)
  assert.deepEqual(peer.sent, [
    { type: 'session.thinking.append', delegation_id: null, content: '[system note] Progress: 读取' },
    { type: 'session.commentary.append', delegation_id: null, content: '[system note] (tell the user) The work is finished.' },
  ])
  peer.sent.length = 0
  h.session.note({ text: '果'.repeat(CONTEXT_CHARS * 2), announce: true, state: '' })
  // The commentary comes last, so that the model knows the whole result when it speaks.
  assert.deepEqual(peer.sent.map(event => event.type), ['session.thinking.append', 'session.thinking.append', 'session.commentary.append'])
  assert.equal(peer.sent.reduce((total, event) => total + (event.content?.match(/果/g)?.length ?? 0), 0), CONTEXT_CHARS * 2)
  assert.match(peer.sent[0]?.content ?? '', /^\[system note\] \(continued\) /)
})

test('hanging up closes the session, releases the microphone at once and the connection after the session drained', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  h.session.stop()
  assert.deepEqual(peer.sent, [{ type: 'session.close' }])
  assert.equal(h.track.stopped, true)
  assert.equal(h.log.at(-1), 'closed')
  assert.equal(peer.closed, false)
  await h.elapse(DRAIN_MS)
  assert.equal(peer.closed, true)

  const early = harness(t)
  early.session.start()
  await setImmediate()
  early.session.stop()
  assert.equal(early.peers[0]?.closed, true)
})

test('an unusable backend and an ended session end the call with the reason; other errors do not', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined)
  const h = harness(t)
  const peer = await h.live()
  peer.emit('error', { error: { code: null, message: 'one command' } })
  backend(peer, { type: 'response.failed', response: { error: { code: 'server_error', message: 'try again' } } })
  assert.deepEqual(warned.mock.calls.map(call => String(call.arguments[0])), ['dsh-livechat: GPT-Live · one command', 'dsh-livechat: GPT-Live · server_error · try again'])
  assert.deepEqual(h.log, ['live'])
  peer.emit('error', { error: { code: 'responses_validation_failed', message: 'model not found' } })
  assert.equal(h.log.at(-1), 'GPT-Live · responses_validation_failed · model not found')

  const expired = harness(t)
  const second = await expired.live()
  second.emit('session.closed', { reason: 'expired' })
  assert.equal(expired.log.at(-1), 'GPT-Live · expired')
})
