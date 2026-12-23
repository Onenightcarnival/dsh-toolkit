import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionEvents } from '../src/client/controller.ts'
import { DoubaoSession } from '../src/client/doubao-session.ts'
import { connectionErrorKey } from '../src/client/locales.ts'
import { frameSize } from '../src/client/screen.ts'
import { doubaoSetup } from '../src/doubao.ts'
import { DEFAULT_SETTINGS, type LiveFunctionCall } from '../src/protocol.ts'
import { normalizeSettings } from '../src/settings.ts'

test('Doubao configuration keeps credentials out of settings and declares the available tools', () => {
  const settings = normalizeSettings({ provider: 'doubao', key: 'secret', doubaoVoice: 'voice_1' }, DEFAULT_SETTINGS)
  assert.equal('key' in settings, false)
  assert.throws(() => normalizeSettings({ doubaoVoice: 'bad voice' }, settings))
  const setup = doubaoSetup(settings, true)
  assert.equal(setup.type, 'session.create')
  assert.match(setup.session.instructions, /next natural opportunity/)
  const turn = doubaoSetup({ ...settings, doubaoMode: 'turn' }, true)
  assert.doesNotMatch(turn.session.instructions, /next natural opportunity/)
  assert.deepEqual(turn.session.audio, setup.session.audio)
  assert.equal(setup.session.model, '1.3.0.0')
  assert.deepEqual(setup.extension.video, { frame_format: 'JPEG', frame_rate: 2 })
  assert.deepEqual(setup.session.audio.output, { voice: 'voice_1', format: { type: 'pcm_s16le', rate: 24000 } })
  assert.deepEqual(setup.session.tools?.map(tool => tool.name).sort(), ['send_task', 'stop_task', 'task_status'])
  assert.equal(doubaoSetup(settings, false).session.tools, undefined)
})

test('Screen frames preserve aspect and orientation without upscaling', () => {
  assert.deepEqual(frameSize(3840, 2160), [1280, 720])
  assert.deepEqual(frameSize(1080, 1920), [720, 1280])
  assert.deepEqual(frameSize(640, 480), [640, 480])
  assert.deepEqual(frameSize(2048, 1536), [960, 720])
})

function harness() {
  const sent: Array<{ type: string; audio?: string; image?: string; items?: Array<{ call_id: string; role: string }> }> = []
  const socket = {
    OPEN: 1, readyState: 1, bufferedAmount: 0,
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
    send: (data: string) => { sent.push(JSON.parse(data)) },
    close: () => { socket.readyState = 3 },
  }
  const emit = (type: string, fields = {}): void => { socket.onmessage?.({ data: JSON.stringify({ type, ...fields }) }) }
  const log: string[] = []
  const calls: LiveFunctionCall[] = []
  const events: SessionEvents = {
    onState: (state, reason) => { log.push(reason ?? state) },
    onAudio: (bytes, rate) => { log.push(`audio:${String(rate)}:${String(bytes[0])}`) },
    onMicrophoneError: reason => assert.fail(reason),
    onSpeaking: () => {}, onTurnComplete: () => { log.push('done') },
    onFunctionCall: (call) => { calls.push(call) },
    onInterrupted: () => { log.push('interrupt') },
    onUserUtterance: (text) => { log.push(text) },
    onUtteranceEnd: () => undefined,
    onTranscript: (_role, text) => { log.push(text) },
  }
  const session = new DoubaoSession(events, () => socket as unknown as WebSocket)
  session.start()
  return { socket, sent, emit, log, calls, session }
}

test('Doubao mute, screen backpressure, ASR and server-initiated interruption are independent', (t) => {
  const { session, socket, sent, emit, log } = harness()
  t.after(() => session.stop())
  const audio = new Uint8Array(640)
  session.sendAudio(audio)
  session.setMuted(true)
  emit('session.created')
  session.sendAudio(audio)
  session.sendVideoFrame('image')
  socket.bufferedAmount = 100000
  session.sendVideoFrame('dropped')
  session.setMuted(false)
  session.sendAudio(audio)
  assert.deepEqual(sent.map(x => x.type), [
    'input_audio_mute.commit', 'input_image_buffer.append', 'input_audio_unmute.commit', 'input_audio_buffer.append',
  ])
  assert.equal(sent[1]?.image, 'image')
  assert.equal(sent[3]?.audio, Buffer.from(audio).toString('base64'))
  emit('response.created')
  emit('response.output_text.delta', { delta: '你好' })
  emit('conversation.item.input_audio_transcription.completed', { transcript: '提问' })
  emit('response.output_audio.delta', { delta: 'AQI=' })
  emit('response.canceled')
  emit('response.output_audio.delta', { delta: 'AwQ=' })
  emit('response.created')
  emit('response.output_audio.delta', { delta: 'BQY=' })
  emit('response.done')
  assert.deepEqual(log, ['live', '你好', '提问', 'audio:24000:1', 'interrupt', 'done', 'audio:24000:5', 'done'])
  session.stop()
  assert.equal(sent.at(-1)?.type, 'session.close')
  assert.equal(socket.readyState, 3)
})

