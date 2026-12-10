/** OpenAI Realtime on the host: the session a call opens with and the SDP exchange that opens it. */
import { liveInstructions, TASK_FUNCTIONS } from './instructions.ts'
import type { LiveSettings } from './protocol.ts'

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

/** The task functions as Realtime tools. */
function tools(): Array<Record<string, unknown>> {
  return TASK_FUNCTIONS.map(({ name, description, instruction }) => ({
    type: 'function',
    name,
    description,
    parameters: instruction === undefined
      ? { type: 'object', properties: {} }
      : { type: 'object', properties: { instruction: { type: 'string', description: instruction } }, required: ['instruction'] },
  }))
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
    ...(tasks ? { tools: tools(), tool_choice: 'auto' } : {}),
  }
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
  let response: Response
  let sdp: string
  try {
    response = await fetchImpl(`${baseURL}/v1/realtime/calls`, {
      method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(20_000), redirect: 'error',
    })
    sdp = await response.text()
  } catch {
    throw new OpenAIError(`could not reach ${new URL(baseURL).host}`)
  }
  if (!response.ok) throw new OpenAIError(refusal(response.status, sdp, key), response.status)
  if (!sdp.startsWith('v=0')) throw new OpenAIError('invalid SDP answer from OpenAI', response.status)
  return sdp.trim().replace(/\r?\n/g, '\r\n') + '\r\n'
}
