/**
 * Source positions of rendered elements. The document is parsed with source
 * locations; every element receives a `data-dsh-node` index into a table of
 * its source ranges, and text-only elements carry the range of their text.
 */
import { parse, serialize, type DefaultTreeAdapterMap } from 'parse5'

/** Attribute naming an element's index in the node table. */
export const NODE_ATTRIBUTE = 'data-dsh-node'

/** Largest document annotated; larger documents render without source positions. */
export const MAX_ANNOTATED_LENGTH = 8 * 1024 * 1024

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

/** Elements whose content is raw text or is not rendered as editable text. */
const NOT_EDITABLE = new Set([
  'script', 'style', 'textarea', 'title', 'noscript', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext', 'template',
  'option', 'select', 'head', 'html', 'body',
])

/** Source range of an element's sole text child. */
export interface TextSource {
  /** First index of the text in the source. */
  readonly start: number
  /** Index after the text. */
  readonly end: number
  /** Text after character reference decoding, as the browser renders it. */
  readonly value: string
}

/** Source range of one element. Offsets are UTF-16 indexes into the decoded file text. */
export interface SourceNode {
  /** Lowercase tag name. */
  readonly tag: string
  /** Start of the start tag. */
  readonly start: number
  /** End of the end tag, or of the start tag when the end tag is implied. */
  readonly end: number
  /** End of the start tag. */
  readonly startTagEnd: number
  /** 1-based line of the start tag. */
  readonly startLine: number
  /** 1-based line of `end`. */
  readonly endLine: number
  /** Text range of a text-only element; absent for elements that cannot be edited in place. */
  readonly text?: TextSource
}

/** Document with source indexes and its node table. */
export interface AnnotatedDocument {
  /** Serialized document; equals the input when annotation is skipped. */
  readonly html: string
  /** Node table indexed by `data-dsh-node`. */
  readonly nodes: readonly SourceNode[]
}

function isElement(node: Node): node is Element {
  return 'tagName' in node
}

function isText(node: Node): node is DefaultTreeAdapterMap['textNode'] {
  return node.nodeName === '#text'
}

function textSource(element: Element, source: string): TextSource | undefined {
  const location = element.sourceCodeLocation
  if (NOT_EDITABLE.has(element.tagName) || location?.endTag === undefined || element.childNodes.length !== 1) return undefined
  const child = element.childNodes[0]
  if (child === undefined || !isText(child) || child.sourceCodeLocation === undefined || child.sourceCodeLocation === null) return undefined
  const { startOffset, endOffset } = child.sourceCodeLocation
  const raw = source.slice(startOffset, endOffset)
  if (raw.includes('<') || child.value.trim() === '') return undefined
  return { start: startOffset, end: endOffset, value: child.value }
}

/**
 * Annotate every element with its node index.
 * @param source - decoded document text.
 * @returns the serialized annotated document and its node table; documents above the size limit are returned unchanged with no nodes.
 */
export function annotate(source: string): AnnotatedDocument {
  if (source.length > MAX_ANNOTATED_LENGTH) return { html: source, nodes: [] }
  const document = parse(source, { sourceCodeLocationInfo: true })
  const nodes: SourceNode[] = []
  const visit = (parent: { childNodes: Node[] }): void => {
    for (const child of parent.childNodes) {
      if (!isElement(child)) continue
      const location = child.sourceCodeLocation
      if (location?.startTag !== undefined) {
        const text = textSource(child, source)
        nodes.push({
          tag: child.tagName,
          start: location.startOffset,
          end: location.endOffset,
          startTagEnd: location.startTag.endOffset,
          startLine: location.startLine,
          endLine: location.endLine,
          ...(text === undefined ? {} : { text }),
        })
        child.attrs.push({ name: NODE_ATTRIBUTE, value: String(nodes.length - 1) })
      }
      visit(child)
      if (child.tagName === 'template') visit((child as DefaultTreeAdapterMap['template']).content)
    }
  }
  visit(document)
  return { html: serialize(document), nodes }
}

/**
 * Source text of a node for a quote, shortened in the middle when long.
 * @param source - decoded document text.
 * @param node - node range.
 * @param limit - largest returned length.
 * @returns the element's source, or its head and tail around an omission line.
 */
export function nodeSource(source: string, node: SourceNode, limit = 2000): string {
  const text = source.slice(node.start, node.end)
  if (text.length <= limit) return text
  const head = Math.floor(limit * 0.75)
  return `${text.slice(0, head)}\n…\n${text.slice(text.length - (limit - head))}`
}
