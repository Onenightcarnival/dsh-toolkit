import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { SessionEvents } from '../src/client/controller.ts'
import { QwenSession } from '../src/client/qwen-session.ts'

test('Qwen opens duplex audio only after setup, handles barge-in, and releases the microphone', async (t) => {
  const track = { enabled: true, stopped: false, stop() { this.stopped = true } }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  const sent: Array<{ type: string; item?: unknown }> = []
  const channel = {
    readyState: 'open', onmessage: undefined as ((event: { data: string }) => void) | undefined,
    send: (data: string) => { sent.push(JSON.parse(data) as { type: string }) },
  }
  const emit = (type: string, fields = {}): void => { channel.onmessage?.({ data: JSON.stringify({ type, ...fields }) }) }
  let attached: unknown
  class Peer {
    connectionState = 'connected'
    iceGatheringState = 'complete'
    localDescription = { sdp: 'v=0' }
    ondatachannel?: (event: { channel: typeof channel }) => void
    createDataChannel() { return {} }
    addTransceiver(kind: string, options: { direction: string }) {
      assert.equal(kind, 'audio')
      assert.equal(options.direction, 'sendrecv')
      return { sender: { replaceTrack: async (value: unknown) => { attached = value } } }
    }
    createOffer() { return this.localDescription }
    setLocalDescription() {}
    setRemoteDescription() { this.ondatachannel?.({ channel }) }
    close() {}
  }
  for (const [key, value] of Object.entries({
    navigator: { mediaDevices: { getUserMedia: async () => stream } }, RTCPeerConnection: Peer, Audio: class { pause() {} },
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
    onSpeaking: () => {}, onTurnComplete: () => {},
    onInterrupted: () => { log.push('interrupt') },
    onUserUtterance: (text) => { log.push(text) },
    onTranscript: (_role, text) => { log.push(text) },
  }
  const session = new QwenSession(events, async () => ({ ok: true, sdp: 'v=0', setup: { type: 'session.update' } }))
  t.after(() => { session.stop() })
  session.start()
  await setImmediate()
  emit('session.created')
  assert.deepEqual(sent.map(row => row.type), ['session.update'])
  assert.equal(attached, undefined)
  session.setMuted(true)
  emit('session.updated')
  await setImmediate()
  assert.equal(attached, track)
  assert.equal(track.enabled, false)
  session.setMuted(false)
  assert.equal(track.enabled, true)
  emit('response.created')
  emit('response.audio_transcript.delta', { delta: 'reply' })
  emit('input_audio_buffer.speech_started')
  emit('response.audio_transcript.delta', { delta: 'stale' })
  emit('conversation.item.input_audio_transcription.completed', { transcript: 'question' })
  emit('response.done')
  emit('response.created')
  emit('response.function_call_arguments.done', { call_id: 'call1', name: 'task_status', arguments: '{}' })
  assert.deepEqual(sent.map(row => row.type), ['session.update'])
  emit('error', { error: { code: 'expired', message: 'session expired' } })
  session.stop()
  assert.equal(track.stopped, true)
  assert.deepEqual(log, ['live', 'reply', 'interrupt', 'question', 'Bailian WebRTC · expired · session expired'])
})
