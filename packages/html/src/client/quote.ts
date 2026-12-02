/** The chat input quote of a picked element: Markdown for the model and a summary for the composer. */
import type { SourceNode } from './source-map.ts'
import { nodeSource } from './source-map.ts'

/** Element report from the preview. */
export interface PickedElement {
  /** CSS selector computed in the rendered document. */
  readonly selector: string
  /** Short label such as `button.primary`. */
  readonly label: string
  /** Rendered text, shortened. */
  readonly text: string
  /** Rendered outer HTML, shortened; present when the element has no source position of its own. */
  readonly rendered?: string
}

/** Composer display of a quote. */
export interface QuoteSummaryLike {
  readonly label: string
  readonly title: string
  readonly detail?: string
  readonly body: string
}

/** Everything one quote states. */
export interface ElementQuote {
  /** File path as the Session addresses it. */
  readonly path: string
  readonly element: PickedElement
  /** The element's own source node, or its nearest ancestor with one when `element.rendered` is present. */
  readonly node?: SourceNode
  /** Decoded file text the node indexes. */
  readonly source: string
}

/** Heading pattern numbering quotes in the draft. */
export const QUOTE_HEADING = /(?:^|\n)(?:> )?## HTML Element (\d+)/gu

/**
 * Fence that encloses a text, longer than any backtick run inside it.
 * @param text - fenced content.
 * @returns the fence.
 */
function fenceFor(text: string): string {
  return '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/gu), match => match[0].length + 1)))
}

function lines(node: SourceNode): string {
  return node.startLine === node.endLine ? String(node.startLine) : `${node.startLine}-${node.endLine}`
}

function block(text: string): string {
  const fence = fenceFor(text)
  return `${fence}html\n${text}\n${fence}`
}

/**
 * Markdown of one picked element.
 * @param quote - element, file and source.
 * @param index - one-based number among the draft's element quotes.
 * @returns the quote text.
 */
export function formatQuote(quote: ElementQuote, index: number): string {
  const { element, node } = quote
  const parts = [`## HTML Element ${index}`, `File: ${quote.path}`]
  if (element.rendered === undefined) {
    if (node !== undefined) parts.push(`Lines: ${lines(node)}`)
    parts.push(`Selector: ${element.selector}`)
    if (node !== undefined) parts.push('Source:', block(nodeSource(quote.source, node)))
    return parts.join('\n')
  }
  parts.push(`Selector: ${element.selector}`, 'Created at runtime by a script; rendered HTML:', block(element.rendered))
  if (node !== undefined) {
    parts.push(`Nearest source element, Lines: ${lines(node)}`, block(quote.source.slice(node.start, node.startTagEnd)))
  }
  return parts.join('\n')
}

/**
 * Composer summary of one picked element.
 * @param quote - element and file.
 * @returns label, path, line range and rendered text.
 */
export function quoteSummary(quote: ElementQuote): QuoteSummaryLike {
  const name = quote.path.slice(quote.path.lastIndexOf('/') + 1)
  const range = quote.node === undefined ? undefined : `L${lines(quote.node)}`
  return {
    label: `${name}${range === undefined ? '' : `:${range.slice(1)}`} ${quote.element.label}`,
    title: quote.path,
    detail: range === undefined ? quote.element.selector : `${range} · ${quote.element.selector}`,
    body: quote.element.text,
  }
}

/**
 * Next quote number for a draft.
 * @param draft - current composer text.
 * @returns one more than the highest element quote number in it.
 */
export function nextQuoteIndex(draft: string): number {
  return Math.max(0, ...Array.from(draft.matchAll(QUOTE_HEADING), match => Number(match[1]))) + 1
}
