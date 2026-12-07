/**
 * Turns a streamed Markdown reply into sentences for speech synthesis.
 * Fenced code blocks are skipped; inline Markdown markers and URLs are removed.
 */

/** Sentence terminators that always close a sentence. */
const HARD_BREAK = /[。！？!?；\n]|[.;](?=\s)/
/** Clause separators that close a sentence once it is long enough. */
const SOFT_BREAK = /[，、：]|[,:](?=\s)/
/** Length at which a clause separator closes a sentence. */
const SOFT_LIMIT = 28
/** Length at which a sentence closes without any separator. */
const HARD_LIMIT = 160
const FENCE = '```'

/**
 * Reduce one Markdown fragment to speakable text.
 * @param text - a fragment outside fenced code.
 * @returns plain text; empty when nothing speakable remains.
 */
export function speakable(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_~`|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function hasSpeech(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text)
}

export class SentenceChunker {
  private raw = ''
  private speech = ''
  private inCode = false

  /**
   * Append streamed reply text.
   * @param delta - the next piece of the reply.
   * @returns the sentences completed by this piece, in order.
   */
  push(delta: string): string[] {
    this.raw += delta
    this.drain(false)
    return this.take(false)
  }

  /**
   * Close the reply.
   * @returns the remaining sentences.
   */
  flush(): string[] {
    this.drain(true)
    return this.take(true)
  }

  /** Move text outside fenced code from `raw` to `speech`. A trailing partial fence stays in `raw` until `final`. */
  private drain(final: boolean): void {
    for (;;) {
      const at = this.raw.indexOf(FENCE)
      if (at === -1) break
      if (!this.inCode) this.speech += this.raw.slice(0, at) + '\n'
      this.raw = this.raw.slice(at + FENCE.length)
      this.inCode = !this.inCode
    }
    const partial = final ? 0 : trailingBackticks(this.raw)
    const ready = this.raw.slice(0, this.raw.length - partial)
    this.raw = this.raw.slice(this.raw.length - partial)
    if (!this.inCode) this.speech += ready
    if (final) this.raw = ''
  }

  private take(final: boolean): string[] {
    const sentences: string[] = []
    for (;;) {
      const end = boundary(this.speech)
      if (end === -1) break
      const sentence = speakable(this.speech.slice(0, end))
      if (!hasSpeech(sentence)) {
        this.speech = this.speech.slice(end)
        continue
      }
      sentences.push(sentence)
      this.speech = this.speech.slice(end)
    }
    if (final) {
      const rest = speakable(this.speech)
      this.speech = ''
      if (hasSpeech(rest)) sentences.push(rest)
    }
    return sentences
  }
}

function trailingBackticks(text: string): number {
  let count = 0
  while (count < 2 && text.endsWith('`'.repeat(count + 1))) count += 1
  return count
}

/**
 * End offset of the first complete sentence.
 * @param text - pending speech text.
 * @returns the offset after the closing separator, or -1 while the sentence is open.
 */
function boundary(text: string): number {
  const hard = HARD_BREAK.exec(text)
  const hardEnd = hard === null ? -1 : hard.index + hard[0].length
  if (hardEnd !== -1 && hardEnd <= SOFT_LIMIT) return hardEnd
  const tail = text.slice(SOFT_LIMIT)
  const soft = SOFT_BREAK.exec(tail)
  const softEnd = soft === null ? -1 : SOFT_LIMIT + soft.index + soft[0].length
  if (hardEnd !== -1 && (softEnd === -1 || hardEnd <= softEnd)) return hardEnd
  if (softEnd !== -1) return softEnd
  return text.length >= HARD_LIMIT ? HARD_LIMIT : -1
}
