/**
 * Exports of a previewed document: one self-contained HTML file, a ZIP of the
 * file with its local dependencies, and printing through a transient frame.
 */
import { CHANNEL } from './bridge.ts'
import { createInteractiveDocument, createStaticDocument, printScript } from './document.ts'
import { archivePath, standaloneDocument, type HtmlAsset } from './pack.ts'
import { zip, type ZipEntry } from './zip.ts'

const PRINT_TIMEOUT_MS = 10 * 60 * 1000

/**
 * File name without directory and HTML suffix.
 * @param path - file path.
 * @returns the stem, or `document` for an empty one.
 */
export function stemOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const stem = name.replace(/\.html?$/iu, '')
  return stem === '' ? 'document' : stem
}

function bytesOf(asset: HtmlAsset): Uint8Array {
  if (asset.kind !== 'image') return new TextEncoder().encode(asset.text)
  const binary = atob(asset.text.slice(asset.text.indexOf(',') + 1))
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

/**
 * The self-contained form of a document.
 * @param html - document text.
 * @param assets - packed assets.
 * @returns UTF-8 bytes of the document with its packed dependencies inlined.
 */
export function standaloneFile(html: string, assets: readonly HtmlAsset[]): Uint8Array {
  return new TextEncoder().encode(standaloneDocument(html, assets))
}

/**
 * An archive of a document and its packed dependencies at their relative paths.
 * @param name - the document's file name.
 * @param html - document text.
 * @param assets - packed assets.
 * @returns the archive and the number of dependencies outside the document's directory, which it leaves out.
 */
export function archiveFile(name: string, html: string, assets: readonly HtmlAsset[]): { data: Uint8Array; skipped: number } {
  const entries: ZipEntry[] = [{ path: name, data: new TextEncoder().encode(html) }]
  let skipped = 0
  for (const asset of assets) {
    const path = archivePath(asset.reference)
    if (path === undefined) skipped++
    else entries.push({ path, data: bytesOf(asset) })
  }
  return { data: zip(entries), skipped }
}

/**
 * Hand a file to the browser's download.
 * @param name - suggested file name.
 * @param data - file bytes.
 * @param type - media type.
 */
export function download(name: string, data: Uint8Array, type: string): void {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => { URL.revokeObjectURL(url) }, 60_000)
}

/**
 * Print a document from a transient sandboxed frame. The frame allows modal
 * dialogs, which printing requires; it is removed when the dialog closes.
 * @param html - document text.
 * @param assets - packed assets.
 * @param scripts - whether page scripts run before printing.
 */
export function print(html: string, assets: readonly HtmlAsset[], scripts: boolean): void {
  const first = printScript(CHANNEL)
  const page = scripts ? createInteractiveDocument(html, assets, first) : createStaticDocument(html, assets, first)
  const url = URL.createObjectURL(new Blob([page], { type: 'text/html;charset=utf-8' }))
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts allow-modals')
  frame.setAttribute('aria-hidden', 'true')
  frame.dataset.dshHtmlPrint = ''
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  const close = (): void => {
    window.removeEventListener('message', onMessage)
    clearTimeout(timer)
    frame.remove()
    URL.revokeObjectURL(url)
  }
  const onMessage = (event: MessageEvent): void => {
    const message = event.data as { channel?: unknown; type?: unknown } | null
    if (event.source === frame.contentWindow && message?.channel === CHANNEL && message.type === 'printed') close()
  }
  const timer = setTimeout(close, PRINT_TIMEOUT_MS)
  window.addEventListener('message', onMessage)
  frame.src = url
  document.body.appendChild(frame)
}
