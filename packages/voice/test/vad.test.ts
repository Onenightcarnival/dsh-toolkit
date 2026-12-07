import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_VAD, Framer, rms, Vad, type VadEvent } from '../src/client/vad.ts'

const { frameSize, sampleRate } = DEFAULT_VAD
const FRAME_MS = frameSize / sampleRate * 1000

function tone(level: number): Float32Array {
  const frame = new Float32Array(frameSize)
  for (let index = 0; index < frameSize; index += 1) frame[index] = level * Math.SQRT2 * Math.sin(index / 5)
  return frame
}

/** A detector past its calibration frames, seeded with a quiet room. */
function quiet(options = DEFAULT_VAD): Vad {
  const vad = new Vad(options)
  feed(vad, 0.001, 300)
  return vad
}

function feed(vad: Vad, level: number, ms: number): VadEvent[] {
  const events: VadEvent[] = []
  for (let elapsed = 0; elapsed < ms; elapsed += FRAME_MS) events.push(...vad.push(tone(level)))
  return events
}

test('rms of a sine frame matches its level', () => {
  assert.ok(Math.abs(rms(tone(0.1)) - 0.1) < 0.01)
  assert.equal(rms(new Float32Array(0)), 0)
})

test('speech opens after startMs and closes after endMs of silence', () => {
  const vad = quiet()
  assert.deepEqual(feed(vad, 0.001, 500), [])
  const opened = feed(vad, 0.1, 600)
  assert.deepEqual(opened, [{ type: 'start' }])
  assert.equal(vad.active, true)
  const closed = feed(vad, 0.001, 800)
  assert.equal(closed.length, 1)
  const [event] = closed
  assert.equal(event?.type, 'end')
  assert.equal(vad.active, false)
  if (event?.type !== 'end') return
  const seconds = event.samples.length / sampleRate
  // 300 ms pre-roll + 600 ms speech + 200 ms tail
  assert.ok(seconds > 1 && seconds < 1.2, `utterance length ${String(seconds)}`)
})

test('a short burst is discarded', () => {
  const vad = quiet()
  assert.deepEqual(feed(vad, 0.1, 160), [{ type: 'start' }])
  assert.deepEqual(feed(vad, 0.001, 800), [{ type: 'discard' }])
})

test('the threshold follows the noise floor', () => {
  const vad = new Vad()
  assert.deepEqual(feed(vad, 0.02, 3000), [])
  assert.ok(vad.threshold > 0.05)
  assert.deepEqual(feed(vad, 0.04, 400), [])
  assert.deepEqual(feed(vad, 0.3, 200), [{ type: 'start' }])
})

test('boost raises the threshold', () => {
  const boosted = quiet()
  boosted.setBoost(4)
  assert.deepEqual(feed(boosted, 0.03, 200), [])
  assert.deepEqual(feed(quiet(), 0.03, 200), [{ type: 'start' }])
})

test('an utterance closes at maxSpeechMs', () => {
  const vad = quiet({ ...DEFAULT_VAD, maxSpeechMs: 1000 })
  const events = feed(vad, 0.1, 1500)
  assert.deepEqual(events.map(event => event.type), ['start', 'end', 'start'])
})

test('Framer cuts a stream into fixed frames', () => {
  const framer = new Framer(4)
  assert.deepEqual(framer.push(Float32Array.of(1, 2, 3)), [])
  assert.deepEqual(framer.push(Float32Array.of(4, 5, 6, 7, 8, 9)).map(frame => [...frame]), [[1, 2, 3, 4], [5, 6, 7, 8]])
  assert.deepEqual(framer.push(Float32Array.of(10, 11, 12)).map(frame => [...frame]), [[9, 10, 11, 12]])
})
