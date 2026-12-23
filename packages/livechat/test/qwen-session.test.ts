import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionEvents } from '../src/client/controller.ts'
import { QwenSession } from '../src/client/qwen-session.ts'

test('Qwen streams duplex PCM only after setup and preserves barge-in, calls and workspace notes', (t) => {
  const sent: Array<{ type: string; audio?: string; item?: unknown; session?: { instructions?: string } }> = []
  let closed = false
  const socket = {
    OPEN: 1, readyState: 1, bufferedAmount: 0,
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
    send: (data: string) => { sent.push(JSON.parse(data) as { type: string }) },
    close: () => { closed = true },
  }
  const emit = (type: string, fields = {}): void => { socket.onmessage?.({ data: JSON.stringify({ type, ...fields }) }) }
  const log: string[] = []
  const events: SessionEvents = {
    onState: (state, reason) => { log.push(reason ?? state) },
    onAudio: (bytes, rate) => { log.push(`audio:${String(rate)}:${String(bytes[0])}`) },
    onMicrophoneError: reason => assert.fail(reason),
    onSpeaking: () => {}, onTurnComplete: () => {},
    onFunctionCall: (call) => { log.push(`call:${call.name}:${JSON.stringify(call.args)}`) },
    onInterrupted: () => { log.push('interrupt') },
    onUserUtterance: (text) => { log.push(text) },
    onUtteranceEnd: () => undefined,
    onTranscript: (_role, text) => { log.push(text) },
  }
  const session = new QwenSession(events, () => socket as unknown as WebSocket)
  t.after(() => { session.stop() })
  session.start()
  session.sendAudio(Uint8Array.of(1, 2))
  assert.equal(sent.length, 0)
  const turns = [
    { role: 'user', text: '写一篇《三国演义》的书评。' },
    { role: 'model', text: '好的。' },
    { role: 'user', text: '改成《红楼梦》。' },
    { role: 'note', text: '已完成《红楼梦》书评。' },
  ] as const
  assert.equal(session.seed(turns), false)
  emit('session.updated', { session: { instructions: 'Base.' } })
  assert.equal(session.seed(turns), true)
  assert.deepEqual(sent.map(row => row.type), ['session.update'])
  const base = sent.pop()?.session?.instructions
  assert.ok(base?.startsWith('Base.'))
  assert.ok(base?.endsWith(JSON.stringify(turns)))
  emit('session.updated', { session: { instructions: base } })
  session.sendAudio(Uint8Array.of(1, 2))
  assert.deepEqual(sent.pop(), { type: 'input_audio_buffer.append', audio: 'AQI=' })
  session.pauseAudio()
  assert.ok(sent.pop()?.audio)
  emit('response.created')
  emit('response.audio.delta', { delta: 'AQI=' })
  emit('response.audio_transcript.delta', { delta: 'reply' })
  emit('input_audio_buffer.speech_started')
  emit('response.audio.delta', { delta: 'AwQ=' })
  emit('response.audio_transcript.delta', { delta: 'stale' })
  emit('conversation.item.input_audio_transcription.completed', { transcript: 'question' })
  emit('response.done')
  // A function result waits for the response that made the call, then asks for the next response.
  emit('response.created')
  emit('response.function_call_arguments.done', { call_id: 'call1', name: 'send_task', arguments: '{"instruction":"查资料"}' })
  session.respond({ id: 'call1', name: 'send_task', args: {} }, { result: 'Started.' })
  assert.equal(session.note({ text: 'Progress', state: 'The agent is working.', announce: false }), false)
  assert.equal(sent.length, 0)
  emit('response.done')
  assert.deepEqual([...sent], [
    { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'call1', output: '{"result":"Started."}' } },
    { type: 'response.create' },
  ])
  // A note rewrites the state section; an announced one asks for a response and is withdrawn once spoken.
  sent.length = 0
  assert.equal(session.note({ text: 'Progress', state: 'The agent is working.', announce: false }), true)
  assert.equal(session.note({ text: 'The work is finished.', state: 'Nothing is running.', announce: true }), true)
  assert.deepEqual(sent.map(row => row.type), ['session.update', 'session.update', 'response.create'])
  assert.equal(sent[0]?.session?.instructions, `${base}\n\nWorkspace state:\nThe agent is working.`)
  assert.equal(sent[1]?.session?.instructions, `${base}\n\nWorkspace state:\nNothing is running.\n(tell the user) The work is finished.`)
  emit('response.created')
  emit('response.done')
  assert.equal(sent[3]?.session?.instructions, `${base}\n\nWorkspace state:\nNothing is running.`)
  emit('error', { error: { code: 'expired', message: 'session expired' } })
  session.stop()
  assert.equal(closed, true)
  assert.deepEqual(log, ['live', 'audio:24000:1', 'reply', 'interrupt', 'question', 'call:send_task:{"instruction":"查资料"}', 'Bailian WebSocket · expired · session expired'])
})
