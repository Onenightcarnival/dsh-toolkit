import test from 'node:test'
import assert from 'node:assert/strict'
import type { CaptureOptions } from '../src/client/capture.ts'
import { VoiceController, type FeedChange, type FeedEntry, type SessionPort, type VoiceDeps } from '../src/client/controller.ts'
import type { VoiceFailure, VoiceStatus } from '../src/protocol.ts'
import type { SpeechQueueOptions } from '../src/client/speech-queue.ts'
import { DEFAULT_VAD } from '../src/client/vad.ts'

const STATUS: VoiceStatus = {
  ok: true,
  configured: true,
  credential: 'KEY',
  settings: { transcriptionModel: 'stt', speechModel: 'tts', voice: 'v', language: '', endSilenceMs: 700 },
}
const FRAME_MS = DEFAULT_VAD.frameSize / DEFAULT_VAD.sampleRate * 1000

function tone(level: number): Float32Array {
  const frame = new Float32Array(DEFAULT_VAD.frameSize)
  for (let index = 0; index < frame.length; index += 1) frame[index] = level * Math.SQRT2 * Math.sin(index / 5)
  return frame
}

interface Harness {
  controller: VoiceController
  log: string[]
  spoken: string[]
  speech: { busy: boolean; options?: SpeechQueueOptions }
  port: SessionPort & { setRunning(value: boolean): void; publish(change: FeedChange): void }
  /** Feed microphone audio at one level for a duration. */
  mic(level: number, ms: number): void
  /** Speak one utterance and wait for its transcript to be handled. */
  say(text: string): Promise<void>
}

function harness(overrides: Partial<VoiceDeps> = {}, status: VoiceStatus | VoiceFailure = STATUS): Harness {
  const log: string[] = []
  const spoken: string[] = []
  const speech: Harness['speech'] = { busy: false }
  let capture: CaptureOptions | undefined
  let transcript = ''
  let running = false
  let change: FeedChange = { kind: 'replace', entries: [] }
  const runningListeners = new Set<() => void>()
  const feedListeners = new Set<() => void>()
  const port: Harness['port'] = {
    running: () => running,
    onRunning: (listener) => {
      runningListeners.add(listener)
      return () => { runningListeners.delete(listener) }
    },
    feed: {
      getSnapshot: () => ({ change }),
      subscribe: (listener) => {
        feedListeners.add(listener)
        return () => { feedListeners.delete(listener) }
      },
    },
    send: async (text) => { log.push(`send:${text}`) },
    cancel: async () => {
      log.push('cancel')
      port.setRunning(false)
    },
    setRunning: (value) => {
      running = value
      for (const listener of runningListeners) listener()
    },
    publish: (next) => {
      change = next
      for (const listener of feedListeners) listener()
    },
  }
  const controller = new VoiceController({
    createCapture: () => ({
      start: async (options) => { capture = options },
      stop: () => { log.push('capture.stop') },
    }),
    createSpeech: (options) => {
      speech.options = options
      return {
        get busy() { return speech.busy },
        enqueue: (text) => {
          spoken.push(text)
          speech.busy = true
        },
        stop: () => {
          log.push('speech.stop')
          speech.busy = false
        },
        dispose: () => { speech.busy = false },
      }
    },
    status: async () => status,
    transcribe: async () => transcript,
    ...overrides,
  })
  const mic = (level: number, ms: number): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += FRAME_MS) capture?.onFrame(tone(level))
  }
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
  }
  return {
    controller, log, spoken, speech, port, mic,
    say: async (text) => {
      transcript = text
      mic(0.2, 600)
      mic(0.0005, 800)
      await settle()
    },
  }
}

const chunk = (text: string, turn?: number, step = 0): FeedChange => ({
  kind: 'append',
  entries: [{ type: 'transient', event: { data: { ...(turn === undefined ? {} : { turn, step }), chunk: { type: 'text-delta', text } } } }],
})
const event = (type: string, data?: unknown): FeedEntry => ({ type: 'event', event: { type, data } })
const append = (type: string, data?: unknown): FeedChange => ({ kind: 'append', entries: [event(type, data)] })
const committed = (turn: number, text: string, extra: Record<string, unknown> = {}): FeedChange => ({
  kind: 'settle-assistant',
  entry: event('assistant/message', { turn, step: 0, message: { content: [{ type: 'text', text }] }, ...extra }),
})

