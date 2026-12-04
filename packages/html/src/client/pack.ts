/**
 * Local dependencies of an HTML document, read under the document's own authority:
 * classic scripts and stylesheets declared in the markup, and images in `<img src>`.
 * Modules, CSS `url()` / `@import` and runtime fetches are not followed.
 */
import { decodeText, encodeBase64 } from './bytes.ts'

/** Bytes of one file read relative to the document. */
export interface RelativeFile {
  /** Native file bytes. */
  readonly data: Uint8Array
}

/**
 * Read one reference relative to the original document.
 * @param reference - HTML-decoded relative URL, including any query or fragment.
 * @param signal - cancellation of this packing operation.
 * @returns complete file bytes; permission and read failures reject.
 */
export type ReadRelative = (reference: string, signal: AbortSignal) => Promise<RelativeFile>

/** One packed dependency. Scripts and stylesheets carry text; images carry a data URL. */
export interface HtmlAsset {
  readonly kind: 'script' | 'stylesheet' | 'image'
  /** Original attribute value, not a host path. */
  readonly reference: string
  /** Script or stylesheet text, or the image's `data:` URL. */
  readonly text: string
}

/** A package limit was exceeded; the whole package fails. */
class PackLimitError extends Error {}

const MAX_ASSET_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_ASSETS = 64

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
}

/**
 * Whether a reference resolves against the document's directory.
 * @param reference - attribute value.
 * @returns false for schemes, root-relative, fragment-only and query-only references.
 */
