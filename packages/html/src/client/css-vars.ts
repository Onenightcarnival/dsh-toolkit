/**
 * Adjustable values of a document: custom properties declared in top-level
 * `:root` or `html` rules of its `<style>` elements, with the source range of
 * each value.
 */
import type { SourceNode } from './source-map.ts'

/** How a value is adjusted. */
export type TweakKind = 'color' | 'length' | 'number' | 'text'

/** One custom property declaration. Offsets index the decoded file text. */
export interface TweakVariable {
  /** Property name with its leading `--`. */
  readonly name: string
  /** Declared value without surrounding whitespace. */
  readonly value: string
  /** First index of the value. */
  readonly start: number
  /** Index after the value. */
  readonly end: number
  readonly kind: TweakKind
  /** Numeric part of a `length` or `number` value. */
  readonly amount?: number
  /** Unit of a `length` value. */
  readonly unit?: string
}

const LENGTH = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em|%|vh|vw|vmin|vmax|pt|ch|s|ms|deg)$/u
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/u

/**
 * `#rrggbb` of a color value.
 * @param value - `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` or `rgba()` text.
 * @returns lowercase `#rrggbb`, or undefined for other notations and fully transparent colors.
 */
export function hexColor(value: string): string | undefined {
  const text = value.trim().toLowerCase()
  const short = /^#([\da-f])([\da-f])([\da-f])$/u.exec(text)
  if (short !== null) return `#${short.slice(1).map(digit => digit + digit).join('')}`
  const long = /^#([\da-f]{6})(?:[\da-f]{2})?$/u.exec(text)
  if (long !== null) return `#${long[1] as string}`
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+)%?\s*)?\)$/u.exec(text)
  if (rgb === null || (rgb[4] !== undefined && Number(rgb[4]) === 0)) return undefined
  const channels = rgb.slice(1, 4).map(Number)
  if (channels.some(channel => channel > 255)) return undefined
  return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`
}

function classify(value: string): Pick<TweakVariable, 'kind' | 'amount' | 'unit'> {
  if (hexColor(value) !== undefined) return { kind: 'color' }
  const length = LENGTH.exec(value)
  if (length !== null) return { kind: 'length', amount: Number(length[1]), unit: length[2] }
  if (NUMBER.test(value)) return { kind: 'number', amount: Number(value) }
  return { kind: 'text' }
}

/** Index after the comment, string or bracket group that starts at `index`, or `index` when none does. */
function skip(css: string, index: number): number {
  const character = css[index]
  if (character === '/' && css[index + 1] === '*') {
    const close = css.indexOf('*/', index + 2)
    return close === -1 ? css.length : close + 2
  }
  if (character === '"' || character === '\'') {
    let cursor = index + 1
    while (cursor < css.length && css[cursor] !== character) cursor += css[cursor] === '\\' ? 2 : 1
    return Math.min(cursor + 1, css.length)
  }
  return index
}

/** Index of the `}` that closes the block opened before `index`. */
function blockEnd(css: string, index: number): number {
  let depth = 1
  let cursor = index
  while (cursor < css.length) {
    const next = skip(css, cursor)
    if (next !== cursor) {
      cursor = next
      continue
    }
    if (css[cursor] === '{') depth++
    else if (css[cursor] === '}' && --depth === 0) return cursor
    cursor++
  }
  return css.length
}

/** Custom property declarations directly inside one rule body. */
function declarations(css: string, from: number, to: number, offset: number, found: Map<string, TweakVariable>): void {
  let cursor = from
  while (cursor < to) {
    let end = cursor
    let depth = 0
    while (end < to) {
      const next = skip(css, end)
      if (next !== end) {
        end = next
        continue
      }
      if (css[end] === '(' || css[end] === '{') depth++
      else if (css[end] === ')' || css[end] === '}') depth--
      else if (css[end] === ';' && depth <= 0) break
      end++
    }
    const declaration = css.slice(cursor, end)
    const match = /^(\s*(?:\/\*[^]*?\*\/\s*)*)(--[\w-]+)(\s*:\s*)([^]*?)\s*$/u.exec(declaration)
    if (match !== null) {
      const [, lead, name, colon, value] = match as unknown as [string, string, string, string, string]
      if (value !== '' && !/[{}<\n\r]|\/\*/u.test(value)) {
        const start = offset + cursor + lead.length + name.length + colon.length
        found.delete(name)
        found.set(name, { name, value, start, end: start + value.length, ...classify(value) })
      }
    }
    cursor = end + 1
  }
}

/** Whether a rule prelude selects the document root. */
function selectsRoot(prelude: string): boolean {
  return prelude.replace(/\/\*[^]*?\*\//gu, '').split(',').some(selector => /^(?::root|html)$/iu.test(selector.trim()))
}

/**
 * The adjustable values of a document.
 * @param source - decoded document text.
 * @param nodes - node table of the same text.
 * @returns the last declaration of each custom property, in declaration order.
 */
export function tweakVariables(source: string, nodes: readonly SourceNode[]): TweakVariable[] {
  const found = new Map<string, TweakVariable>()
  for (const node of nodes) {
    if (node.tag !== 'style' || !node.closed) continue
    const css = source.slice(node.startTagEnd, node.innerEnd)
    let cursor = 0
    let prelude = 0
    while (cursor < css.length) {
      const next = skip(css, cursor)
      if (next !== cursor) {
        cursor = next
        continue
      }
      if (css[cursor] === ';') prelude = cursor + 1
      if (css[cursor] === '{') {
        const close = blockEnd(css, cursor + 1)
        if (selectsRoot(css.slice(prelude, cursor))) declarations(css, cursor + 1, close, node.startTagEnd, found)
        cursor = close
        prelude = close + 1
      }
      cursor++
    }
  }
  return [...found.values()]
}

/**
 * Whether text is a value the tweak panel writes.
 * @param value - new value text.
 * @returns false for empty text and text that would end the declaration or open markup.
 */
export function isTweakValue(value: string): boolean {
  return value.trim() !== '' && !/[;{}<>\n\r]|\/\*/u.test(value)
}