async function started(overrides: Partial<VoiceDeps> = {}): Promise<Harness> {
  const h = harness(overrides)
  await h.controller.start('s1', h.port)
  h.mic(0.0005, 400)
  return h
}

test('start requires a configured provider', async () => {
  const h = harness({}, { ...STATUS, configured: false })
  await h.controller.start('s1', h.port)
  assert.deepEqual(h.controller.getSnapshot(), { phase: 'off', error: { code: 'unconfigured', detail: 'KEY' } })
})

test('a microphone failure ends voice mode with its reason', async () => {
  const h = harness({ createCapture: () => ({ start: async () => { throw new Error('Permission denied') }, stop: () => undefined }) })
  await h.controller.start('s1', h.port)
  assert.deepEqual(h.controller.getSnapshot(), { phase: 'off', error: { code: 'microphone', detail: 'Permission denied' } })
})

test('an utterance becomes a prompt and the reply is spoken by sentence', async () => {
  const h = await started()
  assert.equal(h.controller.getSnapshot().phase, 'listening')
  h.mic(0.2, 300)
  assert.equal(h.controller.getSnapshot().phase, 'hearing')
  await h.say('运行测试')
  assert.deepEqual(h.log, ['speech.stop', 'speech.stop', 'send:运行测试'])
  assert.equal(h.controller.getSnapshot().phase, 'thinking')
  h.port.setRunning(true)
  h.port.publish(chunk('好的。我'))
  h.port.publish(chunk('现在开始'))
  assert.deepEqual(h.spoken, ['好的。'])
  assert.equal(h.controller.getSnapshot().phase, 'speaking')
  h.port.publish({ kind: 'append', entries: [event('assistant/message')] })
  h.port.publish({ kind: 'settle-assistant' })
  assert.deepEqual(h.spoken, ['好的。', '我现在开始'])
  h.port.setRunning(false)
  h.port.publish({ kind: 'append', entries: [event('turn/end')] })
  h.speech.busy = false
  h.speech.options?.onIdle()
  assert.equal(h.controller.getSnapshot().phase, 'listening')
})

test('speaking during the reply stops playback, cancels the turn and sends the new prompt', async () => {
  const h = await started()
  await h.say('第一句')
  h.port.setRunning(true)
  h.port.publish(append('turn/start', { turn: 3 }))
  h.port.publish(chunk('这是一段很长的回答。', 3))
  h.log.length = 0
  h.mic(0.6, 300)
  assert.deepEqual(h.log, ['speech.stop'])
  assert.equal(h.controller.getSnapshot().phase, 'hearing')
  h.port.publish(chunk('后面的内容不朗读。', 3))
  assert.deepEqual(h.spoken, ['这是一段很长的回答。'])
  await h.say('停，换个做法')
  assert.deepEqual(h.log, ['speech.stop', 'speech.stop', 'cancel', 'send:停，换个做法'])
  h.port.setRunning(true)
  h.port.publish(append('turn/start', { turn: 4 }))
  h.port.publish(chunk('好，换一种。', 4))
  assert.deepEqual(h.spoken, ['这是一段很长的回答。', '好，换一种。'])
})

test('the interrupted reply committed after the cancel is not spoken again', async () => {
  const h = await started()
  await h.say('第一句')
  h.port.setRunning(true)
  h.port.publish(append('turn/start', { turn: 3 }))
  h.port.publish(chunk('第一段回复的开头。还没读完的部分', 3))
  h.mic(0.6, 300)
  await h.say('第二句')
  h.port.publish(chunk('取消返回后才到的尾巴。', 3))
  h.port.publish(committed(3, '第一段回复的开头。还没读完的部分取消返回后才到的尾巴。', { interrupted: true }))
  h.port.publish(append('turn/end', { turn: 3, reason: { kind: 'aborted' } }))
  assert.equal(h.controller.getSnapshot().phase, 'thinking')
  h.port.setRunning(true)
  h.port.publish(append('turn/start', { turn: 4 }))
  h.port.publish(chunk('这是第二段回复。', 4))
  h.port.publish(committed(4, '这是第二段回复。'))
  assert.deepEqual(h.spoken, ['第一段回复的开头。', '这是第二段回复。'])
})

