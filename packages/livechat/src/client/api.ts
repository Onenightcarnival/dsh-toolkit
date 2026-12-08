/** Client of the dsh-livechat host routes. */
import {
  LIVE_QWEN_KEY_API, LIVE_QWEN_SDP_API, LIVE_PRESET_API, LIVE_SETTINGS_API, LIVE_STATUS_API, LIVE_TOKEN_API, LIVE_TRANSCRIPT_API,
  type QwenAnswer, type LiveFailure, type LiveSettings, type LiveSettingsResponse, type LiveStatus,
  type LiveToken, type LiveTranscriptResponse, type TranscriptEntry,
} from '../protocol.ts'

export interface LiveApi {
  /** Provider readiness and the settings. */
  status(): Promise<LiveStatus>
  /** Ticket of one connection. */
  token(): Promise<LiveToken>
  qwenAnswer(this: void, sdp: string, signal: AbortSignal): Promise<QwenAnswer>
  saveQwenKey(key: string): Promise<void>
  /** Store settings fields; omitted fields keep their value. */
  saveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings>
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
}
