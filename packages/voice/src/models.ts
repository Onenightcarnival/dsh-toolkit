/** Provider catalog of transcription and speech models, cached in memory. */
import { SpeechError } from './openrouter.ts'
import type { VoiceModel, VoiceModels, VoiceSpeechModel } from './protocol.ts'

type Fetch = typeof fetch

/** Lifetime of a fetched catalog. */
const CACHE_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 20_000
const MAX_MODELS = 500
const MAX_VOICES = 2000

interface CatalogEntry {
  id?: unknown
  name?: unknown
  supported_voices?: unknown
}

async function list(fetchImpl: Fetch, baseURL: string, modality: 'transcription' | 'speech'): Promise<CatalogEntry[]> {
  const url = `${baseURL}/models?output_modalities=${modality}`
  let response: Response
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    throw new SpeechError(`could not reach ${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new SpeechError(`HTTP ${String(response.status)} listing ${modality} models`, response.status)
  const body = await response.json() as { data?: unknown }
  return Array.isArray(body.data) ? body.data.slice(0, MAX_MODELS) as CatalogEntry[] : []
}

function model(entry: CatalogEntry): VoiceModel | undefined {
  if (typeof entry.id !== 'string' || entry.id === '') return undefined
  return { id: entry.id, name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : entry.id }
}

function byId(a: VoiceModel, b: VoiceModel): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Parse the two catalog listings.
 * @param transcription - entries of the transcription listing.
 * @param speech - entries of the speech listing.
 * @returns models sorted by id; entries without an id are dropped.
 */
export function parseModels(transcription: readonly CatalogEntry[], speech: readonly CatalogEntry[]): VoiceModels {
  const speechModels: VoiceSpeechModel[] = []
  for (const entry of speech) {
    const base = model(entry)
    if (base === undefined) continue
    const voices = Array.isArray(entry.supported_voices)
      ? entry.supported_voices.filter((voice): voice is string => typeof voice === 'string' && voice !== '').slice(0, MAX_VOICES)
      : []
    speechModels.push({ ...base, voices })
  }
  return {
    transcription: transcription.map(model).filter((entry): entry is VoiceModel => entry !== undefined).sort(byId),
    speech: speechModels.sort(byId),
  }
}

export class ModelCatalog {
  private readonly fetchImpl: Fetch
  private readonly baseURL: string
  private readonly now: () => number
  private cached: { at: number; models: VoiceModels } | undefined

  /**
   * @param fetchImpl - fetch implementation.
   * @param baseURL - provider API root, without a trailing slash.
   * @param now - clock in milliseconds.
   */
  constructor(fetchImpl: Fetch, baseURL: string, now: () => number = Date.now) {
    this.fetchImpl = fetchImpl
    this.baseURL = baseURL
    this.now = now
  }

  /**
   * Available models; a catalog younger than ten minutes is served from memory.
   * @returns transcription and speech models.
   * @throws SpeechError when the provider cannot be reached or refuses.
   */
  async get(): Promise<VoiceModels> {
    if (this.cached !== undefined && this.now() - this.cached.at < CACHE_MS) return this.cached.models
    const [transcription, speech] = await Promise.all([
      list(this.fetchImpl, this.baseURL, 'transcription'),
      list(this.fetchImpl, this.baseURL, 'speech'),
    ])
    const models = parseModels(transcription, speech)
    this.cached = { at: this.now(), models }
    return models
  }
}
