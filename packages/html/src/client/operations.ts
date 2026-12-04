/**
 * Edit operations computed from the node table: text block changes, attribute
 * writes and element removal, repetition and reordering.
 */
import { decodeHTML } from 'entities'
import type { EditAttribute, HtmlEditOperation, TextChange } from '../protocol.ts'
import type { SourceNode, TextBlock } from './source-map.ts'
import { textReplacement } from './text-edit.ts'

/** Text of a rendered text block, in the form `TextBlock` describes its source. */
export interface RenderedBlock {
  readonly shape: readonly string[]
  readonly runs: readonly string[]
}

/** Why a text block edit produces no operation. */
export type BlockRefusal = 'unchanged' | 'stale' | 'restructured'

/**
 * The text operation for an edited text block.
 * @param source - decoded file text.
 * @param block - source runs of the block.
 * @param before - rendered block when editing began.
 * @param after - rendered block when editing ended.
 * @returns the operation, or `stale` when the rendered text differs from the source and `restructured` when elements were added or removed.
 */
export function blockOperation(source: string, block: TextBlock, before: RenderedBlock, after: RenderedBlock): HtmlEditOperation | BlockRefusal {
  const same = (shape: readonly string[]): boolean => shape.length === block.shape.length && shape.every((mark, index) => mark === block.shape[index])
  if (!same(before.shape) || before.runs.length !== block.runs.length) return 'stale'
  if (!same(after.shape) || after.runs.length !== block.runs.length) return 'restructured'
  const changes: TextChange[] = []
  for (const [index, run] of block.runs.entries()) {
    const change = textReplacement(source, run, before.runs[index] as string, after.runs[index] as string)
    if (change === 'stale') return 'stale'
    if (change !== 'unchanged') changes.push(change)
  }
  return changes.length === 0 ? 'unchanged' : { kind: 'text', changes }
}

/**
 * The operation that sets or removes one attribute.
 * @param source - decoded file text.
 * @param node - element.
 * @param name - attribute name.
 * @param value - new value, or null to remove the attribute.
 * @returns the operation, or undefined when there is nothing to remove.
 */
export function attributeOperation(source: string, node: SourceNode, name: EditAttribute, value: string | null): HtmlEditOperation | undefined {
  const range = node.attributes[name]
  if (range === undefined) {
    if (value === null) return undefined
    let at = node.startTagEnd - 1
    if (source[at - 1] === '/') at--
    while (/\s/u.test(source[at - 1] ?? '')) at--
    return { kind: 'attribute', start: at, end: at, expected: '', name, value }
  }
  let start = range.start
  if (value === null) while (/\s/u.test(source[start - 1] ?? '')) start--
  return { kind: 'attribute', start, end: range.end, expected: source.slice(start, range.end), name, value }
}

/**
 * The decoded value of an editable attribute.
 * @param source - decoded file text.
 * @param node - element.
 * @param name - attribute name.
 * @returns the value, an empty string for a valueless attribute, or undefined when absent.
 */
export function attributeValue(source: string, node: SourceNode, name: EditAttribute): string | undefined {
  const range = node.attributes[name]
  if (range === undefined) return undefined
  const match = /=\s*(?:"([^"]*)"|'([^']*)'|(\S+))$/u.exec(source.slice(range.start, range.end))
  return match === null ? '' : decodeHTML(match[1] ?? match[2] ?? match[3] ?? '')
}

/** One `property: value` declaration of a style attribute. */
interface Declaration {
  readonly property: string
  readonly value: string
}

function styleDeclarations(style: string): Declaration[] {
  const list: Declaration[] = []
  let depth = 0
  let quote = ''
  let start = 0
  const push = (end: number): void => {
    const text = style.slice(start, end)
    const colon = text.indexOf(':')
    if (colon === -1) return
    const property = text.slice(0, colon).trim()
    const value = text.slice(colon + 1).trim()
    if (property !== '' && value !== '') list.push({ property, value })
  }
  for (let index = 0; index < style.length; index++) {
    const character = style[index] as string
    if (quote !== '') {
      if (character === '\\') index++
      else if (character === quote) quote = ''
    } else if (character === '"' || character === '\'') quote = character
    else if (character === '(') depth++
    else if (character === ')') depth--
    else if (character === ';' && depth <= 0) {
      push(index)
      start = index + 1
    }
  }
  push(style.length)
  return list
}

