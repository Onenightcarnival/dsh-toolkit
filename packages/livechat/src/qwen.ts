import { liveInstructions, TASK_FUNCTIONS } from './instructions.ts'
import { QWEN_MODEL, type LiveSettings, type QwenAnswer } from './protocol.ts'

export class QwenError extends Error {
  constructor(message: string, readonly status?: number) { super(message) }
}

/** Only the provider diagnostic fields are displayed. The API key and SDP stay out of errors. */
function refusal(response: Response, body: string, key: string): string {
  type Fields = { code?: unknown; message?: unknown; request_id?: unknown; error?: { code?: unknown; message?: unknown } }
  let fields: Fields | null = null
  try { fields = JSON.parse(body) as Fields | null } catch { /* Some gateways return HTML. */ }
  const code = fields?.code ?? fields?.error?.code
  const message = fields?.message ?? fields?.error?.message
  const requestId = fields?.request_id ?? response.headers.get('x-request-id') ?? response.headers.get('x-acs-request-id')
  const parts = [`Bailian HTTP ${String(response.status)}`]
  for (const field of [code, message, requestId]) {
    if (typeof field !== 'string' || !field.trim() || /a=ice-pwd:|v=0[\r\n]/i.test(field)) continue
    const value = field.replaceAll(key, '[redacted]').replace(/[\r\n]+/g, ' ').slice(0, 360)
    parts.push(field === requestId ? `request_id=${value}` : value)
  }
  return parts.join(' · ')
}

/** The task functions as Bailian realtime tools. */
function tools(): Array<Record<string, unknown>> {
  return TASK_FUNCTIONS.map(({ name, description, instruction }) => ({
    type: 'function',
    function: {
      name,
      description,
      parameters: instruction === undefined
        ? { type: 'object', properties: {} }
        : { type: 'object', properties: { instruction: { type: 'string', description: instruction } }, required: ['instruction'] },
    },
  }))
}

/**
 * Exchange the browser's SDP offer using the credential for this workspace and region.
 * @param tasks - whether the session's agent takes tasks; declares the task functions.
 */
export async function qwenAnswer(fetchImpl: typeof fetch, key: string, settings: LiveSettings, offer: string, tasks: boolean): Promise<QwenAnswer> {
  const host = `${settings.qwenWorkspace}.${settings.qwenRegion}.maas.aliyuncs.com`
  let response: Response
  let sdp: string
  try {
    response = await fetchImpl(`https://${host}/api/v1/webrtc/realtime?model=${QWEN_MODEL}`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/sdp' },
      body: offer, signal: AbortSignal.timeout(20_000), redirect: 'error',
    })
    sdp = await response.text()
  } catch {
    throw new QwenError(`could not reach ${host}`)
  }
  if (!response.ok) throw new QwenError(refusal(response, sdp, key), response.status)
  if (!sdp.startsWith('v=0')) throw new QwenError('invalid SDP answer from Bailian', response.status)
  return {
    ok: true, sdp: sdp.trim().replace(/\r?\n/g, '\r\n') + '\r\n',
    setup: {
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'], voice: settings.qwenVoice, instructions: liveInstructions(settings, tasks ? 'state' : undefined),
        turn_detection: { type: 'server_vad' }, input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
        ...(tasks ? { tools: tools() } : {}),
      },
    },
  }
}