test('native context goes through during a response without replacing speech, turn-based announcements wait', (t) => {
  const { session, sent, emit, log } = harness()
  t.after(() => session.stop())
  emit('session.created')
  emit('response.created')
  const note = { text: 'A result', announce: true, state: 'idle', spoken: 'Finished' }
  assert.equal(session.note(note, 'turn'), false)
  assert.equal(session.note(note, 'duplex'), true)
  assert.deepEqual(sent.map(event => event.type), ['conversation.item.create'])
  assert.match(JSON.stringify(sent[0]), /\(tell the user\) A result/)
  emit('response.output_audio.delta', { delta: 'AQI=' })
  emit('response.done')
  assert.deepEqual(log, ['live', 'audio:24000:1', 'done'])
  assert.equal(session.note(note, 'turn'), true)
  assert.deepEqual(sent.slice(1).map(event => event.type), ['conversation.item.create', 'speech_text_buffer.replacement.commit'])
})

test('SeedRealtime holds reply text for late ASR while streaming audio immediately', (t) => {
  const { session, emit, log } = harness()
  t.after(() => session.stop())
  emit('session.created')
  emit('conversation.item.input_audio_transcription.started')
  emit('response.created')
  emit('response.output_text.delta', { delta: '红色' })
  emit('response.output_text.delta', { delta: '圆形' })
  emit('response.output_audio.delta', { delta: 'AQI=' })
  assert.deepEqual(log, ['live', 'audio:24000:1'])
  emit('conversation.item.input_audio_transcription.completed', { text: '什么图案' })
  emit('response.done')
  assert.deepEqual(log, ['live', 'audio:24000:1', '什么图案', '红色圆形', 'done'])
  emit('conversation.item.input_audio_transcription.started')
  emit('response.created')
  emit('response.output_text.delta', { delta: '你好' })
  emit('conversation.item.input_audio_transcription.failed')
  assert.equal(log.at(-1), '你好')
})

test('SeedRealtime delivers ASR text once and coalesces the done event after interruption', (t) => {
  const { session, emit, log } = harness()
  t.after(() => session.stop())
  emit('session.created')
  emit('response.created')
  emit('conversation.item.input_audio_transcription.completed', { text: '看到了什么', transcript: 'fallback' })
  emit('response.canceled')
  emit('response.done')
  emit('response.created')
  emit('response.done')
  assert.deepEqual(log, ['live', '看到了什么', 'interrupt', 'done', 'done'])
})

test('Doubao sends paired memory and collects one response per parallel tool batch', (t) => {
  const { session, sent, emit, calls } = harness()
  t.after(() => session.stop())
  emit('session.created')
  assert.ok(session.seed([{ role: 'user', text: 'history' }]))
  assert.deepEqual(sent.shift()?.items?.map(item => item.role), ['user', 'assistant'])
  const items = [
    { call_id: 'a', name: 'task_status', arguments: '{}' },
    { call_id: 'b', name: 'send_task', arguments: '{"instruction":"test"}' },
  ]
  emit('response.function_call_arguments.done', { items })
  emit('response.function_call_arguments.done', { items })
  assert.equal(calls.length, 2)
  assert.equal(calls[1]?.args.instruction, 'test')
  session.respond(calls[1], { result: 'added' })
  assert.equal(sent.length, 0)
  session.respond(calls[0]!, { result: 'working' })
  assert.deepEqual(sent.shift(), { type: 'conversation.item.create', items: [
    { call_id: 'a', role: 'tool', content: [{ type: 'input_text', text: '{"result":"working"}' }] },
    { call_id: 'b', role: 'tool', content: [{ type: 'input_text', text: '{"result":"added"}' }] },
  ] })
  emit('response.function_call_arguments.done', { items: [{ call_id: 'c', name: 'stop_task', arguments: '{' }] })
  assert.equal(calls.length, 2)
  assert.equal(sent[0]?.items?.[0]?.call_id, 'c')
})

test('SeedRealtime distinguishes invalid keys from missing project access', () => {
  const failure = (message: string) => {
    const { emit, log } = harness()
    emit('error', { error: { message } })
    return connectionErrorKey(log[0] ?? '')
  }
  assert.equal(failure('Volcengine HTTP 401 · Invalid X-Api-Key'), 'error.doubao.key')
  assert.equal(failure('Volcengine HTTP 403 · [resource_id=volc.speech.realtime] requested resource not granted'), 'error.doubao.access')
  assert.equal(failure('Volcengine HTTP 403 · Other restriction'), 'error.connection')
  assert.equal(connectionErrorKey('Bailian HTTP 401'), 'error.connection')
})
