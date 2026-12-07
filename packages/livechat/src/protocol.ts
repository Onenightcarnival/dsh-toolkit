/** Wire contract between the dsh-livechat client and its host routes. */

/** `GET`: provider readiness, the settings and the preset id. */
export const LIVE_STATUS_API = '/api/dsh-livechat/status'
/** `POST`: a short-lived provider token, the socket URL and the setup message of one call. */
export const LIVE_TOKEN_API = '/api/dsh-livechat/token'
/** `GET`: the settings. `PUT` settings fields: the stored settings. */
export const LIVE_SETTINGS_API = '/api/dsh-livechat/settings'
/** `GET ?session=<id>`: the stored transcript of one session. `POST` `{ session, entries }`: append entries. `DELETE ?session=<id>`: remove it. */
export const LIVE_TRANSCRIPT_API = '/api/dsh-livechat/transcript'

/** `POST` `{ session, instruction }`: start a task. `GET ?id=<id>&wait=<ms>`: its state, held until it settles or the wait elapses. `DELETE ?id=<id>`: cancel it. */
export const LIVE_TASK_API = '/api/dsh-livechat/task'
/** `GET`: the configured chat models a task can run on. */
export const LIVE_MODELS_API = '/api/dsh-livechat/models'
/** `PUT` `{ name, description }`: the preset's display copy in the interface language. */
export const LIVE_PRESET_API = '/api/dsh-livechat/preset'

/** Agent preset id that marks a session as a live chat. */
export const LIVE_PRESET_ID = 'livechat'

/** Longest system instruction the settings accept, in characters. */
export const MAX_INSTRUCTIONS_CHARS = 8000
/** Transcript entries one append accepts and one read returns. */
export const MAX_TRANSCRIPT_BATCH = 200
export const MAX_TRANSCRIPT_READ = 1000
/** Longest task instruction, in characters. */
export const MAX_TASK_INSTRUCTION = 8000
/** Longest hold of one task read, in milliseconds. */
export const MAX_TASK_WAIT_MS = 25_000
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
  /** Live model code, without the `models/` prefix. */
  readonly model: string
  /** Prebuilt voice name. */
  readonly voice: string
  /** System instruction appended to the built-in one; empty for none. */
  readonly instructions: string
  /** Provider route of the model tasks run on; empty with `taskModel` to keep the session's model. */
  readonly taskProvider: string
  /** Model tasks run on, within `taskProvider`. */
  readonly taskModel: string
}

export interface LiveStatus {
  readonly ok: true
  /** Whether a provider key resolves. */
  readonly configured: boolean
  /** Credential references the key is read from, in lookup order. */
  readonly credentials: readonly string[]
  /** Whether the live model can hand tasks to the session's agent. */
  readonly tasks: boolean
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

/** `running`: the agent works. `done`: it finished. `failed`: it stopped with an error. `cancelled`: its turn was cancelled. */
export type LiveTaskState = 'running' | 'done' | 'failed' | 'cancelled'

/** One task handed to the session's agent. */
export interface LiveTask {
  readonly id: string
  readonly session: string
  readonly instruction: string
  readonly state: LiveTaskState
  /** Latest assistant text of the task's turn, at most 6000 characters; the result once done. */
  readonly output: string
  /** Failure reason; present when `failed`. */
  readonly error?: string
  readonly startedAt: number
  readonly endedAt?: number
}

export interface LiveTaskResponse {
  readonly ok: true
  readonly task: LiveTask
}

export interface LiveModelGroup {
  /** Provider route id. */
  readonly id: string
  readonly name: string
  readonly models: ReadonlyArray<{ readonly id: string; readonly name: string }>
}

export interface LiveModelsResponse {
  readonly ok: true
  /** Model a session runs on when none is selected. */
  readonly default: { readonly provider: string; readonly model: string }
  readonly groups: readonly LiveModelGroup[]
}
