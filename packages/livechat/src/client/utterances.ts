/** Utterances of a service that transcribes both sides at once and reports no turns: a pause ends one. */
import type { SessionEvents } from './controller.ts'

export type Side = 'user' | 'model'

/** Pause of one side after which its next words are another utterance. */
export const UTTERANCE_GAP_MS = 1500
/** Text without a word, such as the full stop of an utterance that has already ended. */
const WORDLESS = /^[\s\p{P}]*$/u

export class Utterances {
  private readonly ends = new Map<Side, { at: number | undefined; cancel: () => void }>()

  constructor(private readonly events: SessionEvents, private readonly later: (ms: number, run: () => void) => () => void) {}

  /**
   * Add a transcript fragment to its side's utterance, or begin another one after a pause.
   * @param side - who said it.
   * @param text - the fragment.
   * @param start - its begin on the service's timeline in milliseconds, when the service reports one.
   * @param end - its end on that timeline.
   */
  add(side: Side, text: string, start?: number, end = start): void {
    if (text === '') return
    const last = this.ends.get(side)
    last?.cancel()
    if (last?.at !== undefined && start !== undefined && start - last.at >= UTTERANCE_GAP_MS) this.end(side)
    const begins = !this.ends.has(side)
    if (begins && WORDLESS.test(text)) return
    this.ends.set(side, { at: end, cancel: this.later(UTTERANCE_GAP_MS, () => { this.end(side) }) })
    const said = begins ? text.trimStart() : text
    if (side === 'model' && begins) this.events.onSpeaking(true)
    if (said) this.events.onTranscript(side, said)
  }

  /** The call ended: wait for nothing. */
  stop(): void {
    for (const { cancel } of this.ends.values()) cancel()
  }

  private end(side: Side): void {
    this.ends.delete(side)
    this.events.onUtteranceEnd(side)
    if (side === 'model') this.events.onSpeaking(false)
  }
}
