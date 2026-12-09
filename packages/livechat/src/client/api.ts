import {
  LIVE_MODELS_API, LIVE_QWEN_KEY_API, LIVE_QWEN_SDP_API, LIVE_PRESET_API, LIVE_SETTINGS_API, LIVE_STATUS_API, LIVE_TOKEN_API, LIVE_TRANSCRIPT_API, LIVE_WORK_API,
  type QwenAnswer, type LiveFailure, type LiveModelsResponse, type LiveSettings, type LiveSettingsResponse, type LiveStatus,
  type LiveToken, type LiveTranscriptResponse, type LiveWorkResponse, type TranscriptEntry, type WorkAction,
} from '../protocol.ts'

export interface LiveApi {
  status(): Promise<LiveStatus>
  token(): Promise<LiveToken>
  qwenAnswer(this: void, sdp: string, signal: AbortSignal): Promise<QwenAnswer>
  saveQwenKey(key: string): Promise<void>
  saveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings>
  presetCopy(name: string, description: string): Promise<void>
  transcript(session: string): Promise<readonly TranscriptEntry[]>
  clearTranscript(session: string): Promise<void>
  appendTranscript(session: string, entries: readonly TranscriptEntry[]): Promise<void>
  /** A session's work and its events after `after`, held up to `waitMs` until one exists. */
  work(session: string, after: number, waitMs: number, signal: AbortSignal): Promise<LiveWorkResponse>
  /** Start, extend or stop a session's work. */
  command(session: string, action: WorkAction, instruction?: string): Promise<LiveWorkResponse>
  /** Models a task can run on. */
  models(): Promise<LiveModelsResponse>
}

async function request<Success extends { ok: true }>(route: string, init: RequestInit = {}): Promise<Success> {
  const response = await fetch(route, { credentials: 'same-origin', ...init })
  const body = await response.json().catch(() => null) as Success | LiveFailure | null
  const path = route.split('?')[0] ?? route
  const localError = `DSH HTTP ${String(response.status)} (${path})`
  if (body === null) throw new Error(localError)
  if (response.status === 403) throw new Error(body.ok === false && body.error ? `${localError} · ${body.error}` : localError)
  if (!body.ok) throw new Error(body.error)
  return body
}

const JSON_HEADERS = { 'content-type': 'application/json' }

export const liveApi: LiveApi = {
  status: async () => await request<LiveStatus>(LIVE_STATUS_API),
  token: async () => await request<LiveToken>(LIVE_TOKEN_API, { method: 'POST' }),
  qwenAnswer: async (sdp, signal) => await request<QwenAnswer>(LIVE_QWEN_SDP_API, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ sdp }), signal }),
  saveQwenKey: async (key) => {
    await request<{ ok: true }>(LIVE_QWEN_KEY_API, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ key }) })
  },
  saveSettings: async (patch) => {
    const body = await request<LiveSettingsResponse>(LIVE_SETTINGS_API, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch) })
    return body.settings
  },
  presetCopy: async (name, description) => {
    await request<{ ok: true }>(LIVE_PRESET_API, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ name, description }) })
  },
  transcript: async (session) => {
    const body = await request<LiveTranscriptResponse>(`${LIVE_TRANSCRIPT_API}?session=${encodeURIComponent(session)}`)
    return body.entries
  },
  clearTranscript: async (session) => {
    await request<LiveTranscriptResponse>(`${LIVE_TRANSCRIPT_API}?session=${encodeURIComponent(session)}`, { method: 'DELETE' })
  },
  appendTranscript: async (session, entries) => {
    await request<LiveTranscriptResponse>(LIVE_TRANSCRIPT_API, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ session, entries }) })
  },
  work: async (session, after, waitMs, signal) => await request<LiveWorkResponse>(
    `${LIVE_WORK_API}?session=${encodeURIComponent(session)}&after=${String(after)}&wait=${String(waitMs)}`, { signal },
  ),
  command: async (session, action, instruction) => await request<LiveWorkResponse>(
    LIVE_WORK_API, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ session, action, ...(instruction === undefined ? {} : { instruction }) }) },
  ),
  models: async () => await request<LiveModelsResponse>(LIVE_MODELS_API),
}
