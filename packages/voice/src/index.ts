/**
 * Host: speech routes that proxy the provider's transcription and synthesis
 * endpoints with the key from the credential service, and the settings and
 * model catalog routes of the settings page.
 * Client: voice mode on the conversation input and the settings page, in ./client.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { errorMessage, isLoopbackRequest, readJsonBody, writeJson } from './http.ts'
import { ModelCatalog } from './models.ts'
import { SpeechError, synthesize, transcribe, type SpeechSettings } from './openrouter.ts'
import {
  MAX_AUDIO_BYTES, MAX_SPEAK_CHARS, SAMPLE_RATE_HEADER, VOICE_MODELS_API, VOICE_SETTINGS_API, VOICE_SPEAK_API, VOICE_STATUS_API,
  VOICE_TRANSCRIBE_API,
  type VoiceFailure, type VoiceFailureCode, type VoiceModelsResponse, type VoiceSettings, type VoiceSettingsResponse, type VoiceStatus,
  type VoiceTranscript,
} from './protocol.ts'
import { normalizeSettings, SettingsError, SettingsStore } from './settings.ts'

/** Stable cordis plugin name. */
export const name = 'voice'

/** Services required before the routes mount; the key resolves through the credential service when present. */
export const inject = ['webServer']

/** Plugin config (composition entry): deployment defaults; the settings page overrides the model, voice, language and silence fields in `settings.json`. */
export interface Config {
  /** Master switch. Default true. */
  enabled?: boolean
  /** Credential reference holding the provider key. Default `OPENROUTER_API_KEY`. */
  apiKeyEnv?: string
  /** Provider API root. Default `https://openrouter.ai/api/v1`. */
  baseURL?: string
  /** Data directory holding settings.json. Default `$DSH_HOME/voice`. */
  dataDir?: string
  /** Initial transcription model. Default `qwen/qwen3-asr-1.7b`. */
  transcriptionModel?: string
  /** Initial speech model. Default `bytedance-seed/seed-tts-3-0`. */
  speechModel?: string
  /** Initial voice of the speech model. */
  voice?: string
  /** Initial ISO 639-1 transcription language hint. Default: detected by the model. */
  language?: string
  /** Initial silence that ends an utterance, in milliseconds. Default 700. */
  endSilenceMs?: number
}

const DEFAULT_CREDENTIAL = 'OPENROUTER_API_KEY'
const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1'
const DEFAULT_SETTINGS: VoiceSettings = {
  transcriptionModel: 'qwen/qwen3-asr-1.7b',
  speechModel: 'bytedance-seed/seed-tts-3-0',
  voice: 'multi_female_wenrouzhishijieshuonv_v3_uranus_bigtts',
  language: '',
  endSilenceMs: 700,
}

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

export const apply = mountOnce('dsh-voice', applyImpl)

/** A refused request: HTTP status, failure code and reason. */
class RouteError extends Error {
  readonly status: number
  readonly code: VoiceFailureCode

