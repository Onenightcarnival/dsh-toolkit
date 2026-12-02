/**
 * Source replacement for an in-place text edit. The changed span is the
 * smallest run of source characters and character references covering the
 * difference, so untouched references and whitespace keep their spelling.
 */
import { decodeHTML } from 'entities'
import type { TextSource } from './source-map.ts'

/** One source unit: a single character or a whole character reference. */
interface Segment {
  readonly source: string
  readonly decoded: string
}

/** Replacement of `[start, end)` in the file text. */
export interface TextReplacement {
  readonly start: number
  readonly end: number
  readonly expected: string
  readonly replacement: string
}

/** Why an edit produces no replacement. */
export type TextEditRefusal = 'unchanged' | 'stale'

const REFERENCE = /&(?:#\d+;?|#[xX][\da-fA-F]+;?|[A-Za-z][A-Za-z\d]*;?)/y

/**
 * Escape text as character data.
 * @param text - plain text.
 * @returns text with `&`, `<` and `>` as references.
 */
export function escapeText(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

/**
 * Split source text into characters and character references.
 * @param raw - source text without markup.
 * @returns the segments, or undefined when their decoding disagrees with `expected`.
 */
function segment(raw: string, expected: string): Segment[] | undefined {
  const segments: Segment[] = []
  for (let index = 0; index < raw.length;) {
    REFERENCE.lastIndex = index
    const match = raw[index] === '&' ? REFERENCE.exec(raw) : null
    const reference = match?.[0]
    const decoded = reference === undefined ? undefined : decodeHTML(reference)
    if (reference !== undefined && decoded !== undefined && decoded !== reference) {
      segments.push({ source: reference, decoded })
      index += reference.length
      continue
    }
    const code = raw.codePointAt(index) as number
    const character = String.fromCodePoint(code)
    segments.push({ source: character, decoded: character })
    index += character.length
  }
  return segments.map(part => part.decoded).join('') === expected ? segments : undefined
}

/**
 * Compute the source replacement for a text change.
 * @param source - decoded file text.
 * @param text - the element's text range.
 * @param before - rendered text when editing began.
 * @param after - rendered text when editing ended.
 * @returns the replacement, or the reason there is none.
 */
export function textReplacement(source: string, text: TextSource, before: string, after: string): TextReplacement | TextEditRefusal {
  if (before === after) return 'unchanged'
  if (before !== text.value || source.length < text.end) return 'stale'
  const raw = source.slice(text.start, text.end)
  const segments = segment(raw, text.value)
  if (segments === undefined) {
    return { start: text.start, end: text.end, expected: raw, replacement: escapeText(after) }
  }
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++

  // Widen the decoded range [prefix, before.length - suffix) to segment boundaries.
  let decodedStart = 0
  let sourceStart = 0
  let first = 0
  while (first < segments.length && decodedStart + (segments[first] as Segment).decoded.length <= prefix) {
    decodedStart += (segments[first] as Segment).decoded.length
    sourceStart += (segments[first] as Segment).source.length
    first++
  }
  let decodedEnd = decodedStart
  let sourceEnd = sourceStart
  let last = first
  const changedEnd = before.length - suffix
  while (last < segments.length && decodedEnd < changedEnd) {
    decodedEnd += (segments[last] as Segment).decoded.length
    sourceEnd += (segments[last] as Segment).source.length
    last++
  }
  const inserted = after.slice(decodedStart, after.length - (before.length - decodedEnd))
  return {
    start: text.start + sourceStart,
    end: text.start + sourceEnd,
    expected: raw.slice(sourceStart, sourceEnd),
    replacement: escapeText(inserted),
  }
}
