/**
 * Gemini Live API on the host side: short-lived token creation and the setup
 * message of a call. The browser opens the socket with the token; the key
 * stays in the host.
 */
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

/** Built-in system instruction of a live chat. */
const BASE_INSTRUCTIONS = [
  'You are in a live voice conversation inside DeepSeek Harness, a desktop AI workspace.',
  'Speak naturally and briefly, in the language the user speaks.',
].join(' ')
/** Appended when no agent is available to take tasks. */
const NO_TASK_INSTRUCTIONS = 'You cannot run tools, read files or see the screen in this conversation; say so when asked to.'
/** Appended when the session's agent takes tasks. */
const TASK_INSTRUCTIONS = [
  'A coding agent works in this session\'s workspace: it reads and edits files, runs commands, searches and uses the workspace\'s tools.',
  'When the user asks for anything that needs the workspace, files, commands or current information, call run_task with a complete, self-contained instruction in the user\'s language; include every detail the user gave, because the agent hears nothing else.',
  'Tell the user briefly that the work has started and keep talking with them; the result arrives later as the function response. When it arrives, summarize it aloud in a few sentences instead of reading it out.',
  'One task runs at a time. Call task_status when the user asks about progress and cancel_task when they ask to stop.',
  'The user may need to approve an action on screen; if a task seems to wait, remind them to look at the window.',
].join(' ')

/** Functions of the live model when the session's agent takes tasks. */
export const TASK_FUNCTIONS = [
  {
    name: 'run_task',
    description: 'Hand a task to the coding agent of this session. Returns the agent\'s final answer when the task ends.',
    parameters: {
      type: 'OBJECT',
      properties: { instruction: { type: 'STRING', description: 'Complete, self-contained instruction for the agent.' } },
      required: ['instruction'],
    },
    behavior: 'NON_BLOCKING',
  },
  { name: 'task_status', description: 'State of the task the agent is working on, with its latest text.', behavior: 'BLOCKING' },
  { name: 'cancel_task', description: 'Cancel the task the agent is working on.', behavior: 'BLOCKING' },
] as const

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
async function failureText(response: Response): Promise<string> {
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

/**
 * First message of a call: audio replies in the configured voice, transcripts
 * of both sides, a sliding context window and resumable sessions.
 * @param settings - model, voice and extra instructions.
 * @param tasks - whether the session's agent takes tasks; declares the task functions.
 * @returns the `{ setup }` message without a resumption handle.
 */
export function setupMessage(settings: LiveSettings, tasks: boolean): Record<string, unknown> {
  const builtIn = `${BASE_INSTRUCTIONS} ${tasks ? TASK_INSTRUCTIONS : NO_TASK_INSTRUCTIONS}`
  const instructions = settings.instructions === '' ? builtIn : `${builtIn}\n\n${settings.instructions}`
  return {
    setup: {
      model: `models/${settings.model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: settings.voice } } },
      },
      systemInstruction: { parts: [{ text: instructions }] },
      ...(tasks ? { tools: [{ functionDeclarations: TASK_FUNCTIONS }] } : {}),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: {},
    },
  }
}
