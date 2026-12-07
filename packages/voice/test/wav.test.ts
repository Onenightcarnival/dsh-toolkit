import test from 'node:test'
import assert from 'node:assert/strict'
import { decodePcm16, encodeWav } from '../src/client/wav.ts'

test('encodeWav writes a 16-bit mono RIFF header and clipped samples', () => {
  const bytes = encodeWav(Float32Array.of(0, 0.5, -0.5, 2, -2), 16000)
  const view = new DataView(bytes.buffer)
  const text = (offset: number): string => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  assert.equal(bytes.length, 44 + 10)
  assert.equal(text(0), 'RIFF')
  assert.equal(view.getUint32(4, true), bytes.length - 8)
  assert.equal(text(8), 'WAVE')
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(28, true), 32000)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(text(36), 'data')
  assert.equal(view.getUint32(40, true), 10)
  assert.deepEqual([0, 1, 2, 3, 4].map(index => view.getInt16(44 + index * 2, true)), [0, 16384, -16384, 32767, -32768])
})

test('decodePcm16 inverts the sample encoding', () => {
  const samples = decodePcm16(encodeWav(Float32Array.of(0, 0.25, -0.25, -1), 8000).subarray(44))
  assert.deepEqual([...samples].map(sample => Math.round(sample * 100) / 100), [0, 0.25, -0.25, -1])
})
