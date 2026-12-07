/** Client of the dsh-livechat host routes. */
import {
  LIVE_MODELS_API, LIVE_PRESET_API, LIVE_SETTINGS_API, LIVE_STATUS_API, LIVE_TASK_API, LIVE_TOKEN_API, LIVE_TRANSCRIPT_API,
  type LiveFailure, type LiveModelsResponse, type LiveSettings, type LiveSettingsResponse, type LiveStatus, type LiveTask,
  type LiveTaskResponse, type LiveToken, type LiveTranscriptResponse, type TranscriptEntry,
} from '../protocol.ts'

export interface LiveApi {
  /** Provider readiness and the settings. */
  status(): Promise<LiveStatus>
  /** Ticket of one connection. */
  token(): Promise<LiveToken>
  /** Store settings fields; omitted fields keep their value. */
  saveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings>
  /** Configured chat models a task can run on. */
  models(): Promise<LiveModelsResponse>
  /** Hand a task to the session's agent. */
  startTask(session: string, instruction: string): Promise<LiveTask>
  /** Read a task, holding the request up to `waitMs` while it runs. */
  readTask(id: string, waitMs: number): Promise<LiveTask>
  /** Cancel a running task. */
  cancelTask(id: string): Promise<LiveTask>
  /** Report the preset's display copy in the interface language. */
  presetCopy(name: string, description: string): Promise<void>
  /** Stored transcript of one session. */
  transcript(session: string): Promise<readonly TranscriptEntry[]>
  /** Remove one session's stored transcript. */
  clearTranscript(session: string): Promise<void>
  /** Append entries to one session's transcript. */
  appendTranscript(session: string, entries: readonly TranscriptEntry[]): Promise<void>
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
  const body = await response.json().catch(() => null) as Success | LiveFailure | null
  if (body === null) throw new Error(`HTTP ${String(response.status)}`)
  if (!body.ok) throw new Error(body.error)
  return body
}

const JSON_HEADERS = { 'content-type': 'application/json' }

export const liveApi: LiveApi = {
  status: async () => await request<LiveStatus>(LIVE_STATUS_API),
  token: async () => await request<LiveToken>(LIVE_TOKEN_API, { method: 'POST' }),
  saveSettings: async (patch) => {
    const body = await request<LiveSettingsResponse>(LIVE_SETTINGS_API, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch) })
    return body.settings
  },
  models: async () => await request<LiveModelsResponse>(LIVE_MODELS_API),
  startTask: async (session, instruction) => {
    const body = await request<LiveTaskResponse>(LIVE_TASK_API, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ session, instruction }) })
    return body.task
  },
  readTask: async (id, waitMs) => {
    const body = await request<LiveTaskResponse>(`${LIVE_TASK_API}?id=${encodeURIComponent(id)}&wait=${String(waitMs)}`)
    return body.task
  },
  cancelTask: async (id) => {
    const body = await request<LiveTaskResponse>(`${LIVE_TASK_API}?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    return body.task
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
}
