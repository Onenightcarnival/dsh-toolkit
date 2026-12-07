/**
 * Energy-based voice activity detector over fixed-size mono PCM frames.
 * Seeds the noise floor from the first frames, tracks it while idle, opens an
 * utterance after sustained speech and closes it after sustained silence.
 */

/** Detector tuning. Durations are milliseconds; levels are RMS of samples in [-1, 1]. */
export interface VadOptions {
  /** Sample rate of the pushed frames. */
  readonly sampleRate: number
  /** Samples per pushed frame. */
  readonly frameSize: number
  /** Speech duration that opens an utterance. */
  readonly startMs: number
  /** Silence duration that closes an utterance. */
  readonly endMs: number
  /** Audio kept from before the opening frame. */
  readonly preRollMs: number
  /** Voiced duration below which a closed utterance is discarded. */
  readonly minSpeechMs: number
  /** Utterance length that forces a close. */
  readonly maxSpeechMs: number
  /** Lower bound of the speech threshold. */
  readonly minRms: number
  /** Speech threshold as a multiple of the tracked noise floor. */
  readonly noiseRatio: number
}

export const DEFAULT_VAD: VadOptions = {
  sampleRate: 16000,
  frameSize: 320,
  startMs: 120,
  endMs: 700,
  preRollMs: 300,
  minSpeechMs: 250,
  maxSpeechMs: 60_000,
  minRms: 0.012,
  noiseRatio: 3,
}

/** `start`: an utterance opened. `end`: it closed with its samples. `discard`: it closed below the minimum voiced duration. */
export type VadEvent =
  | { readonly type: 'start' }
  | { readonly type: 'end'; readonly samples: Float32Array }
  | { readonly type: 'discard' }

/** Silence threshold as a fraction of the speech threshold. */
const HYSTERESIS = 0.6
/** Noise-floor smoothing per idle frame. */
const NOISE_SMOOTHING = 0.05
/** Trailing silence kept on a closed utterance. */
const TAIL_MS = 200
/** Leading frames whose mean level seeds the noise floor. */
const CALIBRATION_FRAMES = 15

/**
 * Root mean square of one frame.
 * @param frame - samples in [-1, 1].
 * @returns the RMS level; 0 for an empty frame.
 */
export function rms(frame: Float32Array): number {
  if (frame.length === 0) return 0
  let sum = 0
  for (const sample of frame) sum += sample * sample
  return Math.sqrt(sum / frame.length)
}

export class Vad {
  private readonly options: VadOptions
  private readonly frameMs: number
  private readonly preRoll: Float32Array[] = []
  private utterance: Float32Array[] = []
  private speaking = false
  private noise = 0
  private speechRun = 0
  private silenceRun = 0
  private voicedFrames = 0
  private calibrated = 0
  private boost = 1

  constructor(options: VadOptions = DEFAULT_VAD) {
    this.options = options
    this.frameMs = options.frameSize / options.sampleRate * 1000
  }

  /** Whether an utterance is open. */
  get active(): boolean {
    return this.speaking
  }

  /** Current speech threshold. */
  get threshold(): number {
    return Math.max(this.options.minRms, this.noise * this.options.noiseRatio) * this.boost
  }

  /**
   * Scale the speech threshold; values above 1 require louder speech.
   * @param multiplier - threshold multiplier, at least 1.
   */
  setBoost(multiplier: number): void {
    this.boost = Math.max(1, multiplier)
  }

  /** Drop the open utterance and the pre-roll; the noise floor is kept. */
  reset(): void {
    this.preRoll.length = 0
    this.utterance = []
    this.speaking = false
    this.speechRun = 0
    this.silenceRun = 0
    this.voicedFrames = 0
  }

  /**
   * Feed one frame.
   * @param frame - `frameSize` samples; the detector keeps the reference.
   * @returns the events this frame produced, in order.
   */
  push(frame: Float32Array): VadEvent[] {
    const level = rms(frame)
    return this.speaking ? this.pushSpeaking(frame, level) : this.pushIdle(frame, level)
  }

  private pushIdle(frame: Float32Array, level: number): VadEvent[] {
    const { options } = this
    this.preRoll.push(frame)
    const keep = Math.ceil((options.preRollMs + options.startMs) / this.frameMs)
    if (this.preRoll.length > keep) this.preRoll.shift()
    if (this.calibrated < CALIBRATION_FRAMES) {
      this.calibrated += 1
      this.noise += (level - this.noise) / this.calibrated
      return []
    }
    if (level < this.threshold) {
      this.speechRun = 0
      this.noise += (level - this.noise) * NOISE_SMOOTHING
      return []
    }
    this.speechRun += 1
    if (this.speechRun * this.frameMs < options.startMs) return []
    this.speaking = true
    this.utterance = this.preRoll.splice(0)
    this.voicedFrames = this.speechRun
    this.speechRun = 0
    this.silenceRun = 0
    return [{ type: 'start' }]
  }

  private pushSpeaking(frame: Float32Array, level: number): VadEvent[] {
    const { options } = this
    this.utterance.push(frame)
    if (level >= this.threshold) this.voicedFrames += 1
    this.silenceRun = level < this.threshold * HYSTERESIS ? this.silenceRun + 1 : 0
    const silent = this.silenceRun * this.frameMs >= options.endMs
    const full = this.utterance.length * this.frameMs >= options.maxSpeechMs
    if (!silent && !full) return []
    const voicedMs = this.voicedFrames * this.frameMs
    const dropped = Math.max(0, this.silenceRun - Math.ceil(TAIL_MS / this.frameMs))
    const frames = this.utterance.slice(0, this.utterance.length - dropped)
    this.reset()
    if (voicedMs < options.minSpeechMs) return [{ type: 'discard' }]
    return [{ type: 'end', samples: concat(frames, options.frameSize) }]
  }
}

function concat(frames: readonly Float32Array[], frameSize: number): Float32Array {
  const samples = new Float32Array(frames.length * frameSize)
  frames.forEach((frame, index) => samples.set(frame, index * frameSize))
  return samples
}

/** Cuts an arbitrary sample stream into fixed-size frames. */
export class Framer {
  private readonly frameSize: number
  private pending: Float32Array
  private filled = 0

  constructor(frameSize: number) {
    this.frameSize = frameSize
    this.pending = new Float32Array(frameSize)
  }

  /**
   * Append samples.
   * @param samples - any number of samples.
   * @returns the frames completed by this call; each is a fresh array.
   */
  push(samples: Float32Array): Float32Array[] {
    const frames: Float32Array[] = []
    let offset = 0
    while (offset < samples.length) {
      const take = Math.min(this.frameSize - this.filled, samples.length - offset)
      this.pending.set(samples.subarray(offset, offset + take), this.filled)
      this.filled += take
      offset += take
      if (this.filled === this.frameSize) {
        frames.push(this.pending)
        this.pending = new Float32Array(this.frameSize)
        this.filled = 0
      }
    }
    return frames
  }
}
