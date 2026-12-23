/**
 * Gemini Live Duplex on the host: the session a call opens with and the SDP exchange that connects the browser to it.
 * The host exchanges the offer with its key; the browser receives neither the key nor a token.
 */
import { GeminiError, failureText } from './gemini.ts'
import { liveInstructions, realtimeTools, SCREEN_INSTRUCTIONS } from './instructions.ts'
import { GEMINI_DUPLEX_MODEL, type LiveSettings, type MemoryTurn } from './protocol.ts'

const REQUEST_TIMEOUT_MS = 20_000
/** Characters of a session name; it becomes a part of the request path. */
const CALL_NAME = /^[\w-]{1,256}$/

/**
 * The session a Duplex call opens with.
 * @param settings - voice and extra instructions.
 * @param tasks - whether the session's agent takes tasks; declares the task functions.
 * @param memory - earlier conversation turns, oldest first; the model does not reply to them.
 * @returns the body of the request that creates the session.
 */
export function duplexSession(settings: LiveSettings, tasks: boolean, memory: readonly MemoryTurn[] = []): Record<string, unknown> {
  return {
    model: GEMINI_DUPLEX_MODEL,
    store: false,
    system_instruction: `${liveInstructions(settings, tasks ? 'none' : undefined)}\n\n${SCREEN_INSTRUCTIONS}`,
    // Low thinking calls functions the fastest.
    generation_config: { thinking_level: 'low', speech_config: [{ voice: settings.geminiDuplexVoice }] },
    ...(tasks ? { tools: realtimeTools() } : {}),
    ...(memory.length === 0
      ? {}
      : {
        input_mode: 'silent',
        input: memory.map(({ role, text }) => ({ type: role === 'model' ? 'model_output' : 'user_input', content: [{ type: 'text', text }] })),
      }),
  }
}

async function post(fetchImpl: typeof fetch, url: string, key: string, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'error',
    })
  } catch {
    throw new GeminiError(`could not reach ${new URL(url).host}`)
  }
  if (!response.ok) throw new GeminiError((await failureText(response)).replaceAll(key, '[redacted]'), response.status)
  return await response.json().catch(() => null) as Record<string, unknown> | null
}

/**
 * Connect the browser's SDP offer to a session.
 * @param baseURL - Gemini API root, without a trailing slash.
 * @param session - a new session, from {@link duplexSession}, or the name of a running one.
 * @returns the SDP answer and the session's name.
 * @throws GeminiError with the HTTP status of a refusal, or without one when the service was not reached.
 */
export async function duplexAnswer(
  fetchImpl: typeof fetch, baseURL: string, key: string, session: Record<string, unknown> | string, offer: string,
): Promise<{ sdp: string; call: string }> {
  const root = `${baseURL}/v1beta/interactions`
  const call = typeof session === 'string' ? session : (await post(fetchImpl, root, key, session))?.id
  if (typeof call !== 'string' || !CALL_NAME.test(call)) throw new GeminiError('invalid session name from Gemini', 502)
  const sdp = (await post(fetchImpl, `${root}/${call}:webrtc`, key, { offer_sdp: offer }))?.answer_sdp
  if (typeof sdp !== 'string' || !sdp.startsWith('v=0')) throw new GeminiError('invalid SDP answer from Gemini', 502)
  return { sdp: sdp.trim().replace(/\r?\n/g, '\r\n') + '\r\n', call }
}
