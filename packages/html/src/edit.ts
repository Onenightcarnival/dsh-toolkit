/**
 * In-place edits of an HTML file: validate the request, compare the expected
 * source text, compose the new text from the file's own text, and replace the
 * file atomically. Applied edits are journaled in memory for undo and redo.
 */

import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  EDIT_ATTRIBUTES, isHtmlPath, MAX_EDIT_FILE_BYTES, MAX_EDIT_SPAN, MAX_EDIT_TEXT,
  type EditAttribute, type HtmlEditApplied, type HtmlEditFailure, type HtmlEditOperation, type HtmlEditRequest, type TextChange,
} from './protocol.ts'

const BOM = Buffer.from([0xef, 0xbb, 0xbf])
const MAX_TEXT_CHANGES = 64
const MAX_SEPARATOR = 256
const JOURNAL_ENTRIES = 200
const JOURNAL_CHARACTERS = 16 * 1024 * 1024
const JOURNAL_ID = /^[a-f\d]{16}$/u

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

/** Replacement of `[start, end)` in the file text. */
export interface PlannedEdit {
  readonly start: number
  readonly end: number
  readonly replacement: string
}

function invalid(reason: string): never {
  throw new HtmlEditError('invalid', reason)
}

function index(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalid(`${name} must be a non-negative integer`)
  return value as number
}

function text(value: unknown, name: string, limit: number): string {
  if (typeof value !== 'string') return invalid(`${name} must be a string`)
  if (value.length > limit) invalid(`${name} exceeds the edit limit`)
  return value
}

/** A span and its current source text. */
function span(body: Record<string, unknown>, limit: number): { start: number; end: number; expected: string } {
  const start = index(body.start, 'start')
  const end = index(body.end, 'end')
  const expected = text(body.expected, 'expected', limit)
  if (end < start || expected.length !== end - start) invalid('expected must cover start to end')
  return { start, end, expected }
}

function attributeSource(name: EditAttribute): RegExp {
  return new RegExp(`^\\s*${name}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'=<>\`]+))?$`, 'iu')
}

function parseOperation(body: Record<string, unknown>): HtmlEditOperation {
  switch (body.kind) {
    case 'text': {
      const list = body.changes
      if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TEXT_CHANGES) return invalid('changes must list 1 to 64 replacements')
      let previous = 0
      const changes = list.map((item: unknown): TextChange => {
        if (typeof item !== 'object' || item === null) return invalid('a change must be an object')
        const change = item as Record<string, unknown>
        const range = span(change, MAX_EDIT_TEXT)
        const replacement = text(change.replacement, 'replacement', MAX_EDIT_TEXT)
        // Character data only: neither side may open or close markup.
        if (range.expected.includes('<') || replacement.includes('<')) invalid('text must not contain "<"')
        if (range.start < previous) invalid('changes must ascend without overlap')
        previous = range.end
        return { ...range, replacement }
      })
      return { kind: 'text', changes }
    }
    case 'attribute': {
      const name = body.name as EditAttribute
      if (typeof name !== 'string' || !EDIT_ATTRIBUTES.includes(name)) return invalid('attribute is not editable')
      const range = span(body, MAX_EDIT_TEXT)
      const value = body.value === null ? null : text(body.value, 'value', MAX_EDIT_TEXT)
      if (range.expected !== '' && !attributeSource(name).test(range.expected)) invalid('expected must be the attribute source')
      if (range.expected === '' && value === null) invalid('there is no attribute to remove')
      if (value?.includes('\0') === true) invalid('value must not contain NUL')
      if (name === 'src' && value !== null && /^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(value)) invalid('src must be a relative path')
      return { kind: 'attribute', ...range, name, value }
    }
    case 'remove': {
      const range = span(body, MAX_EDIT_SPAN)
      if (range.end === range.start) invalid('the span is empty')
      return { kind: 'remove', ...range }
    }
    case 'duplicate': {
      const range = span(body, MAX_EDIT_SPAN)
      const separator = text(body.separator, 'separator', MAX_SEPARATOR)
      if (range.end === range.start) invalid('the span is empty')
      if (!/^[ \t\r\n]*$/u.test(separator)) invalid('separator must be whitespace')
      return { kind: 'duplicate', ...range, separator }
    }
    case 'swap': {
      const range = span(body, MAX_EDIT_SPAN)
      const firstEnd = index(body.firstEnd, 'firstEnd')
      const secondStart = index(body.secondStart, 'secondStart')
      if (!(range.start < firstEnd && firstEnd <= secondStart && secondStart < range.end)) invalid('the two spans must follow each other')
      return { kind: 'swap', ...range, firstEnd, secondStart }
    }
    case 'undo':
    case 'redo': {
      if (typeof body.id !== 'string' || !JOURNAL_ID.test(body.id)) return invalid('id is not a journal id')
      return { kind: body.kind, id: body.id }
    }
    default:
      return invalid('unknown edit kind')
  }
}

/**
 * Read an edit request from a parsed JSON body.
 * @param body - parsed request body.
 * @returns the request; malformed fields throw `invalid`.
 */
export function parseEditRequest(body: Record<string, unknown> | null): HtmlEditRequest {
  if (body === null) return invalid('body must be a JSON object')
  const { path } = body
  if (typeof path !== 'string' || !isAbsolute(path)) return invalid('path must be absolute')
  if (!isHtmlPath(path)) return invalid('path must name an .html or .htm file')
  return { path, ...parseOperation(body) }
}

function expect(source: string, start: number, end: number, expected: string): void {
  if (end > source.length || source.slice(start, end) !== expected) {
    throw new HtmlEditError('conflict', 'the file changed since it was displayed')
  }
}

