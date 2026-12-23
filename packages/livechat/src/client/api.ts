import {
  LIVE_DOUBAO_KEY_API, LIVE_GPT_KEY_API, LIVE_GPT_LIVE_SDP_API, LIVE_GPT_SDP_API, LIVE_QWEN_KEY_API, LIVE_SETTINGS_API, LIVE_STATUS_API, LIVE_TOKEN_API,
  LIVE_TRANSCRIPT_API, LIVE_WORK_API,
  type GptAnswer, type LiveFailure, type LiveSettings, type LiveSettingsResponse, type LiveStatus,
  type LiveToken, type LiveTranscriptResponse, type LiveWorkResponse, type MemoryTurn, type RecordEntry, type VoiceProvider, type WorkCommand, type WorkOrigin,
} from '../protocol.ts'

export interface LiveApi {
  status(): Promise<LiveStatus>
  token(): Promise<LiveToken>
  saveKey(provider: Exclude<VoiceProvider, 'gemini'>, key: string): Promise<void>
  /** The SDP answer of an OpenAI Realtime call. */
  gptAnswer(this: void, sdp: string, signal: AbortSignal): Promise<string>
  /** The SDP answer of an OpenAI GPT-Live call that opens with `memory`. */
  gptLiveAnswer(this: void, sdp: string, signal: AbortSignal, memory: readonly MemoryTurn[]): Promise<string>
  saveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings>
  transcript(session: string): Promise<readonly RecordEntry[]>
  clearTranscript(session: string): Promise<void>
  appendTranscript(session: string, entries: readonly RecordEntry[]): Promise<void>
  /** A session's work and its events after `after`, held up to `waitMs` until one exists. */
  work(session: string, after: number, waitMs: number, signal: AbortSignal): Promise<LiveWorkResponse>
  /** Hand a session an instruction or stop its work, as the voice assistant or as the user on screen. */
  command(session: string, action: WorkCommand, by: WorkOrigin, instruction?: string): Promise<LiveWorkResponse>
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
  saveKey: async (provider, key) => {
    const routes = { doubao: LIVE_DOUBAO_KEY_API, qwen: LIVE_QWEN_KEY_API, gpt: LIVE_GPT_KEY_API, gptlive: LIVE_GPT_KEY_API }
    await request<{ ok: true }>(routes[provider], { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ key }) })
  },
  gptAnswer: async (sdp, signal) => {
    const body = await request<GptAnswer>(LIVE_GPT_SDP_API, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ sdp }), signal })
    return body.sdp
  },
  gptLiveAnswer: async (sdp, signal, memory) => {
    const body = await request<GptAnswer>(LIVE_GPT_LIVE_SDP_API, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ sdp, memory }), signal })
    return body.sdp
  },
  saveSettings: async (patch) => {
    const body = await request<LiveSettingsResponse>(LIVE_SETTINGS_API, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch) })
    return body.settings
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
  command: async (session, action, by, instruction) => await request<LiveWorkResponse>(
    LIVE_WORK_API, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ session, action, by, ...(instruction === undefined ? {} : { instruction }) }) },
  ),
}
