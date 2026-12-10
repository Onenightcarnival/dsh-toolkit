import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { SessionEvents } from '../src/client/controller.ts'
import { RealtimeSession, tcpCandidates, TRANSCRIPT_WAIT_MS, UDP_WAIT_MS } from '../src/client/realtime-session.ts'

const UDP = 'a=candidate:1 1 udp 2130706431 20.0.0.1 3478 typ host'
const TCP = 'a=candidate:2 1 tcp 1671430143 20.0.0.2 443 typ host tcptype passive'
const ANSWER = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', UDP, TCP, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', ''].join('\r\n')

interface Sent { type: string; item?: { type: string; role?: string; call_id?: string; output?: string; content?: Array<{ type: string; text: string }> } }

class Peer {
  connectionState = 'new'
  localDescription = { sdp: 'v=0 offer' }
  remote?: string
  closed = false
  attached?: unknown
  sent: Sent[] = []
  onconnectionstatechange?: () => void
  channel = {
    readyState: 'open',
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    send: (data: string) => { this.sent.push(JSON.parse(data) as Sent) },
  }

  createDataChannel(label: string) {
    assert.equal(label, 'oai-events')
    return this.channel
  }

  addTransceiver(kind: string, options: { direction: string }) {
    assert.deepEqual([kind, options.direction], ['audio', 'sendrecv'])
    return { sender: { replaceTrack: async (value: unknown) => { this.attached = value } } }
  }

  createOffer() { return this.localDescription }
  setLocalDescription() {}
  setRemoteDescription(description: { sdp: string }) { this.remote = description.sdp }
  close() { this.closed = true }
  emit(type: string, fields: Record<string, unknown> = {}) { this.channel.onmessage?.({ data: JSON.stringify({ type, ...fields }) }) }
}

interface Harness {
  session: RealtimeSession
  log: string[]
  peers: Peer[]
  track: { enabled: boolean; stopped: boolean }
  audio: { muted: boolean }
  tcp: { preferred: boolean; remembered: number }
  /** Run the timers set for at most `ms`. */
  elapse(ms: number): Promise<void>
  /** Start the call and bring it live. */
  live(): Promise<Peer>
}

