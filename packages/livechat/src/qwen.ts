import { liveInstructions, TASK_FUNCTIONS } from './instructions.ts'
import { QWEN_MODEL, type LiveSettings } from './protocol.ts'

/** Only the provider diagnostic fields are displayed. The API key stays out of errors. */
export function qwenRefusal(status: number, requestHeader: string | undefined, body: string, key: string): string {
  type Fields = { code?: unknown; message?: unknown; request_id?: unknown; error?: { code?: unknown; message?: unknown } }
  let fields: Fields | null = null
  try { fields = JSON.parse(body) as Fields | null } catch { /* Some gateways return HTML. */ }
  const code = fields?.code ?? fields?.error?.code
  const message = fields?.message ?? fields?.error?.message
  const requestId = fields?.request_id ?? requestHeader
  const parts = [`Bailian HTTP ${String(status)}`]
  for (const field of [code, message, requestId]) {
    if (typeof field !== 'string' || !field.trim() || /a=ice-pwd:|v=0[\r\n]/i.test(field)) continue
    const value = field.replaceAll(key, '[redacted]').replace(/[\r\n]+/g, ' ').slice(0, 360)
    parts.push(field === requestId ? `request_id=${value}` : value)
  }
  return parts.join(' · ')
}

/** The task functions as Bailian realtime tools. */
function tools() {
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

export function qwenSocketURL(settings: LiveSettings): string {
  return `wss://${settings.qwenWorkspace}.${settings.qwenRegion}.maas.aliyuncs.com/api-ws/v1/realtime?model=${QWEN_MODEL}`
}

export function qwenSetup(settings: LiveSettings, tasks: boolean) {
  return {
    type: 'session.update',
    session: {
      modalities: ['text', 'audio'], instructions: liveInstructions(settings, tasks ? 'state' : undefined),
      audio: {
        input: { format: { type: 'pcm', sample_rate: 16000 } },
        output: { format: { type: 'pcm', sample_rate: 24000 }, voice: settings.qwenVoice },
      },
      turn_detection: { type: 'server_vad' }, input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
      ...(tasks ? { tools: tools() } : {}),
    },
  }
}
