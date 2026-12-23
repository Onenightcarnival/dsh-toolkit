/**
 * Gemini Live API on the host side: short-lived token creation and the setup
 * message of a call. The browser opens the socket with the token; the key
 * stays in the host.
 */
import { liveInstructions, TASK_FUNCTIONS } from './instructions.ts'
import type { LiveSettings } from './protocol.ts'

/** A provider refusal (`status` set) or a transport failure (`status` absent). */
export class GeminiError extends Error {
  readonly status: number | undefined

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'GeminiError'
    this.status = status
  }
}

type Fetch = typeof fetch

/** Time a token carries its connection. */
const TOKEN_LIFETIME_MS = 30 * 60 * 1000
/** Time a token may open its connection. */
const TOKEN_START_WINDOW_MS = 2 * 60 * 1000
const REQUEST_TIMEOUT_MS = 20_000
const SOCKET_PATH = '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'

export interface CreatedToken {
  /** Token value, used as the `access_token` of the socket URL. */
  readonly token: string
  /** Unix milliseconds after which the token is rejected. */
  readonly expiresAt: number
}

/**
 * Create a single-use short-lived token.
 * @param fetchImpl - fetch implementation.
 * @param baseURL - provider API root, without a trailing slash.
 * @param key - provider API key.
 * @param now - current Unix milliseconds.
 * @returns the token and its expiry.
 * @throws GeminiError when the provider cannot be reached, refuses or returns no token.
 */
export async function createToken(fetchImpl: Fetch, baseURL: string, key: string, now: number): Promise<CreatedToken> {
  const url = `${baseURL}/v1beta/auth_tokens`
  const expiresAt = now + TOKEN_LIFETIME_MS
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(expiresAt).toISOString(),
        newSessionExpireTime: new Date(now + TOKEN_START_WINDOW_MS).toISOString(),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new GeminiError(`could not reach ${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new GeminiError(await failureText(response), response.status)
  const body = await response.json().catch(() => null) as { name?: unknown } | null
  if (typeof body?.name !== 'string' || body.name === '') throw new GeminiError('token response carries no name', response.status)
  return { token: body.name, expiresAt }
}

/** Provider error message from a JSON `{ error: { message } }` body, else the raw body, bounded. */
export async function failureText(response: Response): Promise<string> {
  const text = (await response.text().catch(() => '')).slice(0, 2000)
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } }
    const message = parsed.error?.message
    if (typeof message === 'string' && message !== '') return `HTTP ${String(response.status)}: ${message}`
  } catch { /* not JSON */ }
  return `HTTP ${String(response.status)}${text === '' ? '' : `: ${text.slice(0, 300)}`}`
}

/**
 * Socket URL of one call.
 * @param baseURL - provider API root (`http` or `https`), without a trailing slash.
 * @param token - short-lived token.
 * @returns the `ws` / `wss` URL carrying the token.
 */
export function socketURL(baseURL: string, token: string): string {
  const url = new URL(baseURL + SOCKET_PATH)
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:'
  url.searchParams.set('access_token', token)
  return url.href
}

/** The task functions as Gemini function declarations: type names in upper case, no schema for a function without arguments. */
function functionDeclarations(): Array<Record<string, unknown>> {
  return TASK_FUNCTIONS.map(({ name, description, parameters, required }) => ({
    name,
    description,
    ...(parameters === undefined
      ? {}
      : {
        parameters: {
          type: 'OBJECT',
          properties: Object.fromEntries(Object.entries(parameters).map(([key, value]) => [key, { ...value, type: value.type.toUpperCase() }])),
          ...(required === undefined ? {} : { required }),
        },
      }),
  }))
}

/**
 * First message of a call: audio replies in the configured voice, transcripts
 * of both sides, a sliding context window and resumable sessions.
 * @param settings - model, voice and extra instructions.
 * @param tasks - whether the session's agent takes tasks; declares the task functions.
 * @returns the `{ setup }` message without a resumption handle.
 */
export function setupMessage(settings: LiveSettings, tasks: boolean): Record<string, unknown> {
  return {
    setup: {
      model: `models/${settings.model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: settings.voice } } },
      },
      systemInstruction: { parts: [{ text: liveInstructions(settings, tasks ? 'turns' : undefined) }] },
      ...(tasks ? { tools: [{ functionDeclarations: functionDeclarations() }] } : {}),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: {},
    },
  }
}