function harness(t: TestContext): Harness {
  const track = { enabled: true, stopped: false, stop() { this.stopped = true } }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  const audio = { muted: false }
  const peers: Peer[] = []
  class Tracked extends Peer {
    constructor() {
      super()
      peers.push(this)
    }
  }
  for (const [key, value] of Object.entries({
    navigator: { mediaDevices: { getUserMedia: async () => stream } }, RTCPeerConnection: Tracked,
    Audio: function Audio() { return Object.assign(audio, { srcObject: undefined, pause() {}, async play() {} }) },
    MediaStream: function MediaStream() { /* A stand-in that holds nothing. */ },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const log: string[] = []
  const events: SessionEvents = {
    onState: (state, reason) => { log.push(reason ?? state) },
    onAudio: () => assert.fail('RTP audio uses a media track'),
    onMicrophoneError: reason => assert.fail(reason),
    onSpeaking: (speaking) => { log.push(speaking ? 'speaking' : 'quiet') },
    onTurnComplete: () => { log.push('turn') },
    onFunctionCall: (call) => { log.push(`call:${call.id}:${call.name}:${JSON.stringify(call.args)}`) },
    onInterrupted: () => { log.push('interrupt') },
    onUserUtterance: (text) => { log.push(`user:${text}`) },
    onTranscript: (role, text) => { log.push(`${role}:${text}`) },
  }
  const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
  const tcp = { preferred: false, remembered: 0 }
  const session = new RealtimeSession(events, {
    answer: async (sdp) => {
      assert.equal(sdp, 'v=0 offer')
      return ANSWER
    },
    tcpOnly: () => tcp.preferred,
    rememberTcp: () => { tcp.remembered += 1 },
    later: (ms, run) => {
      const timer = { ms, run, cancelled: false }
      timers.push(timer)
      return () => { timer.cancelled = true }
    },
  })
  t.after(() => { session.stop() })
  const elapse = async (ms: number): Promise<void> => {
    for (const timer of timers.splice(0)) {
      if (timer.cancelled) continue
      if (timer.ms <= ms) timer.run()
      else timers.push(timer)
    }
    await setImmediate()
  }
  const live = async (): Promise<Peer> => {
    session.start()
    await setImmediate()
    const peer = peers.at(-1) as Peer
    peer.connectionState = 'connected'
    peer.emit('session.created', { session: { type: 'realtime' } })
    await setImmediate()
    return peer
  }
  return { session, log, peers, track, audio, tcp, elapse, live }
}

test('a Realtime call sends the microphone once the session exists, follows the reply and handles barge-in', async (t) => {
  const h = harness(t)
  h.session.start()
  await setImmediate()
  const peer = h.peers[0] as Peer
  assert.equal(peer.remote, ANSWER)
  assert.equal(peer.attached, undefined)
  assert.equal(h.session.note({ text: 'early', announce: false, state: '' }), false)
  assert.equal(h.session.seed([{ role: 'user', text: 'early' }]), false)
  peer.connectionState = 'connected'
  peer.emit('session.created')
  await setImmediate()
  assert.equal(peer.attached, h.track)
  assert.deepEqual(h.log, ['live'])

  peer.emit('input_audio_buffer.speech_started')
  peer.emit('conversation.item.input_audio_transcription.completed', { transcript: ' 你好 ' })
  peer.emit('response.created')
  peer.emit('output_audio_buffer.started')
  peer.emit('response.output_audio_transcript.delta', { delta: '你好，' })
  peer.emit('response.output_audio_transcript.delta', { delta: '有什么事？' })
  peer.emit('response.done', { response: { status: 'completed' } })
  // The reply's audio is still playing: the turn ends when playback does.
  assert.deepEqual(h.log.slice(1), ['interrupt', 'user:你好', 'speaking', 'model:你好，', 'speaking', 'model:有什么事？'])
  peer.emit('output_audio_buffer.stopped')
  assert.deepEqual(h.log.slice(-2), ['quiet', 'turn'])

  // Barge-in: the reply is silenced, its remaining transcript is dropped, and the next reply is heard again.
  peer.emit('response.created')
  peer.emit('output_audio_buffer.started')
  peer.emit('response.output_audio_transcript.delta', { delta: '让我' })
  peer.emit('input_audio_buffer.speech_started')
  assert.equal(h.audio.muted, true)
  peer.emit('response.output_audio_transcript.delta', { delta: '慢慢讲' })
  peer.emit('output_audio_buffer.cleared')
  peer.emit('response.done', { response: { status: 'cancelled' } })
  assert.deepEqual(h.log.slice(-5), ['speaking', 'model:让我', 'interrupt', 'quiet', 'turn'])
  peer.emit('response.created')
  assert.equal(h.audio.muted, false)

  h.session.setMuted(true)
  assert.equal(h.track.enabled, false)
  h.session.stop()
  assert.ok(peer.closed && h.track.stopped)
  assert.equal(h.log.at(-1), 'closed')
})

test('a reply without reported playback ends with its response', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  peer.emit('response.created')
  peer.emit('response.output_audio_transcript.delta', { delta: '好的。' })
  peer.emit('response.done', { response: { status: 'completed' } })
  assert.deepEqual(h.log.slice(-2), ['quiet', 'turn'])
  // A response that only calls a function ends no reply.
  peer.emit('response.created')
  peer.emit('response.done', { response: { status: 'completed' } })
  assert.deepEqual(h.log.slice(-2), ['quiet', 'turn'])
})

test('the reply\'s text is held until the transcript of the speech it answers arrives', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  peer.emit('input_audio_buffer.speech_started')
  peer.emit('input_audio_buffer.speech_stopped')
  peer.emit('response.created')
  peer.emit('response.output_audio_transcript.delta', { delta: '好的，' })
  peer.emit('response.output_audio_transcript.delta', { delta: '马上。' })
  assert.deepEqual(h.log.slice(-3), ['interrupt', 'speaking', 'speaking'])
  peer.emit('conversation.item.input_audio_transcription.completed', { transcript: '帮我看看' })
  assert.deepEqual(h.log.slice(-3), ['user:帮我看看', 'model:好的，', 'model:马上。'])
  peer.emit('response.output_audio_transcript.delta', { delta: '稍等。' })
  assert.equal(h.log.at(-1), 'model:稍等。')
  peer.emit('response.done', { response: { status: 'completed' } })

  // A transcript that does not arrive holds the text for a limited time; one that fails releases it.
  peer.emit('input_audio_buffer.speech_stopped')
  peer.emit('response.created')
  peer.emit('response.output_audio_transcript.delta', { delta: '嗯。' })
  await h.elapse(TRANSCRIPT_WAIT_MS)
  assert.equal(h.log.at(-1), 'model:嗯。')
  peer.emit('response.done', { response: { status: 'completed' } })
  peer.emit('input_audio_buffer.speech_stopped')
  peer.emit('response.created')
  peer.emit('response.output_audio_transcript.delta', { delta: '在。' })
  peer.emit('conversation.item.input_audio_transcription.failed')
  assert.equal(h.log.at(-1), 'model:在。')
  // A reply that ends first is released with its end.
  peer.emit('response.done', { response: { status: 'completed' } })
  peer.emit('input_audio_buffer.speech_stopped')
  peer.emit('response.created')
  peer.emit('response.output_audio_transcript.delta', { delta: '好。' })
  peer.emit('response.done', { response: { status: 'completed' } })
  assert.deepEqual(h.log.slice(-3), ['model:好。', 'quiet', 'turn'])
})

test('a function call is raised with its arguments and answered once its response has ended', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  peer.emit('response.created')
  peer.emit('response.function_call_arguments.done', { call_id: 'call_1', name: 'start_task', arguments: '{"instruction":"整理下载目录"}' })
  assert.equal(h.log.at(-1), 'call:call_1:start_task:{"instruction":"整理下载目录"}')
  h.session.respond({ id: 'call_1', name: 'start_task', args: {} }, { result: 'Started.' })
  assert.deepEqual(peer.sent, [])
  peer.emit('response.done', { response: { status: 'completed' } })
  assert.deepEqual(peer.sent, [
    { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'call_1', output: '{"result":"Started."}' } },
    { type: 'response.create' },
  ])
  peer.emit('response.function_call_arguments.done', { call_id: 'call_2', name: 'stop_task', arguments: 'not json' })
  assert.equal(h.log.at(-1), 'call:call_2:stop_task:{}')
})

