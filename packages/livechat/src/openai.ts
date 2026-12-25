/** OpenAI on the host: the session a Realtime or a GPT-Live call opens with and the SDP exchange that opens it. */
import { COMPUTER_DISPATCHER_INSTRUCTIONS, COMPUTER_FUNCTIONS, COMPUTER_VOICE_INSTRUCTIONS, DISPATCHER_INSTRUCTIONS, liveInstructions, realtimeTools, SCREEN_INSTRUCTIONS } from './instructions.ts'
import { GPT_LIVE_MODEL, type LiveSettings, type MemoryTurn } from './protocol.ts'

export class OpenAIError extends Error {
  constructor(message: string, readonly status?: number) { super(message) }
}

/** Only the provider diagnostic fields are displayed. The API key and SDP stay out of errors. */
function refusal(status: number, body: string, key: string): string {
  let fields: { error?: { code?: unknown; message?: unknown } } | null = null
  try { fields = JSON.parse(body) as { error?: { code?: unknown; message?: unknown } } | null } catch { /* Some gateways return HTML. */ }
  const parts = [`OpenAI HTTP ${String(status)}`]
  for (const field of [fields?.error?.code, fields?.error?.message]) {
    if (typeof field !== 'string' || !field.trim() || /a=ice-pwd:|v=0[\r\n]/i.test(field)) continue
    parts.push(field.replaceAll(key, '[redacted]').replace(/[\r\n]+/g, ' ').slice(0, 360))
  }
  return parts.join(' · ')
}

/**
 * The session a call opens with: speech in and out, both transcripts, server-side turn detection.
 * @param settings - model, voice and extra instructions.
 * @param tasks - whether the session's agent takes tasks; declares the task functions.
 * @returns the `session` field of the call request.
 */
export function realtimeSession(settings: LiveSettings, tasks: boolean): Record<string, unknown> {
  return {
    type: 'realtime',
    model: settings.gptModel,
    instructions: liveInstructions(settings, tasks ? 'turns' : undefined),
    audio: {
      input: { transcription: { model: 'gpt-4o-mini-transcribe' }, turn_detection: { type: 'server_vad' }, noise_reduction: { type: 'near_field' } },
      output: { voice: settings.gptVoice },
    },
    ...(tasks ? { tools: realtimeTools(), tool_choice: 'auto' } : {}),
  }
}

/** Side of a GPT-Live history message, by turn. */
const INPUT_ROLES = { user: 'user', model: 'assistant', note: 'developer' } as const

/**
 * The session a GPT-Live call opens with. The voice model delegates; the backend model takes the delegated requests
 * and calls the task functions, which the browser answers.
 * @param settings - backend model, voice and extra instructions of the voice model.
 * @param tasks - whether the session's agent takes tasks; declares the task functions.
 * @param memory - earlier conversation turns, oldest first.
 * @param computer - whether the call may operate the user's computer; declares the computer functions.
 * @returns the `session` field of the call request.
 */
export function gptLiveSession(settings: LiveSettings, tasks: boolean, memory: readonly MemoryTurn[] = [], computer = false): Record<string, unknown> {
  const instructions = [...(tasks ? [DISPATCHER_INSTRUCTIONS] : []), ...(computer ? [COMPUTER_DISPATCHER_INSTRUCTIONS] : [])]
  const tools = [...(tasks ? realtimeTools() : []), ...(computer ? COMPUTER_FUNCTIONS : [])]
  return {
    model: GPT_LIVE_MODEL,
    instructions: `${liveInstructions(settings, tasks ? 'delegated' : undefined)}\n\n${SCREEN_INSTRUCTIONS}${computer ? `\n\n${COMPUTER_VOICE_INSTRUCTIONS}` : ''}`,
    audio: { output: { voice: settings.gptLiveVoice } },
    input: memory.map(({ role, text }) => ({
      type: 'message', role: INPUT_ROLES[role], content: [{ type: role === 'model' ? 'output_text' : 'input_text', text }],
    })),
    delegation: {
      type: 'responses',
      responses: {
        model: settings.gptLiveBackend,
        ...(tools.length > 0 ? { instructions: instructions.join('\n\n'), tools, tool_choice: 'auto', parallel_tool_calls: false } : {}),
      },
    },
  }
}

/** Post a call request; the text of an accepted one. */
async function post(fetchImpl: typeof fetch, url: string, key: string, body: FormData | string): Promise<{ status: number; text: string }> {
  let response: Response
  let text: string
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}) },
      body, signal: AbortSignal.timeout(20_000), redirect: 'error',
    })
    text = await response.text()
  } catch {
    throw new OpenAIError(`could not reach ${new URL(url).host}`)
  }
  if (!response.ok) throw new OpenAIError(refusal(response.status, text, key), response.status)
  return { status: response.status, text }
}

/** An SDP answer with the line ends WebRTC expects. */
function answerOf(sdp: unknown, status: number): string {
  if (typeof sdp !== 'string' || !sdp.startsWith('v=0')) throw new OpenAIError('invalid SDP answer from OpenAI', status)
  return sdp.trim().replace(/\r?\n/g, '\r\n') + '\r\n'
}

/**
 * Open a Realtime call for the browser's SDP offer.
 * @param baseURL - OpenAI API root, without a trailing slash.
 * @param session - the session to open, from {@link realtimeSession}.
 * @returns the SDP answer.
 * @throws OpenAIError with the HTTP status of a refusal, or without one when the service was not reached.
 */
export async function realtimeAnswer(fetchImpl: typeof fetch, baseURL: string, key: string, session: Record<string, unknown>, offer: string): Promise<string> {
  const form = new FormData()
  form.set('sdp', offer)
  form.set('session', JSON.stringify(session))
  const { status, text } = await post(fetchImpl, `${baseURL}/v1/realtime/calls`, key, form)
  return answerOf(text, status)
}

/**
 * Open a GPT-Live call for the browser's SDP offer. The request starts the session.
 * @param baseURL - OpenAI API root, without a trailing slash.
 * @param session - the session to open, from {@link gptLiveSession}.
 * @returns the SDP answer.
 * @throws OpenAIError with the HTTP status of a refusal, or without one when the service was not reached.
 */
export async function gptLiveAnswer(fetchImpl: typeof fetch, baseURL: string, key: string, session: Record<string, unknown>, offer: string): Promise<string> {
  const { status, text } = await post(fetchImpl, `${baseURL}/v1/live/sessions`, key, JSON.stringify({ session, transport: { type: 'webrtc', sdp: offer } }))
  let sdp: unknown
  try { sdp = (JSON.parse(text) as { transport?: { sdp?: unknown } } | null)?.transport?.sdp } catch { /* Reported as an invalid answer. */ }
  return answerOf(sdp, status)
}
