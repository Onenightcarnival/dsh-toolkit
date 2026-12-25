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
/** Same-origin WebSocket relay for Qwen-Audio-Live calls; the first frame is a {@link LiveCallRequest}. */
export const LIVE_QWEN_LIVE_SOCKET_API = '/api/dsh-livechat/qwen-live/socket'
export const QWEN_LIVE_MODEL = 'qwen-audio-3.1-live'
/** Backend models the settings page offers for Qwen-Audio-Live delegation; the first is the default. */
export const QWEN_LIVE_BACKENDS = ['qwen3.8-flash', 'qwen4-max'] as const
/** `POST` a WebRTC offer for an OpenAI Realtime call. */
export const LIVE_GPT_SDP_API = '/api/dsh-livechat/gpt/sdp'
/** `POST` a WebRTC offer, and the memory of the session, for an OpenAI GPT-Live call. */
export const LIVE_GPT_LIVE_SDP_API = '/api/dsh-livechat/gpt-live/sdp'
/** `POST` a WebRTC offer, and the memory of the session or the name of a running call, for a Gemini Live Duplex call. */
export const LIVE_GEMINI_DUPLEX_SDP_API = '/api/dsh-livechat/gemini-duplex/sdp'
/** `PUT` a replacement API key into the host's configured Google credential reference. */
export const LIVE_GEMINI_KEY_API = '/api/dsh-livechat/gemini/key'
/** `PUT` a replacement API key into the host's configured OpenAI credential reference. */
export const LIVE_GPT_KEY_API = '/api/dsh-livechat/gpt/key'
export const LIVE_DOUBAO_KEY_API = '/api/dsh-livechat/doubao/key'
export const LIVE_SCREEN_SOCKET_API = '/api/dsh-livechat/screen/socket'
/** Same-origin WebSocket of one task on the user's computer: {@link ComputerMessage} frames in, the first one the goal, {@link ComputerEvent} frames out. Closing it stops the task. */
export const LIVE_COMPUTER_SOCKET_API = '/api/dsh-livechat/computer/socket'
export const LIVE_DOUBAO_SOCKET_API = '/api/dsh-livechat/doubao/socket'
export const DOUBAO_MODEL = 'Doubao-Seed-Realtime-1.0'
export const GPT_LIVE_MODEL = 'gpt-live-1.2'
/** Model that looks at the screen and chooses the actions of a task on the computer. */
export const COMPUTER_MODEL = 'gpt-6.1-terra'
/** Backend models the settings page offers for GPT-Live delegation; the first is the default. */
export const GPT_LIVE_BACKENDS = ['gpt-6-luna', 'gpt-6-sol', 'gpt-6.3-astra'] as const
export const GEMINI_DUPLEX_MODEL = 'gemini-live-duplex-1'
export type VoiceProvider = 'gemini' | 'geminiduplex' | 'qwen' | 'qwenlive' | 'gpt' | 'gptlive' | 'doubao'
/** Voice providers that take the user's screen. */
export type ScreenProvider = Extract<VoiceProvider, 'doubao' | 'gptlive' | 'geminiduplex'>
/** Pictures a second of a shared screen the services prescribe: a faster one is dropped. GPT-Live names no rate, so it has a setting. */
const PRESCRIBED_FRAME_RATES: Partial<Record<VoiceProvider, number>> = { doubao: 2, geminiduplex: 1 }
/** Highest frame rate the settings accept. */
export const MAX_FRAME_RATE = 30
/** Frame rates the settings page offers. */
export const FRAME_RATES = [1, 2, 5, 10, 15, 20, MAX_FRAME_RATE] as const
export type InteractionMode = 'turn' | 'duplex'
export type QwenRegion = 'cn-beijing' | 'ap-southeast-1'

/** `GET`: the settings. `PUT` settings fields: the stored settings. */
export const LIVE_SETTINGS_API = '/api/dsh-livechat/settings'
/** `GET ?session=<id>`: the stored voice record of one session. `POST` `{ session, entries }`: append entries. `DELETE ?session=<id>`: remove it. */
export const LIVE_TRANSCRIPT_API = '/api/dsh-livechat/transcript'

/**
 * `GET ?session=<id>&after=<seq>&wait=<ms>`: the session's work and its events after `seq`, held up to `wait` ms until one exists.
 * `POST` `{ session, action, instruction?, by? }`: a {@link WorkCommand}; `by` is `voice` (default) or `screen`.
 */
export const LIVE_WORK_API = '/api/dsh-livechat/work'