  constructor(status: number, code: VoiceFailureCode, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

interface CredentialsLike {
  resolve(ref: string): Promise<{ value: string } | undefined>
}

interface Services {
  get(name: 'connection'): { requestRejection?: (req: IncomingMessage) => number | undefined } | undefined
  get(name: 'credentials'): CredentialsLike | undefined
}

/**
 * Read a request body up to a byte limit.
 * @param req - request.
 * @param maxBytes - limit; a larger body destroys the request.
 * @returns the body, or null when it exceeds the limit.
 */
async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > maxBytes) {
      req.destroy()
      return null
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

/** Resolves when the response accepts more data or its connection closes. */
async function drained(res: ServerResponse): Promise<void> {
  await new Promise<void>((resolve) => {
    res.once('drain', resolve)
    res.once('close', resolve)
  })
}

function toRouteError(error: unknown): RouteError {
  if (error instanceof RouteError) return error
  if (error instanceof SettingsError) return new RouteError(400, 'invalid', error.message)
  if (error instanceof SpeechError) {
    return error.status === undefined ? new RouteError(502, 'unreachable', error.message) : new RouteError(502, 'upstream', error.message)
  }
  return new RouteError(500, 'upstream', errorMessage(error))
}

/** Settings of the composition entry over the built-in defaults; invalid entry values fall back to the built-in ones. */
function initialSettings(config: Config | undefined): VoiceSettings {
  try {
    return normalizeSettings({
      transcriptionModel: config?.transcriptionModel,
      speechModel: config?.speechModel,
      voice: config?.voice,
      language: config?.language,
      endSilenceMs: config?.endSilenceMs,
    }, DEFAULT_SETTINGS)
  } catch {
    return DEFAULT_SETTINGS
  }
}

function applyImpl(ctx: Context, config?: Config): void {
  if (config?.enabled === false) return
  const services = ctx as unknown as Services
  const credential = config?.apiKeyEnv ?? DEFAULT_CREDENTIAL
  const baseURL = (config?.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const store = new SettingsStore(join(config?.dataDir ?? dshHomePath('voice'), 'settings.json'), initialSettings(config))
  const catalog = new ModelCatalog(fetch, baseURL)

  /** Provider request settings from the stored settings. */
  const speechSettings = (overrides: { speechModel?: string; voice?: string } = {}): SpeechSettings => {
    const stored = store.get()
    return {
      baseURL,
      transcriptionModel: stored.transcriptionModel,
      speechModel: overrides.speechModel ?? stored.speechModel,
      voice: overrides.voice ?? stored.voice,
      ...(stored.language === '' ? {} : { language: stored.language }),
    }
  }

  /** Provider key, or undefined while the reference resolves to nothing. */
  const resolveKey = async (): Promise<string | undefined> => {
    const resolved = await services.get('credentials')?.resolve(credential).catch(() => undefined)
    return resolved?.value ?? process.env[credential]
  }

  const requireKey = async (): Promise<string> => {
    const key = await resolveKey()
    if (key === undefined || key === '') throw new RouteError(503, 'unconfigured', `credential ${credential} is not set`)
    return key
  }

  /** Trust fence: loopback, browser session and method. */
  const guard = (req: IncomingMessage, ...methods: Array<'GET' | 'POST' | 'PUT'>): void => {
    if (!isLoopbackRequest(req)) throw new RouteError(403, 'invalid', 'forbidden: loopback-only')
    let status: number | undefined
    try { status = services.get('connection')?.requestRejection?.(req) } catch { status = undefined }
    if (status !== undefined) throw new RouteError(status, 'invalid', status === 401 ? 'unauthorized: browser session required' : 'forbidden')
    if (!methods.includes(req.method as 'GET')) throw new RouteError(405, 'invalid', `method not allowed: ${String(req.method)}`)
  }

  /** Abort signal that fires when the client connection closes before the response ends. */
  const abortOnClose = (res: ServerResponse): AbortSignal => {
    const controller = new AbortController()
    res.on('close', () => { if (!res.writableEnded) controller.abort() })
    return controller.signal
  }

  const route = (path: string, label: string, run: (req: IncomingMessage, res: ServerResponse) => Promise<void>): void => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        try {
          await run(req, res)
        } catch (error) {
          if (res.headersSent) {
            res.destroy()
            return
          }
          const failure = toRouteError(error)
          writeJson(res, failure.status, { ok: false, code: failure.code, error: failure.message } satisfies VoiceFailure)
        }
      },
    }), `dsh-voice: ${label} route`)
  }

  route(VOICE_STATUS_API, 'status', async (req, res) => {
    guard(req, 'GET')
    const key = await resolveKey()
    writeJson(res, 200, { ok: true, configured: key !== undefined && key !== '', credential, settings: store.get() } satisfies VoiceStatus)
  })

  route(VOICE_SETTINGS_API, 'settings', async (req, res) => {
    guard(req, 'GET', 'PUT')
    const settings = req.method === 'PUT' ? store.save(await readJsonBody(req)) : store.get()
    writeJson(res, 200, { ok: true, settings } satisfies VoiceSettingsResponse)
  })

  route(VOICE_MODELS_API, 'models', async (req, res) => {
    guard(req, 'GET')
    writeJson(res, 200, { ok: true, ...await catalog.get() } satisfies VoiceModelsResponse)
  })

  route(VOICE_TRANSCRIBE_API, 'transcribe', async (req, res) => {
    guard(req, 'POST')
    const audio = await readBody(req, MAX_AUDIO_BYTES)
    if (audio === null || audio.length === 0) throw new RouteError(400, 'invalid', 'audio body is empty or exceeds the size limit')
    const text = await transcribe(fetch, await requireKey(), speechSettings(), audio, abortOnClose(res))
    writeJson(res, 200, { ok: true, text } satisfies VoiceTranscript)
  })

  route(VOICE_SPEAK_API, 'speak', async (req, res) => {
    guard(req, 'POST')
    const body = await readJsonBody(req)
    const text = body?.text
    if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_SPEAK_CHARS) {
      throw new RouteError(400, 'invalid', `text must be 1 to ${String(MAX_SPEAK_CHARS)} characters`)
    }
    const preview = normalizeSettings({ speechModel: body?.speechModel, voice: body?.voice }, store.get())
    const signal = abortOnClose(res)
    const stream = await synthesize(fetch, await requireKey(), speechSettings(preview), text, signal)
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store',
      [SAMPLE_RATE_HEADER]: String(stream.sampleRate),
    })
    const reader = stream.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!res.write(value)) await drained(res)
      }
      res.end()
    } catch {
      res.destroy()
    }
  })
}
