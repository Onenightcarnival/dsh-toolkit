/** Voice assistant settings file: defaults, validation and atomic persistence. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_SETTINGS, MAX_FRAME_RATE, MAX_INSTRUCTIONS_CHARS, type LiveSettings } from './protocol.ts'

/** A rejected settings field. */
export class SettingsError extends Error {
  readonly field: string

  constructor(field: string, message: string) {
    super(message)
    this.name = 'SettingsError'
    this.field = field
  }
}

/** Characters a model code or voice name excludes: whitespace and control characters. */
const SPACE = /\s/
const CONTROL = /[\u0000-\u001f\u007f]/
const MAX_TOKEN_LENGTH = 200

function token(field: keyof LiveSettings, value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.length > MAX_TOKEN_LENGTH || SPACE.test(value) || CONTROL.test(value)) {
    throw new SettingsError(field, `${field} must be 1 to ${String(MAX_TOKEN_LENGTH)} characters without whitespace`)
  }
  return value
}

/** The earlier default model, which settings files keep, gives way to its successor. */
function geminiModel(value: string): string {
  const model = value.replace(/^models\//, '')
  return model === 'gemini-4-live' ? DEFAULT_SETTINGS.model : model
}

/**
 * Validate a complete settings object; absent fields take `defaults`, unknown fields are dropped.
 * @param input - parsed settings.
 * @param defaults - value of every field the input omits.
 * @returns the normalized settings.
 * @throws SettingsError naming the first invalid field.
 */
export function normalizeSettings(input: unknown, defaults: LiveSettings): LiveSettings {
  const raw = (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const instructions = raw.instructions ?? defaults.instructions
  if (typeof instructions !== 'string' || instructions.length > MAX_INSTRUCTIONS_CHARS) {
    throw new SettingsError('instructions', `instructions must be at most ${String(MAX_INSTRUCTIONS_CHARS)} characters`)
  }
  const provider = raw.provider ?? defaults.provider
  if (provider !== 'gemini' && provider !== 'geminiduplex' && provider !== 'qwen' && provider !== 'qwenlive' && provider !== 'gpt' && provider !== 'gptlive' && provider !== 'doubao') throw new SettingsError('provider', 'unknown voice provider')
  const doubaoMode = raw.doubaoMode ?? defaults.doubaoMode
  if (doubaoMode !== 'duplex' && doubaoMode !== 'turn') throw new SettingsError('doubaoMode', 'unknown Doubao interaction mode')
  const qwenRegion = raw.qwenRegion ?? defaults.qwenRegion
  if (qwenRegion !== 'cn-beijing' && qwenRegion !== 'ap-southeast-1') throw new SettingsError('qwenRegion', 'unknown Qwen region')
  const qwenWorkspace = raw.qwenWorkspace ?? defaults.qwenWorkspace
  if (typeof qwenWorkspace !== 'string' || (qwenWorkspace !== '' && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(qwenWorkspace))) {
    throw new SettingsError('qwenWorkspace', 'invalid Bailian workspace ID')
  }
  if ((provider === 'qwen' || provider === 'qwenlive') && !qwenWorkspace) throw new SettingsError('qwenWorkspace', 'Bailian workspace ID is required')
  const gptLiveFrameRate = raw.gptLiveFrameRate ?? defaults.gptLiveFrameRate
  if (typeof gptLiveFrameRate !== 'number' || !Number.isInteger(gptLiveFrameRate) || gptLiveFrameRate < 1 || gptLiveFrameRate > MAX_FRAME_RATE) {
    throw new SettingsError('gptLiveFrameRate', `gptLiveFrameRate must be a whole number from 1 to ${String(MAX_FRAME_RATE)}`)
  }
  const restoreMemory = raw.restoreMemory ?? defaults.restoreMemory
  if (typeof restoreMemory !== 'boolean') throw new SettingsError('restoreMemory', 'restoreMemory must be a boolean')
  const gptLiveComputer = raw.gptLiveComputer ?? defaults.gptLiveComputer
  if (typeof gptLiveComputer !== 'boolean') throw new SettingsError('gptLiveComputer', 'gptLiveComputer must be a boolean')
  return {
    provider, doubaoMode, qwenRegion, qwenWorkspace, restoreMemory, gptLiveFrameRate, gptLiveComputer,
    doubaoVoice: token('doubaoVoice', raw.doubaoVoice ?? defaults.doubaoVoice),
    qwenVoice: token('qwenVoice', raw.qwenVoice ?? defaults.qwenVoice),
    qwenLiveBackend: token('qwenLiveBackend', raw.qwenLiveBackend ?? defaults.qwenLiveBackend),
    qwenLiveVoice: token('qwenLiveVoice', raw.qwenLiveVoice ?? defaults.qwenLiveVoice),
    gptModel: token('gptModel', raw.gptModel ?? defaults.gptModel),
    gptVoice: token('gptVoice', raw.gptVoice ?? defaults.gptVoice),
    gptLiveBackend: token('gptLiveBackend', raw.gptLiveBackend ?? defaults.gptLiveBackend),
    gptLiveVoice: token('gptLiveVoice', raw.gptLiveVoice ?? defaults.gptLiveVoice),
    model: geminiModel(token('model', raw.model ?? defaults.model)),
    geminiDuplexVoice: token('geminiDuplexVoice', raw.geminiDuplexVoice ?? defaults.geminiDuplexVoice),
    voice: token('voice', raw.voice ?? defaults.voice),
    instructions: instructions.trim(),
  }
}

/** Settings file bound to one path; reads fall back to the defaults, writes are atomic. */
export class SettingsStore {
  private readonly file: string
  private readonly defaults: LiveSettings
  private current: LiveSettings

  /**
   * @param file - settings file path.
   * @param defaults - settings while the file is absent, unreadable or invalid.
   */
  constructor(file: string, defaults: LiveSettings) {
    this.file = file
    this.defaults = defaults
    this.current = this.read()
  }

  private read(): LiveSettings {
    try {
      return normalizeSettings(JSON.parse(readFileSync(this.file, 'utf8')), this.defaults)
    } catch {
      return { ...this.defaults }
    }
  }

  /** Current settings. */
  get(): LiveSettings {
    return { ...this.current }
  }

  /**
   * Validate and persist settings.
   * @param input - complete or partial settings; omitted fields keep their current value.
   * @returns the stored settings.
   * @throws SettingsError when a field is invalid; the file is unchanged.
   */
  save(input: unknown): LiveSettings {
    const next = normalizeSettings(input, this.current)
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp-${String(process.pid)}`
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    renameSync(temp, this.file)
    this.current = next
    return this.get()
  }
}