/**
 * Apply property changes to a style attribute value.
 * @param style - current attribute value.
 * @param changes - new value per property; null or empty removes the property.
 * @returns the new attribute value; empty when no declaration remains.
 */
export function mergeStyle(style: string, changes: Readonly<Record<string, string | null>>): string {
  const pending = new Map(Object.entries(changes).map(([property, value]) => [property.toLowerCase(), value]))
  const result: Declaration[] = []
  for (const declaration of styleDeclarations(style)) {
    const key = declaration.property.toLowerCase()
    if (!pending.has(key)) {
      result.push(declaration)
      continue
    }
    const value = pending.get(key)
    pending.delete(key)
    if (value !== null && value !== undefined && value.trim() !== '') result.push({ property: declaration.property, value: value.trim() })
  }
  for (const [property, value] of pending) {
    if (value !== null && value.trim() !== '') result.push({ property, value: value.trim() })
  }
  return result.map(declaration => `${declaration.property}: ${declaration.value}`).join('; ')
}

/**
 * The value a style attribute declares for a property.
 * @param style - attribute value.
 * @param property - property name.
 * @returns the last declared value, or undefined.
 */
export function styleValue(style: string, property: string): string | undefined {
  return styleDeclarations(style).filter(declaration => declaration.property.toLowerCase() === property).at(-1)?.value
}

/** Whitespace from the start of the line to `index` when nothing else precedes it on the line. */
function indentBefore(source: string, index: number): string | undefined {
  let cursor = index
  while (cursor > 0 && (source[cursor - 1] === ' ' || source[cursor - 1] === '\t')) cursor--
  return cursor === 0 || source[cursor - 1] === '\n' ? source.slice(cursor, index) : undefined
}

/**
 * The operation that removes an element. An element alone on its lines takes its indentation and line break with it.
 * @param source - decoded file text.
 * @param node - movable element.
 * @returns the operation.
 */
export function removeOperation(source: string, node: SourceNode): HtmlEditOperation {
  let { start, end } = node
  const indent = indentBefore(source, start)
  let tail = end
  while (source[tail] === ' ' || source[tail] === '\t') tail++
  if (source[tail] === '\r' && source[tail + 1] === '\n') tail += 2
  else if (source[tail] === '\n') tail++
  else tail = -1
  if (indent !== undefined && tail !== -1) {
    start -= indent.length
    end = tail
  }
  return { kind: 'remove', start, end, expected: source.slice(start, end) }
}

/**
 * The operation that repeats an element after itself, and where the copy starts afterwards.
 * @param source - decoded file text.
 * @param node - movable element.
 * @returns the operation and the copy's start offset in the new text.
 */
export function duplicateOperation(source: string, node: SourceNode): { operation: HtmlEditOperation; target: number } {
  const indent = indentBefore(source, node.start)
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const separator = indent === undefined ? '' : newline + indent
  return {
    operation: { kind: 'duplicate', start: node.start, end: node.end, expected: source.slice(node.start, node.end), separator },
    target: node.end + separator.length,
  }
}

/**
 * The operation that moves an element before its previous sibling or after its next one.
 * @param source - decoded file text.
 * @param nodes - node table.
 * @param index - movable element.
 * @param direction - `-1` toward the start, `1` toward the end.
 * @returns the operation and the element's start offset in the new text, or undefined when there is no movable neighbor.
 */
export function moveOperation(source: string, nodes: readonly SourceNode[], index: number, direction: -1 | 1): { operation: HtmlEditOperation; target: number } | undefined {
  const node = nodes[index]
  const other = node === undefined ? undefined : nodes[(direction === -1 ? node.previous : node.next) ?? -1]
  if (node === undefined || other === undefined || !node.movable || !other.movable) return undefined
  const [first, second] = direction === -1 ? [other, node] : [node, other]
  if (first.end > second.start) return undefined
  return {
    operation: { kind: 'swap', start: first.start, firstEnd: first.end, secondStart: second.start, end: second.end, expected: source.slice(first.start, second.end) },
    target: direction === -1 ? first.start : first.start + (second.end - second.start) + (second.start - first.end),
  }
}

/**
 * The text an applied edit produces.
 * @param source - text before the edit.
 * @param applied - replaced span and its new text.
 * @returns the text after the edit.
 */
export function splice(source: string, applied: { readonly start: number; readonly end: number; readonly replacement: string }): string {
  return source.slice(0, applied.start) + applied.replacement + source.slice(applied.end)
}
