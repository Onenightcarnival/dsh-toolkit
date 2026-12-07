/** Voice settings file: defaults, validation and atomic persistence. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { MAX_END_SILENCE_MS, MIN_END_SILENCE_MS, type VoiceSettings } from './protocol.ts'

/** A rejected settings field. */
export class SettingsError extends Error {
  readonly field: string

  constructor(field: string, message: string) {
    super(message)
    this.name = 'SettingsError'
    this.field = field
  }
}

/** Characters a model id or voice name excludes: whitespace and control characters. */
const SPACE = /\s/
const CONTROL = /[\u0000-\u001f\u007f]/
const MAX_TOKEN_LENGTH = 200
const LANGUAGE = /^[a-z]{2}$/

function token(field: keyof VoiceSettings, value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_TOKEN_LENGTH || SPACE.test(value) || CONTROL.test(value)) throw new SettingsError(field, `${field} must be 1 to 200 characters without whitespace`)
  return value
}

/**
 * Validate a complete settings object; absent fields take `defaults`, unknown fields are dropped.
 * @param input - parsed settings.
 * @param defaults - value of every field the input omits.
 * @returns the normalized settings.
 * @throws SettingsError naming the first invalid field.
 */
export function normalizeSettings(input: unknown, defaults: VoiceSettings): VoiceSettings {
  const raw = (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const language = raw.language ?? defaults.language
  if (typeof language !== 'string' || (language !== '' && !LANGUAGE.test(language))) {
    throw new SettingsError('language', 'language must be empty or a two-letter ISO 639-1 code')
  }
  const endSilenceMs = raw.endSilenceMs ?? defaults.endSilenceMs
  if (typeof endSilenceMs !== 'number' || !Number.isInteger(endSilenceMs) || endSilenceMs < MIN_END_SILENCE_MS || endSilenceMs > MAX_END_SILENCE_MS) {
    throw new SettingsError('endSilenceMs', `endSilenceMs must be an integer from ${String(MIN_END_SILENCE_MS)} to ${String(MAX_END_SILENCE_MS)}`)
  }
  return {
    transcriptionModel: token('transcriptionModel', raw.transcriptionModel ?? defaults.transcriptionModel),
    speechModel: token('speechModel', raw.speechModel ?? defaults.speechModel),
    voice: token('voice', raw.voice ?? defaults.voice),
    language,
    endSilenceMs,
  }
}

/** Settings file bound to one path; reads fall back to the defaults, writes are atomic. */
export class SettingsStore {
  private readonly file: string
  private readonly defaults: VoiceSettings
  private current: VoiceSettings

  /**
   * @param file - settings file path.
   * @param defaults - settings while the file is absent, unreadable or invalid.
   */
  constructor(file: string, defaults: VoiceSettings) {
    this.file = file
    this.defaults = defaults
    this.current = this.read()
  }

  private read(): VoiceSettings {
    try {
      return normalizeSettings(JSON.parse(readFileSync(this.file, 'utf8')), this.defaults)
    } catch {
      return { ...this.defaults }
    }
  }

  /** Current settings. */
  get(): VoiceSettings {
    return { ...this.current }
  }

  /**
   * Validate and persist settings.
   * @param input - complete or partial settings; omitted fields keep their current value.
   * @returns the stored settings.
   * @throws SettingsError when a field is invalid; the file is unchanged.
   */
  save(input: unknown): VoiceSettings {
    const next = normalizeSettings(input, this.current)
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp-${String(process.pid)}`
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    renameSync(temp, this.file)
    this.current = next
    return this.get()
  }
}