test('a prompt that cancels a turn of unknown number waits for the next turn', async () => {
  const h = harness()
  h.port.setRunning(true)
  await h.controller.start('s1', h.port)
  h.mic(0.0005, 400)
  await h.say('打断')
  assert.deepEqual(h.log.filter(entry => entry !== 'speech.stop'), ['cancel', 'send:打断'])
  h.port.publish(committed(7, '语音模式开启前就在生成的回复。', { interrupted: true }))
  h.port.publish(chunk('旧回合的残留。', 7))
  assert.deepEqual(h.spoken, [])
  h.port.publish(append('turn/start', { turn: 8 }))
  h.port.publish(chunk('新回合的回复。', 8))
  assert.deepEqual(h.spoken, ['新回合的回复。'])
})

test('a turn cancelled from the interface silences playback', async () => {
  const h = await started()
  h.port.publish(append('turn/start', { turn: 1 }))
  h.port.publish(chunk('正在朗读的回复。', 1))
  h.log.length = 0
  h.port.publish(append('turn/end', { turn: 1, reason: { kind: 'aborted' } }))
  assert.deepEqual(h.log, ['speech.stop'])
})

test('a committed reply of a streamed step is not spoken twice', async () => {
  const h = await started()
  h.port.publish(chunk('第一步的话。', 2, 0))
  h.port.publish(committed(2, '第一步的话。'))
  h.port.publish({ kind: 'settle-assistant', entry: event('assistant/message', { turn: 2, step: 1, message: { content: [{ type: 'text', text: '第二步没有流式。' }] } }) })
  assert.deepEqual(h.spoken, ['第一步的话。', '第二步没有流式。'])
})

test('an empty transcript sends nothing', async () => {
  const h = await started()
  await h.say('')
  assert.deepEqual(h.log.filter(entry => entry.startsWith('send')), [])
  assert.equal(h.controller.getSnapshot().phase, 'listening')
})

test('a non-streamed reply is spoken from the settled message', async () => {
  const h = await started()
  h.port.publish({
    kind: 'settle-assistant',
    entry: event('assistant/message', { message: { content: [{ type: 'reasoning', text: '想' }, { type: 'text', text: '已完成。' }] } }),
  })
  assert.deepEqual(h.spoken, ['已完成。'])
})

test('a streamed reply settled with its message speaks the tail once', async () => {
  const h = await started()
  h.port.publish(chunk('三个字'))
  h.port.publish({ kind: 'settle-assistant', entry: event('assistant/message', { message: { content: [{ type: 'text', text: '三个字' }] } }) })
  h.port.publish({ kind: 'append', entries: [event('turn/end')] })
  assert.deepEqual(h.spoken, ['三个字'])
})

test('an abandoned or failed attempt drops its unspoken tail', async () => {
  const h = await started()
  h.port.publish(chunk('第一句。半句'))
  h.port.publish({ kind: 'settle-assistant' })
  h.port.publish(chunk('第二次。又半句'))
  h.port.publish({ kind: 'append', entries: [event('assistant/attempt')] })
  h.port.publish(chunk('重试后的回答。'))
  assert.deepEqual(h.spoken, ['第一句。', '第二次。', '重试后的回答。'])
})

test('a transcription failure is reported and voice mode stays on', async () => {
  const h = await started({ transcribe: async () => { throw new Error('HTTP 502') } })
  await h.say('x')
  assert.deepEqual(h.controller.getSnapshot(), { phase: 'listening', sessionId: 's1', error: { code: 'transcribe', detail: 'HTTP 502' } })
})

test('stop releases the microphone and ignores later events', async () => {
  const h = await started()
  h.controller.stop()
  assert.deepEqual(h.controller.getSnapshot(), { phase: 'off' })
  assert.ok(h.log.includes('capture.stop'))
  h.port.publish(chunk('不会朗读。'))
  assert.deepEqual(h.spoken, [])
})

test('the end-of-speech pause follows the settings', async () => {
  const h = harness({}, { ...STATUS, settings: { ...STATUS.settings, endSilenceMs: 1500 } })
  await h.controller.start('s1', h.port)
  h.mic(0.0005, 400)
  h.mic(0.2, 600)
  h.mic(0.0005, 1000)
  assert.equal(h.controller.getSnapshot().phase, 'hearing')
  h.mic(0.0005, 600)
  assert.notEqual(h.controller.getSnapshot().phase, 'hearing')
})
