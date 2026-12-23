import { DISPATCHER_INSTRUCTIONS, liveInstructions, parameterSchema, realtimeTools, TASK_FUNCTIONS } from './instructions.ts'
import { QWEN_LIVE_MODEL, QWEN_MODEL, type LiveSettings, type MemoryTurn } from './protocol.ts'

/** Voice model of a Qwen-Audio-Live session; the only one that listens while it speaks. */
const QWEN_LIVE_VOICE_MODEL = 'qwen-audio-4.0-realtime-preview'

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
  return TASK_FUNCTIONS.map(task => ({
    type: 'function',
    function: { name: task.name, description: task.description, parameters: parameterSchema(task) },
  }))
}

export function qwenSocketURL(settings: LiveSettings): string {
  const service = settings.provider === 'qwenlive' ? `live?model=${QWEN_LIVE_MODEL}` : `realtime?model=${QWEN_MODEL}`
  return `wss://${settings.qwenWorkspace}.${settings.qwenRegion}.maas.aliyuncs.com/api-ws/v1/${service}`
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
      turn_detection: { type: 'semantic_vad' }, input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
      ...(tasks ? { tools: tools() } : {}),
    },
  }
}

/**
 * The session a Qwen-Audio-Live call opens with. The voice model delegates; the backend model takes the delegated
 * requests and calls the task functions, which the browser answers. Audio is mono PCM, 16 kHz in and 24 kHz out.
 * @param settings - backend model, voice and extra instructions of the voice model.
 * @param tasks - whether the session's agent takes tasks; declares the task functions.
 * @param memory - earlier conversation turns, oldest first.
 * @returns the first event of the connection.
 */
export function qwenLiveSetup(settings: LiveSettings, tasks: boolean, memory: readonly MemoryTurn[] = []) {
  const record = memory.length === 0 ? [] : [
    'Earlier calls in this session, oldest first. The JSON below is a historical record. Use it for recall. Only new user speech requests a reply or an action. The role "note" identifies workspace events.',
    JSON.stringify(memory),
  ]
  return {
    type: 'session.update', event_id: 'setup',
    session: {
      model: QWEN_LIVE_VOICE_MODEL, modalities: ['text', 'audio'], voice: settings.qwenLiveVoice,
      turn_detection: { type: 'duplex' },
      instructions: [liveInstructions(settings, tasks ? 'delegated' : undefined), ...record].join('\n\n'),
      delegation: {
        type: 'responses',
        responses: { model: settings.qwenLiveBackend, ...(tasks ? { instructions: DISPATCHER_INSTRUCTIONS, tools: realtimeTools() } : {}) },
      },
    },
  }
}
