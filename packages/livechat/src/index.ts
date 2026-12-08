/**
 * Host: the live chat agent preset, the token route that opens a call with
 * the key from the credential service, and the settings and transcript routes.
 * Client: the call controls of live chat sessions and the settings page, in ./client.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { createToken, GeminiError, setupMessage, socketURL } from './gemini.ts'
import { errorMessage, isLoopbackRequest, readJsonBody, writeJson } from './http.ts'
import { defaultCopy, normalizeCopy, PresetCopyError, readCopy, writeCopy, type PresetCopy } from './preset.ts'
import {
  DEFAULT_SETTINGS, LIVE_QWEN_KEY_API, LIVE_QWEN_SDP_API, LIVE_PRESET_API, LIVE_PRESET_ID, LIVE_SETTINGS_API, LIVE_STATUS_API, LIVE_TOKEN_API, LIVE_TRANSCRIPT_API,
  type QwenAnswer, type LiveFailure, type LiveFailureCode, type LiveSettings, type LiveSettingsResponse, type LiveStatus,
  type LiveToken, type LiveTranscriptResponse,
} from './protocol.ts'
import { qwenAnswer, QwenError } from './qwen.ts'
import { normalizeSettings, SettingsError, SettingsStore } from './settings.ts'
import { TranscriptError, TranscriptStore } from './transcripts.ts'

/** Stable cordis plugin name. */
export const name = 'livechat'

/** Services required before the routes mount; the key resolves through the credential service and the preset registers when its registry is present. */
export const inject = ['webServer']

/** Plugin config (composition entry): deployment defaults; the settings page overrides the model, voice and instructions in `settings.json`. */
export interface Config {
  /** Master switch. Default true. */
  enabled?: boolean
  /** Gemini credential reference. Default: `GOOGLE_API_KEY`, then `GEMINI_API_KEY`. */
  apiKeyEnv?: string
  /** Bailian credential reference. Default `DASHSCOPE_API_KEY`. */
  qwenApiKeyEnv?: string
  provider?: LiveSettings['provider']
  /** Bailian workspace ID for the selected region. */
  qwenWorkspace?: string
  qwenRegion?: LiveSettings['qwenRegion']
  qwenVoice?: string
  /** Gemini API root. Default `https://generativelanguage.googleapis.com`. */
  baseURL?: string
  /** Data directory holding settings.json and transcripts. Default `$DSH_HOME/livechat`. */
  dataDir?: string
  /** Initial live model. Default `gemini-4-live`. */
  model?: string
  /** Initial prebuilt voice. Default `Kore`. */
  voice?: string
  /** Initial system instruction appended to the built-in one. */
  instructions?: string
  /** Fixed name of the agent preset in the mode selector. Default: follows the interface language. */
  presetName?: string
  /** Position of the agent preset in the mode selector. Default 5. */
  presetOrder?: number
}

const DEFAULT_CREDENTIALS = ['GOOGLE_API_KEY', 'GEMINI_API_KEY'] as const
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const DEFAULT_PRESET_ORDER = 5
/** Request body limit of the transcript route. */
const MAX_TRANSCRIPT_BODY_BYTES = 2 * 1024 * 1024

const MOUNTED = Symbol.for('dsh-web.mounted-plugins')

/** One active registration per package and process; disposal releases the slot. */
// oxlint-disable-next-line typescript/no-explicit-any -- Generic callable constraint; `unknown[]` rejects functions with typed parameters.
function mountOnce<T extends (...args: any[]) => unknown>(packageName: string, fn: T): T {
  return ((...args: unknown[]) => {
    const registry = globalThis as { [MOUNTED]?: Set<string> }
    const mounted = (registry[MOUNTED] ??= new Set())
    if (mounted.has(packageName)) return
    mounted.add(packageName)
    const ctx = args[0] as { effect?: (effect: () => unknown) => unknown } | undefined
    ctx?.effect?.(() => () => { mounted.delete(packageName) })
    return fn(...args)
  }) as T
}

export const apply = mountOnce('dsh-livechat', applyImpl)

/** A refused request: HTTP status, failure code and reason. */
class RouteError extends Error {
  readonly status: number
  readonly code: LiveFailureCode