function escapeAttribute(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

/**
 * The replacement an operation makes in the decoded source.
 * @param source - decoded file text without its byte order mark.
 * @param operation - validated operation other than `undo` and `redo`.
 * @returns the replaced span and its new text; a different source text in the span throws `conflict`.
 */
export function planEdit(source: string, operation: Exclude<HtmlEditOperation, { kind: 'undo' | 'redo' }>): PlannedEdit {
  switch (operation.kind) {
    case 'text': {
      const first = operation.changes[0] as TextChange
      const last = operation.changes.at(-1) as TextChange
      let replacement = ''
      let cursor = first.start
      for (const change of operation.changes) {
        expect(source, change.start, change.end, change.expected)
        replacement += source.slice(cursor, change.start) + change.replacement
        cursor = change.end
      }
      return { start: first.start, end: last.end, replacement }
    }
    case 'attribute': {
      expect(source, operation.start, operation.end, operation.expected)
      if (operation.value === null) return { start: operation.start, end: operation.end, replacement: '' }
      const lead = operation.expected === '' ? ' ' : (/^\s*/u.exec(operation.expected) as RegExpExecArray)[0]
      return { start: operation.start, end: operation.end, replacement: `${lead}${operation.name}="${escapeAttribute(operation.value)}"` }
    }
    case 'remove':
      expect(source, operation.start, operation.end, operation.expected)
      return { start: operation.start, end: operation.end, replacement: '' }
    case 'duplicate':
      expect(source, operation.start, operation.end, operation.expected)
      return { start: operation.start, end: operation.end, replacement: operation.expected + operation.separator + operation.expected }
    case 'swap': {
      expect(source, operation.start, operation.end, operation.expected)
      const first = source.slice(operation.start, operation.firstEnd)
      const between = source.slice(operation.firstEnd, operation.secondStart)
      const second = source.slice(operation.secondStart, operation.end)
      return { start: operation.start, end: operation.end, replacement: second + between + first }
    }
  }
}

interface JournalEntry {
  readonly path: string
  readonly start: number
  readonly before: string
  readonly after: string
  undone: boolean
}

/** Applied edits of this process, oldest first, bounded by count and text size. */
export class EditJournal {
  private readonly entries = new Map<string, JournalEntry>()
  private characters = 0

  /**
   * Record an applied edit.
   * @param path - edited file.
   * @param start - first replaced index.
   * @param before - text the edit replaced.
   * @param after - text the edit wrote.
   * @returns the entry id.
   */
  record(path: string, start: number, before: string, after: string): string {
    const id = randomBytes(8).toString('hex')
    this.entries.set(id, { path, start, before, after, undone: false })
    this.characters += before.length + after.length
    for (const [oldest, entry] of this.entries) {
      if (this.entries.size <= JOURNAL_ENTRIES && this.characters <= JOURNAL_CHARACTERS) break
      if (oldest === id) break
      this.entries.delete(oldest)
      this.characters -= entry.before.length + entry.after.length
    }
    return id
  }

  /**
   * The replacement that reverts or reapplies an entry.
   * @param source - decoded file text.
   * @param path - requested file.
   * @param id - entry id.
   * @param direction - `undo` or `redo`.
   * @returns the replacement and a commit callback to call once it is written.
   */
  plan(source: string, path: string, id: string, direction: 'undo' | 'redo'): PlannedEdit & { commit: () => void } {
    const entry = this.entries.get(id)
    if (entry === undefined || entry.path !== path || entry.undone !== (direction === 'redo')) return invalid('the edit cannot be reverted or reapplied')
    const current = direction === 'undo' ? entry.after : entry.before
    const next = direction === 'undo' ? entry.before : entry.after
    expect(source, entry.start, entry.start + current.length, current)
    return { start: entry.start, end: entry.start + current.length, replacement: next, commit: () => { entry.undone = direction === 'undo' } }
  }
}

const queues = new Map<string, Promise<unknown>>()

/** Run one task per file at a time. */
async function serialized<T>(path: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(path) ?? Promise.resolve()
  const run = previous.then(task, task)
  const settled = run.catch(() => {})
  queues.set(path, settled)
  try {
    return await run
  } finally {
    if (queues.get(path) === settled) queues.delete(path)
  }
}

/**
 * Apply one edit to its file. The byte order mark, line endings and every byte
 * outside the span are preserved; the new file replaces the old by rename.
 * @param request - validated edit.
 * @param journal - undo journal of this process.
 * @returns the applied replacement and its journal id.
 */
export async function applyEdit(request: HtmlEditRequest, journal: EditJournal): Promise<HtmlEditApplied> {
  return await serialized(request.path, async () => {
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
    const history = request.kind === 'undo' || request.kind === 'redo' ? journal.plan(source, request.path, request.id, request.kind) : undefined
    const plan = history ?? planEdit(source, request as Exclude<HtmlEditOperation, { kind: 'undo' | 'redo' }>)
    const next = source.slice(0, plan.start) + plan.replacement + source.slice(plan.end)
    const bytes = Buffer.concat([bom ? BOM : Buffer.alloc(0), Buffer.from(next, 'utf8')])
    if (bytes.length > MAX_EDIT_FILE_BYTES) throw new HtmlEditError('invalid', 'file exceeds the edit limit')
    const temp = join(dirname(request.path), `.${basename(request.path)}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await writeFile(temp, bytes, { mode: mode & 0o777, flag: 'wx' })
      await rename(temp, request.path)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw new HtmlEditError('unwritable', error instanceof Error ? error.message : String(error))
    }
    history?.commit()
    const id = history === undefined
      ? journal.record(request.path, plan.start, source.slice(plan.start, plan.end), plan.replacement)
      : (request as { id: string }).id
    return { ok: true, id, start: plan.start, end: plan.end, replacement: plan.replacement }
  })
}
