import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { bytesToBase64 } from '../src/client/base64.ts'
import type { SessionEvents } from '../src/client/controller.ts'
import { QwenLiveSession, TRAILING_CHUNKS, TRANSCRIPT_WAIT_MS } from '../src/client/qwen-live-session.ts'
import { UTTERANCE_GAP_MS } from '../src/client/utterances.ts'
import type { MemoryTurn } from '../src/protocol.ts'

/** The relay's side of a call. */
class Socket {
  readonly OPEN = 1
  readyState = 1
  bufferedAmount = 0
  closed = false
  sent: Array<Record<string, unknown>> = []
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number; reason: string }) => void
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>) }
  close(): void { this.closed = true }
  emit(type: string, fields: Record<string, unknown> = {}): void { this.onmessage?.({ data: JSON.stringify({ type, ...fields }) }) }
}

function harness(t: TestContext) {
  const socket = new Socket()
  const log: string[] = []
  const events: SessionEvents = {
    onState: (state, reason) => { log.push(reason ?? state) },
    onAudio: (bytes, rate) => { log.push(`audio:${String(rate)}:${String(new DataView(bytes.buffer).getInt16(0, true))}`) },
    onMicrophoneError: reason => assert.fail(reason),
    onSpeaking: () => assert.fail('playback tells when the model speaks'),
    onTurnComplete: () => assert.fail('the service reports no turns'),
    onInterrupted: () => assert.fail('the service reports no interruption'),
    onUserUtterance: text => assert.fail(text),
    onFunctionCall: (call) => { log.push(`call:${call.id}:${call.name}:${JSON.stringify(call.args)}`) },
    onUtteranceEnd: (role) => { log.push(`end:${role}`) },
    onTranscript: (role, text) => { log.push(`${role}:${text}`) },
  }
  const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
  const session = new QwenLiveSession(events, (ms, run) => {
    const timer = { ms, run, cancelled: false }
    timers.push(timer)
    return () => { timer.cancelled = true }
  }, () => socket as unknown as WebSocket)
  t.after(() => { session.stop() })
  return {
    session, socket, log,
    /** Bring the call live and forget what opening it sent. */
    live: (): void => {
      session.start()
      socket.onopen?.()
      socket.emit('session.created')
      socket.emit('session.updated')
      socket.sent.length = 0
      log.length = 0
    },
    /** Run the timers set for at most `ms`. */
    elapse: (ms: number): void => {
      for (const timer of timers.splice(0)) {
        if (timer.cancelled) continue
        if (timer.ms <= ms) timer.run()
        else timers.push(timer)
      }
    },
    /** Events the call sent, without their ids. */
    commands: () => socket.sent.map(({ event_id: id, ...event }) => {
      assert.match(String(id), /^client_\d+$/)
      return event
    }),
    /** A chunk of output audio whose samples all have one value. */
    chunk: (sample: number): void => { socket.emit('session.output_audio.delta', { delta: bytesToBase64(new Uint8Array(Int16Array.of(sample, sample).buffer)) }) },
  }
}

test('a Qwen-Audio-Live call opens over the relay with its memory and sends the microphone once it is live', (t) => {
  const h = harness(t)
  const turns: readonly MemoryTurn[] = [{ role: 'user', text: '登录页用手机号登录' }]
  assert.equal(h.session.seed(turns), true)
  h.session.start()
  assert.equal(h.session.seed(turns), false)
  h.socket.onopen?.()
  assert.deepEqual(h.socket.sent.splice(0), [{ type: 'call', memory: turns }])
  h.socket.emit('session.created')
  h.session.sendAudio(Uint8Array.of(1, 2))
  assert.deepEqual([h.socket.sent, h.log], [[], []])
  h.socket.emit('session.updated')
  assert.deepEqual(h.log, ['live'])
  h.session.sendAudio(Uint8Array.of(1, 2))
  h.session.setMuted(true)
  h.session.sendAudio(Uint8Array.of(3, 4))
  h.session.setMuted(false)
  assert.deepEqual(h.commands(), [
    { type: 'session.input_audio.append', audio: 'AQI=' },
    { type: 'session.input_audio.mute' },
    { type: 'session.input_audio.unmute' },
  ])
  assert.equal('sendVideoFrame' in h.session, false)
})

test('a call muted while it connects opens muted', (t) => {
  const h = harness(t)
  h.session.setMuted(true)
  h.session.start()
  h.socket.emit('session.updated')
  assert.deepEqual(h.commands(), [{ type: 'session.input_audio.mute' }])
})

