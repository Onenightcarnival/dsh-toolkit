/** Client of the dsh-voice host routes. */
import {
  VOICE_MODELS_API, VOICE_SETTINGS_API, VOICE_SPEAK_API, VOICE_STATUS_API, VOICE_TRANSCRIBE_API,
  type VoiceFailure, type VoiceModels, type VoiceModelsResponse, type VoiceSettings, type VoiceSettingsResponse, type VoiceStatus,
  type VoiceTranscript,
} from '../protocol.ts'

export interface VoiceApi {
  /** Provider readiness and the settings; a refusal resolves to its failure body. */
  status(): Promise<VoiceStatus | VoiceFailure>
  /** Transcript of one WAV clip. */
  transcribe(wav: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string>
  /** Store settings fields; omitted fields keep their value. */
  saveSettings(patch: Partial<VoiceSettings>): Promise<VoiceSettings>
  /** Transcription and speech models of the provider. */
  models(): Promise<VoiceModels>
  /** Synthesize text with one model and voice, without changing the settings. */
  preview(text: string, speechModel: string, voice: string, signal: AbortSignal): Promise<Response>
}

/**
 * Call a JSON route.
 * @param route - route path.
 * @param init - request options.
 * @returns the success body.
 * @throws Error carrying the route's failure reason.
 */
async function request<Success extends { ok: true }>(route: string, init: RequestInit = {}): Promise<Success> {
  const response = await fetch(route, { credentials: 'same-origin', ...init })
  const body = await response.json().catch(() => null) as Success | VoiceFailure | null
  if (body === null) throw new Error(`HTTP ${String(response.status)}`)
  if (!body.ok) throw new Error(body.error)
  return body
}

export const voiceApi: VoiceApi = {
  status: async () => {
    const response = await fetch(VOICE_STATUS_API, { credentials: 'same-origin' })
    return await response.json() as VoiceStatus | VoiceFailure
  },
  transcribe: async (wav, signal) => {
    const body = await request<VoiceTranscript>(VOICE_TRANSCRIBE_API, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav, signal })
    return body.text
  },
  saveSettings: async (patch) => {
    const body = await request<VoiceSettingsResponse>(VOICE_SETTINGS_API, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    })
    return body.settings
  },
  models: async () => {
    const { transcription, speech } = await request<VoiceModelsResponse>(VOICE_MODELS_API)
    return { transcription, speech }
  },
  preview: async (text, speechModel, voice, signal) => await fetch(VOICE_SPEAK_API, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, speechModel, voice }),
    signal,
  }),
}