test('notes and the memory enter the conversation as messages, and an announcement asks for a response', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  assert.equal(h.session.separateNotes, true)
  assert.equal(h.session.seed([{ role: 'note', text: '[system note] Earlier record.' }, { role: 'user', text: '帮我看看测试' }, { role: 'model', text: '好的。' }]), true)
  assert.deepEqual(peer.sent, [
    { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: '[system note] Earlier record.' }] } },
    { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '帮我看看测试' }] } },
    { type: 'conversation.item.create', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的。' }] } },
  ])
  peer.sent.length = 0
  assert.equal(h.session.note({ text: 'The user typed to the agent on screen: hi', announce: false, state: '' }), true)
  assert.equal(h.session.note({ text: 'The work is finished.', announce: true, state: '' }), true)
  assert.deepEqual(peer.sent.map(row => row.item === undefined ? row.type : `${row.item.role ?? ''}:${row.item.content?.[0]?.text ?? ''}`), [
    'system:[system note] The user typed to the agent on screen: hi',
    'system:[system note] (tell the user) The work is finished.',
    'response.create',
  ])
  // No note while a reply is generated or played.
  peer.emit('response.created')
  assert.equal(h.session.note({ text: 'later', announce: false, state: '' }), false)
  peer.emit('output_audio_buffer.started')
  peer.emit('response.done', { response: { status: 'completed' } })
  assert.equal(h.session.note({ text: 'later', announce: false, state: '' }), false)
  peer.emit('output_audio_buffer.stopped')
  assert.equal(h.session.note({ text: 'later', announce: false, state: '' }), true)
})

test('a connection that stalls over UDP is redialled over TCP candidates only, and later calls start that way', async (t) => {
  const h = harness(t)
  h.session.start()
  await setImmediate()
  const first = h.peers[0] as Peer
  first.connectionState = 'connecting'
  await h.elapse(UDP_WAIT_MS)
  assert.equal(h.tcp.remembered, 1)
  assert.equal(first.closed, true)
  const second = h.peers[1] as Peer
  assert.equal(second.remote?.includes(UDP), false)
  assert.equal(second.remote?.includes(TCP), true)
  // Events of the abandoned connection are ignored.
  first.emit('session.created')
  first.connectionState = 'closed'
  first.onconnectionstatechange?.()
  assert.deepEqual(h.log, [])
  second.connectionState = 'connected'
  second.emit('session.created')
  await setImmediate()
  assert.deepEqual(h.log, ['live'])
  await h.elapse(UDP_WAIT_MS)
  assert.equal(h.peers.length, 2)

  const next = harness(t)
  next.tcp.preferred = true
  const peer = await next.live()
  assert.equal(peer.remote, tcpCandidates(ANSWER))
  assert.equal(tcpCandidates(['v=0', UDP, ''].join('\r\n')), undefined)
})

test('a failed response, a lost connection and an error before the session exists end the call with the reason', async (t) => {
  const h = harness(t)
  const peer = await h.live()
  t.mock.method(console, 'warn', () => undefined)
  peer.emit('error', { error: { code: 'conversation_already_has_active_response', message: 'ignored' } })
  assert.deepEqual(h.log, ['live'])
  peer.emit('response.done', { response: { status: 'failed', status_details: { error: { code: 'insufficient_quota', message: 'quota exceeded' } } } })
  assert.deepEqual(h.log, ['live', 'OpenAI Realtime · insufficient_quota · quota exceeded'])

  const lost = harness(t)
  const second = await lost.live()
  second.connectionState = 'failed'
  second.onconnectionstatechange?.()
  assert.deepEqual(lost.log, ['live', 'WebRTC failed'])

  const refused = harness(t)
  refused.session.start()
  await setImmediate()
  ;(refused.peers[0] as Peer).emit('error', { error: { code: 'invalid_request_error', message: 'bad session' } })
  assert.deepEqual(refused.log, ['OpenAI Realtime · invalid_request_error · bad session'])
})
