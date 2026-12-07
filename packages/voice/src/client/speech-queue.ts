/**
 * Ordered speech output: each sentence is synthesized by the host route and
 * played in enqueue order. Synthesis of the next sentences starts while the
 * current one plays.
 */
import { SAMPLE_RATE_HEADER, VOICE_SPEAK_API } from '../protocol.ts'
import { PcmPlayer } from './player.ts'

/** Sentences synthesized ahead of playback. */
const LOOKAHEAD = 2
const FALLBACK_SAMPLE_RATE = 24000

interface Item {
  readonly text: string
  readonly controller: AbortController
  response?: Promise<Response>
}

export interface SpeechQueueOptions {
  /** Called when the queue drains and playback ends. */
  readonly onIdle: () => void
  /** Called when one sentence fails; the queue continues with the next. */
  readonly onError: (message: string) => void
  /** Fetch implementation. */
  readonly fetch?: typeof fetch
}

export class SpeechQueue {
  private readonly player: PcmPlayer
  private readonly options: SpeechQueueOptions
  private items: Item[] = []
  private pumping = false
  private generation = 0

  constructor(options: SpeechQueueOptions) {
    this.options = options
    this.player = new PcmPlayer(() => { this.settle() })
  }

  /** Whether a sentence is queued, being synthesized or playing. */
  get busy(): boolean {
    return this.items.length > 0 || this.player.playing
  }

  /**
   * Queue one sentence.
   * @param text - plain text to speak.
   */
  enqueue(text: string): void {
    this.items.push({ text, controller: new AbortController() })
    this.prefetch()
    void this.pump()
  }

  /** Drop every queued sentence and silence playback. `onIdle` is not called. */
  stop(): void {
    this.generation += 1
    for (const item of this.items) item.controller.abort()
    this.items = []
    this.player.stop()
  }

  /** Stop and release the audio device. */
  dispose(): void {
    this.stop()
    this.player.dispose()
  }

  private prefetch(): void {
    for (const item of this.items.slice(0, LOOKAHEAD)) {
      item.response ??= (this.options.fetch ?? fetch)(VOICE_SPEAK_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: item.text }),
        signal: item.controller.signal,
      })
      item.response.catch(() => undefined)
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    const generation = this.generation
    try {
      while (generation === this.generation) {
        const item = this.items[0]
        if (item === undefined) break
        try {
          await this.play(item, generation)
        } catch (error) {
          if (generation !== this.generation) break
          this.options.onError(error instanceof Error ? error.message : String(error))
        }
        if (generation !== this.generation) break
        this.items.shift()
        this.prefetch()
      }
    } finally {
      this.pumping = false
    }
    if (generation !== this.generation) {
      if (this.items.length > 0) void this.pump()
      return
    }
    this.settle()
  }

  private async play(item: Item, generation: number): Promise<void> {
    const response = await item.response
    if (response === undefined) return
    if (!response.ok || response.body === null) throw new Error(await failureText(response))
    const declared = Number(response.headers.get(SAMPLE_RATE_HEADER))
    const sampleRate = Number.isInteger(declared) && declared > 0 ? declared : FALLBACK_SAMPLE_RATE
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (generation !== this.generation) {
        void reader.cancel().catch(() => undefined)
        return
      }
      if (done) break
      this.player.enqueue(value, sampleRate)
    }
    this.player.endStream()
  }

  private settle(): void {
    if (!this.busy && !this.pumping) this.options.onIdle()
  }
}

async function failureText(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown }
    if (typeof body.error === 'string') return body.error
  } catch { /* not JSON */ }
  return `HTTP ${String(response.status)}`
}