  constructor(status: number, code: LiveFailureCode, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

interface Services {
  get(name: 'connection'): { requestRejection?: (req: IncomingMessage) => number | undefined } | undefined
  get(name: 'credentials'): {
    resolve(ref: string): Promise<{ value: string } | undefined>
    set(ref: string, value: string): Promise<void>
  } | undefined
}

/** The agent preset registry surface this plugin uses. */
interface PresetRegistry {
  register(definition: { id: string; name: string; description: string; order: number; plugins: readonly unknown[] }): Promise<() => Promise<void>>
}

function toRouteError(error: unknown): RouteError {
  if (error instanceof RouteError) return error
  if (error instanceof SettingsError || error instanceof TranscriptError || error instanceof PresetCopyError) return new RouteError(400, 'invalid', error.message)
  if (error instanceof GeminiError || error instanceof QwenError) {
    return error.status === undefined ? new RouteError(502, 'unreachable', error.message) : new RouteError(502, 'upstream', error.message)
  }
  return new RouteError(500, 'upstream', errorMessage(error))
}

/** Settings of the composition entry over the built-in defaults; invalid entry values fall back to the built-in ones. */
function initialSettings(config: Config | undefined): LiveSettings {
  try {
    return normalizeSettings({
      provider: config?.provider,
      qwenWorkspace: config?.qwenWorkspace,
      qwenRegion: config?.qwenRegion,
      qwenVoice: config?.qwenVoice,
      model: config?.model,
      voice: config?.voice,
      instructions: config?.instructions,
    }, DEFAULT_SETTINGS)
  } catch {
    return DEFAULT_SETTINGS
  }
}

function applyImpl(ctx: Context, config?: Config): void {
  if (config?.enabled === false) return
  const services = ctx as unknown as Services
  const qwenCredential = config?.qwenApiKeyEnv ?? 'DASHSCOPE_API_KEY'
  const qwenCredentials = [qwenCredential]
  const credentials = config?.apiKeyEnv === undefined ? [...DEFAULT_CREDENTIALS] : [config.apiKeyEnv]
  const baseURL = (config?.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const dataDir = config?.dataDir ?? dshHomePath('livechat')
  const store = new SettingsStore(join(dataDir, 'settings.json'), initialSettings(config))
  const transcripts = new TranscriptStore(join(dataDir, 'transcripts'))

  // The preset is registered again whenever its display text changes; registrations run one after another.
  const copyFile = join(dataDir, 'preset.json')
  let copy: PresetCopy = readCopy(copyFile) ?? defaultCopy(Intl.DateTimeFormat().resolvedOptions().locale)
  let registry: PresetRegistry | undefined
  let registered: Promise<(() => Promise<void>) | undefined> = Promise.resolve(undefined)
  const registerPreset = (): void => {
    registered = registered.then(async (dispose) => {
      await dispose?.()
      if (registry === undefined) return undefined
      try {
        return await registry.register({
          id: LIVE_PRESET_ID,
          name: config?.presetName ?? copy.name,
          description: copy.description,
          order: config?.presetOrder ?? DEFAULT_PRESET_ORDER,
          plugins: [],
        })
      } catch (error) {
        ctx.logger.warn(`livechat: agent preset not registered: ${errorMessage(error)}`)
        return undefined
      }
    })
  }
  ctx.inject(['agentPresets'], (scope) => {
    registry = (scope as unknown as { agentPresets: PresetRegistry }).agentPresets
    registerPreset()
    scope.effect(() => () => {
      registry = undefined
      registerPreset()
    }, 'dsh-livechat: agent preset')
  })

  /** Provider key from the first credential reference that resolves. */
  const resolveKey = async (references: readonly string[]): Promise<string | undefined> => {
    for (const reference of references) {
      const resolved = await services.get('credentials')?.resolve(reference).catch(() => undefined)
      const value = resolved?.value ?? process.env[reference]
      if (value !== undefined && value !== '') return value
    }
    return undefined
  }

  /** Trust fence: loopback, browser session and method. */
  const guard = (req: IncomingMessage, ...methods: Array<'GET' | 'POST' | 'PUT' | 'DELETE'>): void => {
    if (!isLoopbackRequest(req)) throw new RouteError(403, 'invalid', 'forbidden: loopback-only')
    let status: number | undefined
    try { status = services.get('connection')?.requestRejection?.(req) } catch { status = 403 }
    if (status !== undefined) throw new RouteError(status, 'invalid', status === 401 ? 'unauthorized: browser session required' : 'forbidden')
    if (!methods.includes(req.method as 'GET')) throw new RouteError(405, 'invalid', `method not allowed: ${String(req.method)}`)
  }

  const route = (path: string, label: string, run: (req: IncomingMessage) => Promise<unknown>): void => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        try {
          writeJson(res, 200, await run(req))
        } catch (error) {
          const failure = toRouteError(error)
          writeJson(res, failure.status, { ok: false, code: failure.code, error: failure.message } satisfies LiveFailure)
        }
      },
    }), `dsh-livechat: ${label} route`)
  }

  route(LIVE_STATUS_API, 'status', async (req): Promise<LiveStatus> => {
    guard(req, 'GET')
    const settings = store.get()
    const [gemini, qwen] = await Promise.all([resolveKey(credentials), resolveKey(qwenCredentials)])
    const providers = {
      gemini: { configured: gemini !== undefined, credentials },
      qwen: { configured: qwen !== undefined, credentials: qwenCredentials },
    }
    return { ok: true, ...providers[settings.provider], providers, settings }
  })

  route(LIVE_SETTINGS_API, 'settings', async (req): Promise<LiveSettingsResponse> => {
    guard(req, 'GET', 'PUT')
    return { ok: true, settings: req.method === 'PUT' ? store.save(await readJsonBody(req)) : store.get() }
  })

  route(LIVE_PRESET_API, 'preset', async (req): Promise<{ ok: true }> => {
    guard(req, 'PUT')
    const next = normalizeCopy(await readJsonBody(req))
    if (next.name !== copy.name || next.description !== copy.description) {
      copy = next
      writeCopy(copyFile, copy)
      registerPreset()
    }
    return { ok: true }
  })

  route(LIVE_TOKEN_API, 'token', async (req): Promise<LiveToken> => {
    guard(req, 'POST')
    const settings = store.get()
    if (settings.provider !== 'gemini') throw new RouteError(409, 'invalid', 'Gemini Live is not selected')
    const key = await resolveKey(credentials)
    if (key === undefined) throw new RouteError(503, 'unconfigured', `credential ${credentials.join(' / ')} is not set`)
    const created = await createToken(fetch, baseURL, key, Date.now())
    return { ok: true, url: socketURL(baseURL, created.token), setup: setupMessage(settings), expiresAt: created.expiresAt }
  })

  route(LIVE_QWEN_KEY_API, 'qwen key', async (req): Promise<{ ok: true }> => {
    guard(req, 'PUT')
    const value = (await readJsonBody(req))?.key
    const key = typeof value === 'string' ? value.trim() : ''
    if (!/^[!-~]{1,4096}$/.test(key)) throw new RouteError(400, 'invalid', 'invalid Bailian API key')
    const provider = services.get('credentials')
    if (!provider) throw new RouteError(503, 'unconfigured', 'host credential service unavailable')
    try {
      await provider.set(qwenCredential, key)
    } catch {
      throw new RouteError(500, 'upstream', 'could not write the Bailian API key to the host credential store')
    }
    return { ok: true }
  })

  route(LIVE_QWEN_SDP_API, 'qwen sdp', async (req): Promise<QwenAnswer> => {
    guard(req, 'POST')
    const settings = store.get()
    if (settings.provider !== 'qwen') throw new RouteError(409, 'invalid', 'Qwen is not selected')
    const offer = (await readJsonBody(req))?.sdp
    if (typeof offer !== 'string' || !offer.startsWith('v=0')) throw new RouteError(400, 'invalid', 'invalid SDP offer')
    const key = await resolveKey(qwenCredentials)
    if (key === undefined) throw new RouteError(503, 'unconfigured', `credential ${qwenCredentials.join(' / ')} is not set`)
    return await qwenAnswer(fetch, key, settings, offer)
  })

  route(LIVE_TRANSCRIPT_API, 'transcript', async (req): Promise<LiveTranscriptResponse> => {
    guard(req, 'GET', 'POST', 'DELETE')
    const session = new URL(req.url ?? '', 'http://localhost').searchParams.get('session')
    if (req.method === 'GET') return { ok: true, entries: transcripts.read(session) }
    if (req.method === 'DELETE') {
      transcripts.clear(session)
      return { ok: true, entries: [] }
    }
    const body = await readJsonBody(req, MAX_TRANSCRIPT_BODY_BYTES)
    transcripts.append(body?.session, body?.entries)
    return { ok: true, entries: [] }
  })
}