export function isRelativeReference(reference: string): boolean {
  return reference.length > 0 && !/^(?:[a-z][a-z\d+.-]*:|[/\\#?])/iu.test(reference) && !reference.includes('\0')
}

function pathOf(reference: string): string {
  const suffix = reference.search(/[?#]/u)
  return suffix === -1 ? reference : reference.slice(0, suffix)
}

function imageType(reference: string): string | undefined {
  const path = pathOf(reference)
  const dot = path.lastIndexOf('.')
  return dot === -1 ? undefined : IMAGE_TYPES[path.slice(dot + 1).toLowerCase()]
}

/**
 * Collect the document's local dependencies without mounting it in the parent page.
 * A `<base href>` leaves resolution to the browser and packs nothing.
 * @param html - document text.
 * @param readRelative - document-scoped read, never exposed to the iframe.
 * @param signal - stops reads after cancellation.
 * @returns the packed assets; limits and read failures of scripts and stylesheets reject, unreadable images are skipped.
 */
export async function packAssets(html: string, readRelative: ReadRelative, signal: AbortSignal): Promise<HtmlAsset[]> {
  signal.throwIfAborted()
  const template = document.createElement('template')
  template.innerHTML = html
  if (template.content.querySelector('base[href]') !== null) return []
  let total = 0
  const assets: HtmlAsset[] = []
  const seen = new Set<string>()

  const read = async (reference: string): Promise<Uint8Array> => {
    if (assets.length >= MAX_ASSETS) throw new PackLimitError('HTML package exceeds its asset count limit')
    signal.throwIfAborted()
    const file = await readRelative(reference, signal)
    signal.throwIfAborted()
    if (file.data.byteLength > MAX_ASSET_BYTES) throw new PackLimitError('HTML asset exceeds its byte limit')
    total += file.data.byteLength
    if (total > MAX_TOTAL_BYTES) throw new PackLimitError('HTML package exceeds its total byte limit')
    return file.data
  }

  for (const element of template.content.querySelectorAll('script[src],link[href]')) {
    const script = element.localName === 'script'
    const type = element.getAttribute('type')?.trim().toLowerCase() ?? ''
    if (script && !['', 'text/javascript', 'application/javascript'].includes(type)) continue
    if (!script && !(element.getAttribute('rel') ?? '').toLowerCase().split(/\s+/u).includes('stylesheet')) continue
    // The selector guarantees the attribute.
    const reference = element.getAttribute(script ? 'src' : 'href') as string
    if (!isRelativeReference(reference) || !(script ? /\.js$/iu : /\.css$/iu).test(pathOf(reference))) continue
    const kind = script ? 'script' : 'stylesheet'
    const key = `${kind}:${reference}`
    if (seen.has(key)) continue
    seen.add(key)
    assets.push({ kind, reference, text: decodeText(await read(reference)) })
  }

  for (const element of template.content.querySelectorAll('img[src]')) {
    const reference = element.getAttribute('src') as string
    const type = imageType(reference)
    const key = `image:${reference}`
    if (!isRelativeReference(reference) || type === undefined || seen.has(key)) continue
    seen.add(key)
    let data: Uint8Array
    try {
      data = await read(reference)
    } catch (error) {
      if (signal.aborted || error instanceof PackLimitError) throw error
      continue
    }
    assets.push({ kind: 'image', reference, text: `data:${type};base64,${encodeBase64(data)}` })
  }
  return assets
}

/**
 * Put packed assets into the markup: `<img src>` points at its data URL and,
 * when requested, a packed `<link rel="stylesheet">` becomes a `<style>` element.
 * @param html - document text.
 * @param assets - packed assets.
 * @param stylesheets - whether to inline stylesheets.
 * @returns the document with packed assets inlined, or the same text when none apply.
 */
export function inlineAssets(html: string, assets: readonly HtmlAsset[], stylesheets: boolean): string {
  const images = new Map(assets.filter(asset => asset.kind === 'image').map(asset => [asset.reference, asset.text]))
  const styles = new Map(stylesheets ? assets.filter(asset => asset.kind === 'stylesheet').map(asset => [asset.reference, asset.text]) : [])
  if (images.size === 0 && styles.size === 0) return html
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  for (const element of parsed.querySelectorAll('img[src]')) {
    const url = images.get(element.getAttribute('src') as string)
    if (url !== undefined) element.setAttribute('src', url)
  }
  for (const element of parsed.querySelectorAll('link[rel~="stylesheet" i][href]')) {
    const text = styles.get(element.getAttribute('href') as string)
    if (text === undefined) continue
    const style = parsed.createElement('style')
    // The link's own source index stays on the replacement.
    for (const attribute of Array.from(element.attributes)) if (attribute.name.startsWith('data-')) style.setAttribute(attribute.name, attribute.value)
    style.textContent = text
    element.replaceWith(style)
  }
  return serializeDocument(parsed)
}

/**
 * Serialize a parsed document with its doctype.
 * @param parsed - document.
 * @returns HTML text.
 */
export function serializeDocument(parsed: Document): string {
  const doctype = parsed.doctype === null ? '' : `<!DOCTYPE ${parsed.doctype.name}>`
  return doctype + parsed.documentElement.outerHTML
}

/**
 * One self-contained document: packed images as data URLs, stylesheets as
 * `<style>` elements and classic scripts as inline scripts.
 * @param html - document text.
 * @param assets - packed assets.
 * @returns the document with every packed dependency inlined.
 */
export function standaloneDocument(html: string, assets: readonly HtmlAsset[]): string {
  const scripts = new Map(assets.filter(asset => asset.kind === 'script').map(asset => [asset.reference, asset.text]))
  const inlined = inlineAssets(html, assets, true)
  if (scripts.size === 0) return inlined
  const parsed = new DOMParser().parseFromString(inlined, 'text/html')
  for (const element of parsed.querySelectorAll('script[src]')) {
    const text = scripts.get(element.getAttribute('src') as string)
    if (text === undefined) continue
    element.removeAttribute('src')
    // An inline script ends at the first end tag in its text.
    element.textContent = text.replace(/<\/(script)/giu, '<\\/$1')
  }
  return serializeDocument(parsed)
}

/**
 * Path of a packed asset inside an archive of the document's directory.
 * @param reference - the asset's attribute value.
 * @returns the decoded `/`-separated path, or undefined when it leaves the directory.
 */
export function archivePath(reference: string): string | undefined {
  let path: string
  try {
    path = decodeURIComponent(pathOf(reference))
  } catch {
    return undefined
  }
  const segments: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') return undefined
    segments.push(segment)
  }
  return segments.length === 0 ? undefined : segments.join('/')
}
