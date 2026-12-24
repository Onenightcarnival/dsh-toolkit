import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { DRAIN_MS } from '../src/client/duplex-call.ts'
import { GeminiDuplexSession, STATE_DELAY_MS } from '../src/client/gemini-duplex-session.ts'
import { UTTERANCE_GAP_MS } from '../src/client/utterances.ts'
import { harness as webrtcHarness, videoStandIns, type Harness, type Peer } from './webrtc-harness.ts'

const harness = (t: TestContext): Harness<GeminiDuplexSession> => webrtcHarness(t, undefined, (events, deps) => new GeminiDuplexSession(events, deps, 1))

function emit(peer: Peer, type: string, fields: Record<string, unknown> = {}): void {
  peer.channel.onmessage?.({ data: JSON.stringify({ event_type: type, ...fields }) })
}

test('a Duplex call is live once its event channel opens and carries its memory in the offer', async (t) => {
  const h = harness(t)
  const turns = [{ role: 'user', text: '登录页用手机号登录' }] as const
  assert.equal(h.session.seed(turns), true)
  const peer = await h.live()
  assert.equal(peer.channel.label, 'events')
  assert.equal(peer.attached, h.track)
  assert.deepEqual(h.memory, [turns])
  assert.deepEqual(h.log, ['live'])
})

test('a workspace note rewrites the state in the description of task_status', async (t) => {
  const h = harness(t)
  const note = (state: string): boolean => h.session.note({ text: 'ignored', announce: true, state })
  assert.equal(note('early'), false)
  const peer = await h.live()
  assert.equal(note('The agent is working on: 登录页.'), true)
  note('Nothing is running. The latest work is finished. Result: 已修好')
  assert.deepEqual(peer.sent, [])
  await h.elapse(STATE_DELAY_MS)
  const [update, ...more] = peer.sent as unknown as Array<{ event_type: string; tools: Array<{ name: string; description: string }> }>
  assert.equal(more.length, 0)
  assert.equal(update?.event_type, 'interaction.update')
  assert.deepEqual(update.tools.map(tool => [tool.name, /已修好/.test(tool.description), /登录页/.test(tool.description)]), [['send_task', false, false], ['stop_task', false, false], ['task_status', true, false]])
  note('later')
  h.session.stop()
  await h.elapse(STATE_DELAY_MS)
  assert.equal(peer.sent.filter(event => (event as unknown as { event_type: string }).event_type === 'interaction.update').length, 1)
})

test('events come one by one, in lists and as bytes; final transcripts keep their side', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  const events = [
    { event_type: 'output.transcript.start', transcript_id: 'a', source: 'model' },
    { event_type: 'output.transcript.start', transcript_id: 'b', source: 'user' },
    { event_type: 'output.transcript.delta', transcript_id: 'a', transcription_type: 'final', text: 'First ' },
    { event_type: 'output.transcript.delta', transcript_id: 'b', transcription_type: 'interim', text: 'ya' },
    { event_type: 'output.transcript.delta', transcript_id: 'b', transcription_type: 'final', text: 'yeah' },
  ]
  peer.channel.onmessage?.({ data: new TextEncoder().encode(JSON.stringify({ events })).buffer })
  emit(peer, 'output.transcript.delta', { transcript_id: 'a', text: 'point。' })
  assert.deepEqual(h.log.slice(1), ['speaking', 'model:First ', 'user:yeah', 'model:point。'])
  emit(peer, 'output.transcript.delta', { transcript_id: 'a', text: ' 好 的' })
  assert.equal(h.log.at(-1), 'model:好的')
  // A stopped transcript may be continued by another one: the pause ends the utterance.
  emit(peer, 'output.transcript.stop', { transcript_id: 'a' })
  assert.equal(h.log.at(-1), 'model:好的')
  await h.elapse(UTTERANCE_GAP_MS)
  assert.deepEqual(h.log.slice(-3).sort(), ['end:model', 'end:user', 'quiet'])
  peer.channel.onmessage?.({ data: 'not json' })
  emit(peer, 'step.start')
})

test('the service speaks on an event channel of its own, and the call lasts while one of them is open', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  const theirs = peer.eventChannel('events')
  const sent: string[] = []
  theirs.readyState = 'open'
  theirs.send = (data) => { sent.push(data) }
  peer.ondatachannel?.({ channel: theirs })
  theirs.onmessage?.({ data: JSON.stringify({ event_type: 'function_call', call_id: 'c1', name: 'task_status' }) })
  assert.equal(h.log.at(-1), 'call:c1:task_status:{}')
  h.session.respond({ id: 'c1', name: 'task_status', args: {} }, { result: 'idle' })
  assert.equal(sent.length, 1)
  const other = peer.eventChannel('other')
  peer.ondatachannel?.({ channel: other })
  assert.equal(other.onmessage, undefined)

  theirs.readyState = 'closed'
  theirs.onclose?.()
  assert.deepEqual(h.log.filter(entry => entry === 'live' || entry.includes('closed')), ['live'])
  peer.channel.readyState = 'closed'
  peer.channel.onclose?.()
  assert.equal(h.log.at(-1), 'WebRTC event channel closed')
})

test('a function call is answered once with its result', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  emit(peer, 'function_call', { call_id: 'c1', name: 'send_task', arguments: { instruction: '修注册页', mode: 'replace' } })
  emit(peer, 'function_call', { call_id: 'c2', name: 'task_status' })
  assert.deepEqual(h.log.slice(1), ['call:c1:send_task:{"instruction":"修注册页","mode":"replace"}', 'call:c2:task_status:{}'])
  h.session.respond({ id: 'c1', name: 'send_task', args: {} }, { result: 'Started.' })
  h.session.respond({ id: 'c1', name: 'send_task', args: {} }, { result: 'again' })
  assert.deepEqual(peer.sent, [{ event_type: 'function_result', call_id: 'c1', name: 'send_task', is_error: false, result: { result: 'Started.' } }])
})

test('the service moves the call to a new connection of the same session; a shared screen goes with it', async (t) => {
  videoStandIns(t)
  const h = harness(t)
  const first = await h.live()
  h.session.sendVideoFrame?.(btoa('one'))
  const track = first.video[0]
  emit(first, 'interaction.requires_reconnection')
  assert.equal(first.closed, true)
  assert.equal(h.log.at(-1), 'reconnecting')
  first.channel.onclose?.()
  await setImmediate()
  const second = h.peers[1] as Peer
  second.connectionState = 'connected'
  second.open()
  await setImmediate()
  assert.deepEqual(h.log, ['live', 'reconnecting', 'live'])
  assert.deepEqual(h.calls, [undefined, 'session-1'])
  assert.equal(second.attached, h.track)
  assert.deepEqual(second.video, [track])
  assert.equal(second.frameRate, 1)
  assert.equal(h.track.stopped, false)
})

test('a call ends with the service\'s complaint, and hanging up completes the session', async (t) => {
  t.mock.method(console, 'warn', () => undefined)
  const h = harness(t)
  const peer = await h.live()
  emit(peer, 'error', { error: { code: 'quota_exceeded', message: 'daily limit' } })
  assert.deepEqual(h.log, ['live'])
  peer.channel.onclose?.()
  assert.equal(h.log.at(-1), 'Gemini Live Duplex · quota_exceeded · daily limit')

  const other = harness(t)
  const second = await other.live()
  other.session.stop()
  assert.deepEqual(second.sent, [{ event_type: 'interaction.complete' }])
  assert.equal(other.log.at(-1), 'closed')
  assert.equal(second.closed, false)
  await other.elapse(DRAIN_MS)
  assert.equal(second.closed, true)
})
