/** Wire contract between the dsh-livechat client and its host routes. */

/** `GET`: provider readiness and the settings. */
export const LIVE_STATUS_API = '/api/dsh-livechat/status'
/** `POST`: a short-lived provider token, the socket URL and the setup message of one call. */
export const LIVE_TOKEN_API = '/api/dsh-livechat/token'
/** Same-origin WebSocket relay for a Qwen call. */
export const LIVE_QWEN_SOCKET_API = '/api/dsh-livechat/qwen/socket'
/** `PUT` a replacement API key into the host's configured Bailian credential reference. */
export const LIVE_QWEN_KEY_API = '/api/dsh-livechat/qwen/key'
export const QWEN_MODEL = 'qwen3.8-omni-flash-realtime'
/** `POST` a WebRTC offer for an OpenAI Realtime call. */
export const LIVE_GPT_SDP_API = '/api/dsh-livechat/gpt/sdp'
/** `PUT` a replacement API key into the host's configured OpenAI credential reference. */
export const LIVE_GPT_KEY_API = '/api/dsh-livechat/gpt/key'
export const LIVE_DOUBAO_KEY_API = '/api/dsh-livechat/doubao/key'
export const LIVE_SCREEN_SOCKET_API = '/api/dsh-livechat/screen/socket'
export const LIVE_DOUBAO_SOCKET_API = '/api/dsh-livechat/doubao/socket'
export const DOUBAO_MODEL = 'Doubao-Seed-Realtime-1.0'
export type VoiceProvider = 'gemini' | 'qwen' | 'gpt' | 'doubao'
export type InteractionMode = 'turn' | 'duplex'
export type QwenRegion = 'cn-beijing' | 'ap-southeast-1'

/** `GET`: the settings. `PUT` settings fields: the stored settings. */
export const LIVE_SETTINGS_API = '/api/dsh-livechat/settings'
/** `GET ?session=<id>`: the stored voice record of one session. `POST` `{ session, entries }`: append entries. `DELETE ?session=<id>`: remove it. */
export const LIVE_TRANSCRIPT_API = '/api/dsh-livechat/transcript'

/**
 * `GET ?session=<id>&after=<seq>&wait=<ms>`: the session's work and its events after `seq`, held up to `wait` ms until one exists.
 * `POST` `{ session, action, instruction?, by? }`: start, extend or stop the work; `by` is `voice` (default) or `screen`.
 */
export const LIVE_WORK_API = '/api/dsh-livechat/work'

/** Prefix of the request id of every input the voice assistant hands to a session; marks its messages in the conversation. */
export const REQUEST_PREFIX = 'dsh-livechat:'
/**
 * Leading text of an instruction the voice assistant adds to a running turn. The conversation shows it as a mark:
 * a message that joins a turn has no other place for one.
 */
export const ADDED_MARK = '[voice assistant] '

/** Longest system instruction the settings accept, in characters. */
export const MAX_INSTRUCTIONS_CHARS = 8000
/** Transcript entries one append accepts and one read returns. */
export const MAX_TRANSCRIPT_BATCH = 200
export const MAX_TRANSCRIPT_READ = 1000
/** Longest text of one transcript entry, in characters. */
export const MAX_TRANSCRIPT_TEXT = 20_000
/** Longest task instruction, in characters. */
export const MAX_WORK_INSTRUCTION = 8000
/** Longest held work read, in milliseconds. */
export const MAX_WORK_WAIT_MS = 25_000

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
  readonly doubaoMode: InteractionMode
  readonly doubaoVoice: string
  readonly qwenVoice: string
  /** OpenAI Realtime model id. */
  readonly gptModel: string
  /** OpenAI Realtime voice name. */
  readonly gptVoice: string
  /** Gemini Live model code, without the `models/` prefix. */
  readonly model: string
  /** Prebuilt voice name. */
  readonly voice: string
  /** System instruction appended to the built-in one; empty for none. */
  readonly instructions: string
  /** A call starts with the session's earlier voice record. */
  readonly restoreMemory: boolean
}

export const DEFAULT_SETTINGS: LiveSettings = {
  provider: 'gemini', model: 'gemini-4-live', voice: 'Kore', instructions: '',
  doubaoMode: 'duplex',
  doubaoVoice: 'zh_female_vv_jupiter_bigtts',
  qwenWorkspace: '', qwenRegion: 'cn-beijing', qwenVoice: 'longanlingxin',
  gptModel: 'gpt-realtime-2.1', gptVoice: 'marin',
  restoreMemory: true,
}

/** The Doubao preference persists when another provider is selected. */
export function interactionMode(settings: LiveSettings): InteractionMode {
  return settings.provider === 'doubao' ? settings.doubaoMode : 'turn'
}

export interface GptAnswer {
  readonly ok: true
  readonly sdp: string
}