test('silence between utterances is left out, except the end of one and the chunk before the next', (t) => {
  const h = harness(t)
  h.live()
  h.chunk(1)
  h.chunk(2)
  assert.deepEqual(h.log, [])
  h.chunk(-5000)
  assert.deepEqual(h.log.splice(0), ['audio:24000:2', 'audio:24000:-5000'])
  for (let index = 1; index <= TRAILING_CHUNKS + 3; index += 1) h.chunk(index)
  assert.deepEqual(h.log.splice(0), Array.from({ length: TRAILING_CHUNKS }, (_, index) => `audio:24000:${String(index + 1)}`))
  h.chunk(6000)
  h.chunk(7)
  h.chunk(7000)
  assert.deepEqual(h.log, [`audio:24000:${String(TRAILING_CHUNKS + 3)}`, 'audio:24000:6000', 'audio:24000:7', 'audio:24000:7000'])
})

test('words of the model wait for the transcript they answer, and a lone full stop opens no utterance', (t) => {
  const h = harness(t)
  h.live()
  h.socket.emit('session.output_transcript.delta', { delta: '好的', start_ms: 5520, end_ms: 5520 })
  assert.deepEqual(h.log, [])
  h.socket.emit('session.input_transcript.delta', { delta: '帮我修一下登录页。', start_ms: 720, end_ms: 5280 })
  h.socket.emit('session.output_transcript.delta', { delta: '，我来修', start_ms: 5520, end_ms: 6000 })
  assert.deepEqual(h.log, ['user:帮我修一下登录页。', 'model:好的', 'model:，我来修'])
  h.elapse(UTTERANCE_GAP_MS)
  h.log.length = 0
  h.socket.emit('session.output_transcript.delta', { delta: '。', start_ms: 5520, end_ms: 8000 })
  assert.deepEqual(h.log, [])
  // An announcement answers nobody: its words wait for the time limit alone.
  h.socket.emit('session.output_transcript.delta', { delta: '修好了', start_ms: 20_000, end_ms: 20_000 })
  assert.deepEqual(h.log, [])
  h.elapse(TRANSCRIPT_WAIT_MS)
  assert.deepEqual(h.log, ['model:修好了'])
})

test('the backend\'s function calls are answered once, and nothing asks it to continue', (t) => {
  const h = harness(t)
  h.live()
  h.socket.emit('response.event', { event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'send_task', arguments: '{"instruction":"修登录页","mode":"next"}' } } })
  assert.deepEqual(h.log, ['call:c1:send_task:{"instruction":"修登录页","mode":"next"}'])
  const call = { id: 'c1', name: 'send_task', args: {} }
  h.session.respond(call, { result: 'Queued.' })
  h.session.respond(call, { result: 'again' })
  assert.deepEqual(h.commands(), [{ type: 'response.item.create', item: { type: 'function_call_output', call_id: 'c1', output: '{"result":"Queued."}' } }])
})

test('an announced note is commentary, any other one silent context', (t) => {
  const h = harness(t)
  assert.equal(h.session.note({ text: 'Done.', announce: true, state: '' }), false)
  h.live()
  assert.equal(h.session.note({ text: 'Progress: 读代码', announce: false, state: '' }), true)
  assert.equal(h.session.note({ text: 'Done.', announce: true, state: '' }), true)
  assert.deepEqual(h.commands(), [
    { type: 'session.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '[system note] Progress: 读代码' }] } },
    { type: 'session.commentary.append', content: '[system note] (tell the user) Done.' },
  ])
})

test('a refused session, an unusable backend and a lost relay end the call with the reason', (t) => {
  const refused = harness(t)
  refused.session.start()
  refused.socket.emit('error', { error: { code: 'invalid_session_configuration', message: 'Invalid voice' } })
  assert.deepEqual(refused.log, ['Qwen-Audio-Live · invalid_session_configuration · Invalid voice'])
  assert.equal(refused.socket.closed, true)

  const backend = harness(t)
  backend.live()
  backend.socket.emit('response.event', { event: { type: 'response.failed', response: { error: { code: 'InvalidParameter', message: 'Model not found.' } } } })
  assert.deepEqual(backend.log, ['Qwen-Audio-Live · InvalidParameter · Model not found.'])

  const lost = harness(t)
  lost.live()
  lost.socket.onclose?.({ code: 1006, reason: '' })
  assert.deepEqual(lost.log, ['Qwen-Audio-Live closed (1006)'])
})

test('hanging up closes the session and the relay', (t) => {
  const h = harness(t)
  h.live()
  h.session.stop()
  assert.deepEqual(h.commands(), [{ type: 'session.close' }])
  assert.deepEqual(h.log, ['closed'])
  assert.equal(h.socket.closed, true)
})
