/**
 * In-place text edit of an HTML file: validate the request, compare the
 * expected source text, and replace the file atomically.
 */

import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isHtmlPath, MAX_EDIT_FILE_BYTES, MAX_EDIT_TEXT, type HtmlEditFailure, type HtmlEditRequest } from './protocol.ts'

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

/** A refused edit with its response code. */
export class HtmlEditError extends Error {
  /**
   * @param code - response failure code.
   * @param message - readable reason.
   */
  constructor(readonly code: HtmlEditFailure, message: string) {
    super(message)
    this.name = 'HtmlEditError'
  }
}

/**
 * Read an edit request from a parsed JSON body.
 * @param body - parsed request body.
 * @returns the request; malformed fields throw `invalid`.
 */
export function parseEditRequest(body: Record<string, unknown> | null): HtmlEditRequest {
  const invalid = (reason: string): never => { throw new HtmlEditError('invalid', reason) }
  if (body === null) return invalid('body must be a JSON object')
  const { path, start, end, expected, replacement } = body
  if (typeof path !== 'string' || !isAbsolute(path)) return invalid('path must be absolute')
  if (!isHtmlPath(path)) return invalid('path must name an .html or .htm file')
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return invalid('start and end must be integers')
  if ((start as number) < 0 || (end as number) < (start as number)) return invalid('start and end must form a range')
  if (typeof expected !== 'string' || typeof replacement !== 'string') return invalid('expected and replacement must be strings')
  if (expected.length !== (end as number) - (start as number)) return invalid('expected must cover start to end')
  if (expected.length > MAX_EDIT_TEXT || replacement.length > MAX_EDIT_TEXT) return invalid('text exceeds the edit limit')
  // Character data only: neither side may open or close markup.
  if (expected.includes('<') || replacement.includes('<')) return invalid('text must not contain "<"')
  return { path, start: start as number, end: end as number, expected, replacement }
}

/**
 * Splice the replacement into the decoded source.
 * @param source - decoded file text without its byte order mark.
 * @param request - validated edit.
 * @returns the new text; a different source text in the range throws `conflict`.
 */
export function spliceEdit(source: string, request: Pick<HtmlEditRequest, 'start' | 'end' | 'expected' | 'replacement'>): string {
  if (request.end > source.length || source.slice(request.start, request.end) !== request.expected) {
    throw new HtmlEditError('conflict', 'the file changed since it was displayed')
  }
  return source.slice(0, request.start) + request.replacement + source.slice(request.end)
}

/**
 * Apply one edit to its file. The byte order mark, line endings and every byte
 * outside the range are preserved; the new file replaces the old by rename.
 * @param request - validated edit.
 */
export async function applyEdit(request: HtmlEditRequest): Promise<void> {
  let data: Buffer
  let mode: number
  try {
    const info = await stat(request.path)
    if (!info.isFile()) throw new Error('not a file')
    if (info.size > MAX_EDIT_FILE_BYTES) throw new HtmlEditError('invalid', 'file exceeds the edit limit')
    mode = info.mode
    data = await readFile(request.path)
  } catch (error) {
    if (error instanceof HtmlEditError) throw error
    throw new HtmlEditError('unreadable', error instanceof Error ? error.message : String(error))
  }
  const bom = data.subarray(0, 3).equals(BOM)
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bom ? data.subarray(3) : data)
  } catch {
    throw new HtmlEditError('unreadable', 'file is not UTF-8 text')
  }
  const next = spliceEdit(source, request)
  const bytes = Buffer.concat([bom ? BOM : Buffer.alloc(0), Buffer.from(next, 'utf8')])
  const temp = join(dirname(request.path), `.${basename(request.path)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(temp, bytes, { mode: mode & 0o777, flag: 'wx' })
    await rename(temp, request.path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw new HtmlEditError('unwritable', error instanceof Error ? error.message : String(error))
  }
}