export interface LiveStatus {
  readonly ok: true
  /** Whether a provider key resolves. */
  readonly configured: boolean
  /** Credential references the key is read from, in lookup order. */
  readonly credentials: readonly string[]
  readonly providers: Record<VoiceProvider, { configured: boolean; credentials: readonly string[] }>
  /** Whether sessions take tasks in this composition. */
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

/** One utterance of a call. */
export interface TranscriptEntry {
  readonly role: 'user' | 'model'
  readonly text: string
  /** Unix milliseconds of the utterance's first text. */
  readonly time: number
  /** The model was cut off while saying this. */
  readonly interrupted?: true
}

/** A command the voice assistant gave the session. */
export interface ActionEntry {
  readonly kind: 'action'
  readonly id: string
  readonly action: WorkAction
  /** The instruction; empty for a stop. */
  readonly text: string
  readonly time: number
  /** Request id of the conversation message to show for the command: the one that began the work. */
  readonly request?: string
}

/**
 * A change of the session's work the voice assistant was told of.
 * `typed`: the user sent the agent a message on screen. `waiting`: the agent waits for an on-screen response.
 * `done`, `failed`, `stopped`: the work ended. `stuck`: a stop was not confirmed.
 */
export type NoticeKind = 'typed' | 'waiting' | 'done' | 'failed' | 'stopped' | 'stuck'

export interface NoticeEntry {
  readonly kind: 'notice'
  readonly id: string
  readonly event: NoticeKind
  /** What the user typed, the result or the failure reason, by event; may be empty. */
  readonly text: string
  readonly time: number
  /** Request id of the conversation message that began that work, when the voice assistant sent it. */
  readonly request?: string
}

/** A call began or ended. */
export interface CallEntry {
  readonly kind: 'call'
  readonly event: 'start' | 'end'
  readonly time: number
  /** Entries of the earlier record handed to the model when the call began. */
  readonly restored?: number
}

/** One entry of a session's voice record: an utterance, a command, a notice or a call boundary. */
export type RecordEntry = TranscriptEntry | ActionEntry | NoticeEntry | CallEntry

export interface LiveTranscriptResponse {
  readonly ok: true
  readonly entries: readonly RecordEntry[]
}

/**
 * What the session's agent is doing, read from the session itself.
 * `idle`: nothing runs or is queued. `running`: a turn runs or is queued. `waiting`: the turn waits for an approval or an answer on screen.
 * `stopping`: a stop was requested and is not yet confirmed. `stuck`: the stop was not confirmed in time; a turn or a background job still runs.
 */
export type WorkPhase = 'idle' | 'running' | 'waiting' | 'stopping' | 'stuck'

/**
 * `started`, `merged`: an instruction of the voice assistant entered the session, or work began on screen.
 * `typed`: the user sent the agent a message on screen. `progress`: the agent said or did something.
 * `waiting`, `resumed`: an on-screen request opened or closed. `stopping`: a stop was requested.
 * `done`, `failed`, `stopped`: the work ended. `stuck`: the stop was not confirmed.
 */
export type WorkEventKind = 'started' | 'merged' | 'typed' | 'progress' | 'waiting' | 'resumed' | 'stopping' | 'done' | 'failed' | 'stopped' | 'stuck'

/** Who a piece of work or a stop comes from: the voice assistant, or the user on screen. */
export type WorkOrigin = 'voice' | 'screen'

export interface WorkEvent {
  /** Position in the session's event sequence, from 1. */
  readonly seq: number
  readonly kind: WorkEventKind
  /** Unix milliseconds. */
  readonly time: number
  /** Instruction, typed message, progress text, result or failure reason, by kind. */
  readonly text?: string
  /** The voice assistant tells the user; absent for a change it only takes note of. */
  readonly speak?: true
  /** Record entry the event added to the session's voice record. */
  readonly entry?: ActionEntry | NoticeEntry
}

export interface WorkSnapshot {
  readonly phase: WorkPhase
  /** Instructions of the current or latest work, in order; empty when it began without a message. */
  readonly instruction: string
  /** Who the current or latest work comes from; work both sides gave instructions to counts as the voice assistant's. */
  readonly origin: WorkOrigin
  /** Latest progress text of the current work. */
  readonly progress: string
  /** How the latest work ended; absent while one runs and before the first. */
  readonly result?: { readonly kind: 'done' | 'failed' | 'stopped'; readonly text: string; readonly time: number }
  /** Background jobs of the session that had not settled at the latest state read. */
  readonly jobs: number
  /** `seq` of the latest event; 0 before the first. */
  readonly seq: number
}

/** `start`: begin, or merge into running work. `add`: extend running work only. `stop`: cancel and confirm. */
export type WorkAction = 'start' | 'add' | 'stop'

/**
 * `started`: new work began. `merged`: the instruction joined running work. `none`: nothing was running.
 * `stopping`: the stop is under way, or one is and nothing else is accepted. `stuck`: the work could not be stopped and takes nothing.
 */
export type WorkOutcome = 'started' | 'merged' | 'none' | 'stopping' | 'stuck'

export interface LiveWorkResponse {
  readonly ok: true
  readonly work: WorkSnapshot
  /** Events after the requested `seq`, oldest first. */
  readonly events: readonly WorkEvent[]
  /** Set on `POST`. */
  readonly outcome?: WorkOutcome
}

/** A function call of the live model. */
export interface LiveFunctionCall {
  readonly id: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
}

export const START_TASK = 'start_task'
export const ADD_TO_TASK = 'add_to_task'
export const STOP_TASK = 'stop_task'
export const TASK_STATUS = 'task_status'
