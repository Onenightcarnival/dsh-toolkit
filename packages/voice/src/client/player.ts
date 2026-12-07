/**
 * Gapless playback of streamed 16-bit mono PCM through the Web Audio API.
 * Chunks are scheduled back to back; `stop` silences everything at once.
 */
import { decodePcm16 } from './wav.ts'

/** Lead time before the first chunk of a burst starts, in seconds. */
const START_DELAY = 0.03

export class PcmPlayer {
  private context: AudioContext | undefined
  private readonly sources = new Set<AudioBufferSourceNode>()
  private carry: Uint8Array | undefined
  private nextTime = 0
  private readonly onIdle: () => void

  /**
   * @param onIdle - called when the last scheduled chunk finishes playing.
   */
  constructor(onIdle: () => void) {
    this.onIdle = onIdle
  }

  /** Whether scheduled audio is still playing. */
  get playing(): boolean {
    return this.sources.size > 0
  }

  /**
   * Schedule one chunk of a stream.
   * @param bytes - little-endian 16-bit mono PCM; an odd trailing byte carries into the next chunk.
   * @param sampleRate - sample rate of the stream in Hz.
   */
  enqueue(bytes: Uint8Array, sampleRate: number): void {
    const data = this.carry === undefined ? bytes : join(this.carry, bytes)
    const usable = data.byteLength & ~1
    this.carry = usable === data.byteLength ? undefined : data.slice(usable)
    if (usable === 0) return
    const context = (this.context ??= new AudioContext())
    if (context.state === 'suspended') void context.resume()
    const samples = decodePcm16(data.subarray(0, usable))
    const buffer = context.createBuffer(1, samples.length, sampleRate)
    buffer.copyToChannel(samples, 0)
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    const startAt = Math.max(this.nextTime, context.currentTime + START_DELAY)
    this.nextTime = startAt + buffer.duration
    this.sources.add(source)
    source.onended = () => {
      this.sources.delete(source)
      if (this.sources.size === 0) this.onIdle()
    }
    source.start(startAt)
  }

  /** Close the current stream: drop a dangling odd byte. */
  endStream(): void {
    this.carry = undefined
  }

  /** Silence all scheduled audio. `onIdle` is not called. */
  stop(): void {
    for (const source of this.sources) {
      source.onended = null
      try { source.stop() } catch { /* not started */ }
    }
    this.sources.clear()
    this.carry = undefined
    this.nextTime = 0
  }

  /** Stop playback and release the audio device. */
  dispose(): void {
    this.stop()
    void this.context?.close()
    this.context = undefined
  }
}

function join(head: Uint8Array, tail: Uint8Array): Uint8Array {
  const joined = new Uint8Array(head.byteLength + tail.byteLength)
  joined.set(head, 0)
  joined.set(tail, head.byteLength)
  return joined
}
