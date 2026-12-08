/** Wire contract between the dsh-livechat client and its host routes. */

/** `GET`: provider readiness, the settings and the preset id. */
export const LIVE_STATUS_API = '/api/dsh-livechat/status'
/** `POST`: a short-lived provider token, the socket URL and the setup message of one call. */
export const LIVE_TOKEN_API = '/api/dsh-livechat/token'
/** `POST` a WebRTC offer for a Qwen call. */
export const LIVE_QWEN_SDP_API = '/api/dsh-livechat/qwen/sdp'
/** `PUT` a replacement API key into the host's configured Bailian credential reference. */
export const LIVE_QWEN_KEY_API = '/api/dsh-livechat/qwen/key'
export const QWEN_MODEL = 'qwen3.8-omni-flash-realtime'
export type VoiceProvider = 'gemini' | 'qwen'
export type QwenRegion = 'cn-beijing' | 'ap-southeast-1'

/** `GET`: the settings. `PUT` settings fields: the stored settings. */
export const LIVE_SETTINGS_API = '/api/dsh-livechat/settings'
/** `GET ?session=<id>`: the stored transcript of one session. `POST` `{ session, entries }`: append entries. `DELETE ?session=<id>`: remove it. */
export const LIVE_TRANSCRIPT_API = '/api/dsh-livechat/transcript'

/** `PUT` `{ name, description }`: the preset's display copy in the interface language. */
export const LIVE_PRESET_API = '/api/dsh-livechat/preset'

/** Agent preset id that marks a session as a live chat. */
export const LIVE_PRESET_ID = 'livechat'

/** Longest system instruction the settings accept, in characters. */
export const MAX_INSTRUCTIONS_CHARS = 8000
/** Transcript entries one append accepts and one read returns. */
export const MAX_TRANSCRIPT_BATCH = 200
export const MAX_TRANSCRIPT_READ = 1000
/** Longest text of one transcript entry, in characters. */
export const MAX_TRANSCRIPT_TEXT = 20_000

/**
 * `unconfigured`: no provider key. `invalid`: malformed request.
 * `upstream`: the provider refused or failed. `unreachable`: the provider could not be reached.
 */
export type LiveFailureCode = 'unconfigured' | 'invalid' | 'upstream' | 'unreachable'

export interface LiveFailure {
  readonly ok: false
  readonly code: LiveFailureCode
  readonly error: string
}

/** Runtime settings, stored in the settings file and edited on the settings page. */
export interface LiveSettings {
  readonly provider: VoiceProvider
  readonly qwenWorkspace: string
  readonly qwenRegion: QwenRegion
  readonly qwenVoice: string
  /** Gemini Live model code, without the `models/` prefix. */
  readonly model: string
  /** Prebuilt voice name. */
  readonly voice: string
  /** System instruction appended to the built-in one; empty for none. */
  readonly instructions: string
}

export const DEFAULT_SETTINGS: LiveSettings = {
  provider: 'gemini', model: 'gemini-4-live', voice: 'Kore', instructions: '',
  qwenWorkspace: '', qwenRegion: 'cn-beijing', qwenVoice: 'longanlingxin',
}

export interface QwenAnswer {
  readonly ok: true
  readonly sdp: string
  readonly setup: Record<string, unknown>
}

export interface LiveStatus {
  readonly ok: true
  /** Whether a provider key resolves. */
  readonly configured: boolean
  /** Credential references the key is read from, in lookup order. */
  readonly credentials: readonly string[]
  readonly providers: Record<VoiceProvider, { configured: boolean; credentials: readonly string[] }>
  readonly settings: LiveSettings
}

export interface LiveSettingsResponse {
  readonly ok: true
  readonly settings: LiveSettings
}

/** Everything the browser needs to open one call. */
export interface LiveToken {
  readonly ok: true
  /** WebSocket URL carrying the short-lived token. */
  readonly url: string
  /** First message of the socket: `{ setup: … }`, without a resumption handle. */
  readonly setup: Record<string, unknown>
  /** Unix milliseconds after which the token no longer opens or carries a connection. */
  readonly expiresAt: number
}

/** One utterance of a live chat. */
export interface TranscriptEntry {
  readonly role: 'user' | 'model'
  readonly text: string
  /** Unix milliseconds of the utterance's first text. */
  readonly time: number
  /** The model was cut off while saying this. */
  readonly interrupted?: true
}

export interface LiveTranscriptResponse {
  readonly ok: true
  readonly entries: readonly TranscriptEntry[]
}
