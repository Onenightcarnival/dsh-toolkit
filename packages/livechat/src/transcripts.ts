/** Per-session voice records: one JSON Lines file per session id. */
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_TRANSCRIPT_BATCH, MAX_TRANSCRIPT_READ, MAX_TRANSCRIPT_TEXT, type RecordEntry } from './protocol.ts'

/** A rejected transcript request. */
export class TranscriptError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TranscriptError'
  }
}

/** Session ids usable as a file name. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const ACTIONS = ['start', 'add', 'next', 'replace', 'stop'] as const
const NOTICES = ['typed', 'waiting', 'done', 'failed', 'stopped', 'stuck'] as const
const TOKEN = /^[!-~]{1,200}$/

/**
 * Validate one record entry. An entry without `kind` is an utterance.
 * @param value - parsed entry.
 * @returns the entry with only its known fields, or undefined when it is malformed.
 */
export function parseEntry(value: unknown): RecordEntry | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { kind, role, text, time, interrupted, id, action, event, request, restored } = value as Record<string, unknown>
  if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) return undefined
  if (kind === 'call') {
    if (event !== 'start' && event !== 'end') return undefined
    return { kind, event, time, ...(typeof restored === 'number' && Number.isInteger(restored) && restored > 0 ? { restored } : {}) }
  }
  if (typeof text !== 'string' || text.length > MAX_TRANSCRIPT_TEXT) return undefined
  if (kind === undefined) {
    if ((role !== 'user' && role !== 'model') || text === '') return undefined
    return { role, text, time, ...(interrupted === true ? { interrupted: true as const } : {}) }
  }
  if (typeof id !== 'string' || !TOKEN.test(id)) return undefined
  const link = typeof request === 'string' && TOKEN.test(request) ? { request } : {}
  if (kind === 'action') {
    const name = ACTIONS.find(item => item === action)
    return name === undefined ? undefined : { kind, id, action: name, text, time, ...link }
  }
  if (kind === 'notice') {
    const name = NOTICES.find(item => item === event)
    return name === undefined ? undefined : { kind, id, event: name, text, time, ...link }
  }
  return undefined
}

export class TranscriptStore {
  private readonly dir: string

  /**
   * @param dir - directory of the transcript files.
   */
  constructor(dir: string) {
    this.dir = dir
  }

  private file(session: unknown): string {
    if (typeof session !== 'string' || !SESSION_ID.test(session)) throw new TranscriptError('session must be a session id')
    return join(this.dir, `${session}.jsonl`)
  }

  /**
   * Latest entries of one session.
   * @param session - session id.
   * @returns at most 1000 entries in order; empty when none are stored.
   * @throws TranscriptError when the id is malformed.
   */
  read(session: unknown): RecordEntry[] {
    let text: string
    try {
      text = readFileSync(this.file(session), 'utf8')
    } catch (error) {
      if (error instanceof TranscriptError) throw error
      return []
    }
    const entries: RecordEntry[] = []
    for (const line of text.split('\n')) {
      if (line === '') continue
      let entry: RecordEntry | undefined
      try { entry = parseEntry(JSON.parse(line)) } catch { entry = undefined }
      if (entry !== undefined) entries.push(entry)
    }
    return entries.slice(-MAX_TRANSCRIPT_READ)
  }

  /**
   * Remove one session's transcript.
   * @param session - session id.
   * @throws TranscriptError when the id is malformed.
   */
  clear(session: unknown): void {
    rmSync(this.file(session), { force: true })
  }

  /**
   * Append entries to one session's transcript.
   * @param session - session id.
   * @param entries - parsed entries; at most 200.
   * @returns the number of entries written.
   * @throws TranscriptError when the id or the batch is malformed.
   */
  append(session: unknown, entries: unknown): number {
    const file = this.file(session)
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_TRANSCRIPT_BATCH) {
      throw new TranscriptError(`entries must hold 1 to ${String(MAX_TRANSCRIPT_BATCH)} items`)
    }
    const parsed = entries.map(parseEntry)
    if (parsed.includes(undefined)) throw new TranscriptError('entries holds a malformed item')
    mkdirSync(this.dir, { recursive: true })
    appendFileSync(file, parsed.map(entry => JSON.stringify(entry) + '\n').join(''), { mode: 0o600 })
    return parsed.length
  }
}
