/**
 * OpenRouter speech endpoints: `/audio/transcriptions` (whole-clip) and
 * `/audio/speech` (streamed audio bytes).
 */

/** Provider endpoint, models and voice of one request. */
export interface SpeechSettings {
  /** API root, without a trailing slash. */
  readonly baseURL: string
  readonly transcriptionModel: string
  readonly speechModel: string
  readonly voice: string
  /** ISO 639-1 hint for transcription; absent lets the model detect the language. */
  readonly language?: string
}

/** A provider refusal (`status` set) or a transport failure (`status` absent). */
export class SpeechError extends Error {
  readonly status: number | undefined

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'SpeechError'
    this.status = status
  }
}

type Fetch = typeof fetch

/** Sample rate assumed when the provider omits it from the PCM content type. */
const DEFAULT_SAMPLE_RATE = 24000

async function post(fetchImpl: Fetch, url: string, key: string, body: unknown, signal: AbortSignal): Promise<Response> {
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (signal.aborted) throw error
    throw new SpeechError(`could not reach ${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (response.ok) return response
  throw new SpeechError(await failureText(response), response.status)
}

/** Provider error message from a JSON `{ error: { message } }` body, else the raw body, bounded. */
async function failureText(response: Response): Promise<string> {
  const text = (await response.text().catch(() => '')).slice(0, 2000)
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string }
    const message = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message
    if (typeof message === 'string' && message !== '') return `HTTP ${String(response.status)}: ${message}`
  } catch { /* not JSON */ }
  return `HTTP ${String(response.status)}${text === '' ? '' : `: ${text.slice(0, 300)}`}`
}

/**
 * Transcribe one WAV clip.
 * @param fetchImpl - fetch implementation.
 * @param key - provider API key.
 * @param settings - endpoint and model.
 * @param wav - complete WAV file bytes.
 * @param signal - aborts the request.
 * @returns the recognized text, trimmed.
 */
export async function transcribe(fetchImpl: Fetch, key: string, settings: SpeechSettings, wav: Uint8Array, signal: AbortSignal): Promise<string> {
  const response = await post(fetchImpl, `${settings.baseURL}/audio/transcriptions`, key, {
    model: settings.transcriptionModel,
    input_audio: { data: Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength).toString('base64'), format: 'wav' },
    ...(settings.language === undefined ? {} : { language: settings.language }),
  }, signal)
  const body = await response.json() as { text?: unknown }
  return typeof body.text === 'string' ? body.text.trim() : ''
}

/** A synthesized 16-bit mono PCM stream. */
export interface SpeechStream {
  readonly sampleRate: number
  readonly body: ReadableStream<Uint8Array>
}

/**
 * Synthesize text as streamed PCM.
 * @param fetchImpl - fetch implementation.
 * @param key - provider API key.
 * @param settings - endpoint, model and voice.
 * @param text - text to speak.
 * @param signal - aborts the request and the stream.
 * @returns the stream and its sample rate.
 */
export async function synthesize(fetchImpl: Fetch, key: string, settings: SpeechSettings, text: string, signal: AbortSignal): Promise<SpeechStream> {
  const response = await post(fetchImpl, `${settings.baseURL}/audio/speech`, key, {
    model: settings.speechModel,
    input: text,
    voice: settings.voice,
    response_format: 'pcm',
  }, signal)
  if (response.body === null) throw new SpeechError('speech response has no body')
  return { sampleRate: sampleRateOf(response.headers.get('content-type')), body: response.body }
}

/**
 * Sample rate from a PCM content type such as `audio/pcm;rate=24000;channels=1`.
 * @param contentType - response content type.
 * @returns the declared rate, or 24000 when absent.
 */
export function sampleRateOf(contentType: string | null): number {
  const match = /rate=(\d+)/.exec(contentType ?? '')
  const rate = match === null ? Number.NaN : Number(match[1])
  return Number.isInteger(rate) && rate >= 8000 && rate <= 192_000 ? rate : DEFAULT_SAMPLE_RATE
}