/** Prefix of the request id of every input the voice assistant hands to a session; marks its messages in the conversation. */
export const REQUEST_PREFIX = 'dsh-livechat:'

/** How a message of the voice assistant came to open a turn: handed over, queued behind running work, or in place of cancelled work. */
export type OpeningAction = 'start' | 'next' | 'replace'

/**
 * Request id of a message that opens a turn. The id is stored with the conversation and carries the message's mark.
 * @param action - how the message came to open the turn.
 * @param unique - unique part of the id.
 * @returns the request id.
 */
export function openingRequest(action: OpeningAction, unique: string): string {
  return `${REQUEST_PREFIX}${action === 'start' ? '' : `${action}:`}${unique}`
}

/**
 * How the message under a request id came to open its turn.
 * @param request - request id that starts with {@link REQUEST_PREFIX}.
 * @returns the action the id names, `start` when it names none.
 */
export function openingAction(request: string): OpeningAction {
  const name = request.slice(REQUEST_PREFIX.length).split(':', 1)[0]
  return name === 'next' || name === 'replace' ? name : 'start'
}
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
  /** Model Studio model that takes the work Qwen-Audio-Live delegates and calls the task functions. */
  readonly qwenLiveBackend: string
  /** Qwen-Audio-Live voice name. */
  readonly qwenLiveVoice: string
  /** OpenAI Realtime model id. */
  readonly gptModel: string
  /** OpenAI Realtime voice name. */
  readonly gptVoice: string
  /** OpenAI model that takes the work GPT-Live delegates and calls the task functions. */
  readonly gptLiveBackend: string
  /** GPT-Live voice name. */
  readonly gptLiveVoice: string
  /** Most pictures of a shared screen captured and sent to GPT-Live a second, from 1 to {@link MAX_FRAME_RATE}. */
  readonly gptLiveFrameRate: number
  /** GPT-Live may operate the user's computer. */
  readonly gptLiveComputer: boolean
  /** Gemini Live model code, without the `models/` prefix. */
  readonly model: string
  /** Prebuilt voice name. */
  readonly voice: string
  /** Prebuilt voice name of Gemini Live Duplex. */
  readonly geminiDuplexVoice: string
  /** System instruction appended to the built-in one; empty for none. */
  readonly instructions: string
  /** A call starts with the session's earlier voice record. */
  readonly restoreMemory: boolean
}

export const DEFAULT_SETTINGS: LiveSettings = {
  provider: 'gemini', model: 'gemini-live-1', voice: 'Kore', geminiDuplexVoice: 'Fola', instructions: '',
  doubaoMode: 'duplex',
  doubaoVoice: 'zh_female_vv_jupiter_bigtts',
  qwenWorkspace: '', qwenRegion: 'cn-beijing', qwenVoice: 'longanlingxin',
  qwenLiveBackend: QWEN_LIVE_BACKENDS[0], qwenLiveVoice: 'zhixia',
  gptModel: 'gpt-realtime-2.1', gptVoice: 'marin',
  gptLiveBackend: GPT_LIVE_BACKENDS[0], gptLiveVoice: 'marin', gptLiveFrameRate: 2, gptLiveComputer: false,
  restoreMemory: true,
}

/** Doubao offers both modes and keeps its preference when another provider is selected; every other provider has one. */
export function interactionMode(settings: LiveSettings): InteractionMode {
  if (settings.provider === 'doubao') return settings.doubaoMode
  return settings.provider === 'gptlive' || settings.provider === 'geminiduplex' || settings.provider === 'qwenlive' ? 'duplex' : 'turn'
}

/** Whether calls of a provider carry audio over WebRTC media tracks instead of PCM frames. */
export function overWebRtc(provider: VoiceProvider): boolean {
  return provider === 'gpt' || provider === 'gptlive' || provider === 'geminiduplex'
}

/** Whether calls of a provider take the user's screen. */
export function takesScreen(provider: VoiceProvider): provider is ScreenProvider {
  return provider === 'doubao' || provider === 'gptlive' || provider === 'geminiduplex'
}

/** Whether the service of a provider prescribes the frame rate of a shared screen. */
export function prescribesFrameRate(provider: VoiceProvider): boolean {
  return PRESCRIBED_FRAME_RATES[provider] !== undefined
}

/** Most pictures of a shared screen a call captures and sends a second. */
export function screenFrameRate(settings: LiveSettings): number {
  return PRESCRIBED_FRAME_RATES[settings.provider] ?? settings.gptLiveFrameRate
}

