/**
 * Display copy of the live chat agent preset. The mode selector shows a custom
 * preset's name as registered, so the copy follows the interface language the
 * client reports and is kept in a file for the next start.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface PresetCopy {
  readonly name: string
  readonly description: string
}

/** A rejected preset copy. */
export class PresetCopyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PresetCopyError'
  }
}

const MAX_NAME = 40
const MAX_DESCRIPTION = 200
const CONTROL = /[\u0000-\u001f\u007f]/

/**
 * Validate preset copy.
 * @param input - parsed `{ name, description }`.
 * @returns the trimmed copy.
 * @throws PresetCopyError when a field is missing, too long or holds control characters.
 */
export function normalizeCopy(input: unknown): PresetCopy {
  const { name, description } = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME || CONTROL.test(name)) {
    throw new PresetCopyError(`name must be 1 to ${String(MAX_NAME)} characters`)
  }
  if (typeof description !== 'string' || description.length > MAX_DESCRIPTION || CONTROL.test(description)) {
    throw new PresetCopyError(`description must be at most ${String(MAX_DESCRIPTION)} characters`)
  }
  return { name: name.trim(), description: description.trim() }
}

/**
 * Copy for the first start, before a client reported its language.
 * @param locale - BCP 47 tag of the host process.
 * @returns Chinese copy for a `zh` locale, English otherwise.
 */
export function defaultCopy(locale: string): PresetCopy {
  return locale.toLowerCase().startsWith('zh')
    ? { name: '实时对话', description: '与 Gemini Live 的全双工语音通话：边听边说，可随时打断。' }
    : { name: 'Live chat', description: 'A full-duplex voice call with Gemini Live: it listens while it speaks and can be interrupted.' }
}

/**
 * Stored copy.
 * @param file - copy file path.
 * @returns the copy, or undefined when the file is absent, unreadable or invalid.
 */
export function readCopy(file: string): PresetCopy | undefined {
  try {
    return normalizeCopy(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return undefined
  }
}

/**
 * Store copy atomically.
 * @param file - copy file path.
 * @param copy - validated copy.
 */
export function writeCopy(file: string, copy: PresetCopy): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${String(process.pid)}`
  writeFileSync(temp, JSON.stringify(copy, null, 2) + '\n', { mode: 0o600 })
  renameSync(temp, file)
}
