/** Wire contract between the dsh-voice client and its host routes. */

/** `GET`: provider readiness and the settings. */
export const VOICE_STATUS_API = '/api/dsh-voice/status'
/** `POST` a WAV body: its transcript. */
export const VOICE_TRANSCRIBE_API = '/api/dsh-voice/transcribe'
/** `POST` `{ text, speechModel?, voice? }`: the synthesized audio as a 16-bit mono PCM stream; the optional fields override the settings for this request. */
export const VOICE_SPEAK_API = '/api/dsh-voice/speak'
/** `GET`: the settings. `PUT` settings fields: the stored settings. */
export const VOICE_SETTINGS_API = '/api/dsh-voice/settings'
/** `GET`: transcription and speech models of the provider. */
export const VOICE_MODELS_API = '/api/dsh-voice/models'

/** Response header of the speak route: sample rate of the PCM stream in Hz. */
export const SAMPLE_RATE_HEADER = 'x-dsh-voice-sample-rate'

/** Longest text one speak request accepts, in characters. */
export const MAX_SPEAK_CHARS = 2000
/** Largest audio body the transcribe route accepts, in bytes. */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024

/**
 * `unconfigured`: no provider key. `invalid`: malformed request.
 * `upstream`: the provider refused or failed. `unreachable`: the provider could not be reached.
 */
export type VoiceFailureCode = 'unconfigured' | 'invalid' | 'upstream' | 'unreachable'

export interface VoiceFailure {
  readonly ok: false
  readonly code: VoiceFailureCode
  readonly error: string
}

/** Runtime settings, stored in the settings file and edited on the settings page. */
export interface VoiceSettings {
  readonly transcriptionModel: string
  readonly speechModel: string
  /** Voice of the speech model. */
  readonly voice: string
  /** ISO 639-1 transcription hint; empty lets the model detect the language. */
  readonly language: string
  /** Silence that ends an utterance, in milliseconds. */
  readonly endSilenceMs: number
}

export const MIN_END_SILENCE_MS = 300
export const MAX_END_SILENCE_MS = 2000

export interface VoiceStatus {
  readonly ok: true
  /** Whether a provider key resolves. */
  readonly configured: boolean
  /** Credential reference the key is read from. */
  readonly credential: string
  readonly settings: VoiceSettings
}

/** Response of the settings route. */
export interface VoiceSettingsResponse {
  readonly ok: true
  readonly settings: VoiceSettings
}

export interface VoiceModel {
  readonly id: string
  /** Display name; the id when the provider gives none. */
  readonly name: string
}

export interface VoiceSpeechModel extends VoiceModel {
  /** Voices the model accepts; empty when the provider lists none. */
  readonly voices: readonly string[]
}

/** Models the provider offers. */
export interface VoiceModels {
  readonly transcription: readonly VoiceModel[]
  readonly speech: readonly VoiceSpeechModel[]
}

/** Response of the models route. */
export interface VoiceModelsResponse extends VoiceModels {
  readonly ok: true
}

export interface VoiceTranscript {
  readonly ok: true
  /** Recognized text; empty when the audio holds no speech. */
  readonly text: string
}