/** One turn of a conversation handed to the model as its memory; `note` holds workspace notes, when asked for apart. */
export interface MemoryTurn {
  readonly role: 'user' | 'model' | 'note'
  readonly text: string
}

/** Most turns the memory of a call request holds, and most characters of all of them. */
const MAX_MEMORY_TURNS = 100
const MAX_MEMORY_TEXT = 12_000
/** Largest call request: the SDP offer and the memory. */
export const MAX_MEMORY_BODY_BYTES = 256 * 1024

/**
 * The memory of a call request.
 * @param value - `memory` of the request body.
 * @returns its turns; empty when it is absent, malformed or over the limits: a call opens without memory rather than not at all.
 */
export function memoryInput(value: unknown): MemoryTurn[] {
  if (!Array.isArray(value) || value.length > MAX_MEMORY_TURNS) return []
  const turns = value.map((turn: unknown): MemoryTurn | undefined => {
    const { role, text } = (typeof turn === 'object' && turn !== null ? turn : {}) as Record<string, unknown>
    return (role === 'user' || role === 'model' || role === 'note') && typeof text === 'string' && text !== '' ? { role, text } : undefined
  })
  const valid = turns.filter(turn => turn !== undefined)
  return valid.length === turns.length && valid.reduce((total, turn) => total + turn.text.length, 0) <= MAX_MEMORY_TEXT ? valid : []
}

/** First frame of a Qwen-Audio-Live call: the memory the session opens with. */
export interface LiveCallRequest {
  readonly type: 'call'
  readonly memory: readonly MemoryTurn[]
}

/** The answer to a WebRTC offer. */
export interface SdpAnswer {
  readonly ok: true
  readonly sdp: string
  /** Name of the session, for a later connection to the same call. */
  readonly call?: string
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
  /** Whether the host can operate this computer. */
  readonly computer: boolean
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
  /** Request id of the conversation message to show for the command: the one that opens its turn, or for `add` the one that began the work. */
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
 * `queued`: an instruction waits for the current work to end or to stop.
 * `waiting`, `resumed`: an on-screen request opened or closed. `stopping`: a stop was requested.
 * `done`, `failed`, `stopped`: the work ended. `stuck`: the stop was not confirmed; its text is the instruction that was dropped with it.
 */
export type WorkEventKind = 'started' | 'merged' | 'queued' | 'typed' | 'progress' | 'waiting' | 'resumed' | 'stopping' | 'done' | 'failed' | 'stopped' | 'stuck'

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
  /** Instructions of the voice assistant that wait for the current work to end or to stop, in order; absent for none. */
  readonly next?: readonly string[]
  /** `seq` of the latest event; 0 before the first. */
  readonly seq: number
}

/** An action of the voice record: an {@link OpeningAction}, an instruction added to work, or a stop. */
export type WorkAction = OpeningAction | 'add' | 'stop'

/**
 * How an instruction meets running work. `add`: joins it. `next`: runs after it as work of its own. `replace`: runs in its place once it has stopped.
 * With nothing running each of them begins new work.
 */
export type SendMode = 'add' | 'next' | 'replace'

/** A command over the work: hand it an instruction, or cancel it and confirm. */
export type WorkCommand = SendMode | 'stop'

/**
 * `started`: new work began. `merged`: the instruction joined running work. `queued`: it runs after the current work.
 * `replacing`: it runs once a stop under way is confirmed. `none`: there was nothing to stop. `stopping`: the stop is under way.
 * `stuck`: the work could not be stopped and takes nothing.
 */
export type WorkOutcome = 'started' | 'merged' | 'queued' | 'replacing' | 'none' | 'stopping' | 'stuck'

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

export const SEND_TASK = 'send_task'
export const STOP_TASK = 'stop_task'
export const TASK_STATUS = 'task_status'
export const USE_COMPUTER = 'use_computer'
export const STOP_COMPUTER = 'stop_computer'

/** What the user says to a task on the computer: its goal, an addition, or the answer to its question. */
export interface ComputerMessage {
  readonly text: string
  /** The user allowed or refused the step the task asked about. */
  readonly approval?: 'yes' | 'no'
}

/**
 * `step`: an action is carried out, or the model remarks something. `ask`: the task waits for the user's answer.
 * `done`, `failed`, `stopped`: the task ended; `stopped` when the user pressed Esc.
 */
export interface ComputerEvent {
  readonly type: 'step' | 'ask' | 'done' | 'failed' | 'stopped'
  readonly text: string
  /** Kind of the action of a `step`. */
  readonly action?: string
}
