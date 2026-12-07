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
  LIVE_MODELS_API, LIVE_PRESET_API, LIVE_PRESET_ID, LIVE_SETTINGS_API, LIVE_STATUS_API, LIVE_TASK_API, LIVE_TOKEN_API, LIVE_TRANSCRIPT_API,
  MAX_TASK_INSTRUCTION, MAX_TASK_WAIT_MS,
  type LiveFailure, type LiveFailureCode, type LiveModelsResponse, type LiveSettings, type LiveSettingsResponse, type LiveStatus,
  type LiveTaskResponse, type LiveToken, type LiveTranscriptResponse,
} from './protocol.ts'
import { normalizeSettings, SettingsError, SettingsStore } from './settings.ts'
import { TaskError, TaskRunner, type TaskEvent } from './tasks.ts'
import { TranscriptError, TranscriptStore } from './transcripts.ts'

/** Stable cordis plugin name. */
export const name = 'livechat'

/** Services required before the routes mount; the key resolves through the credential service and the preset registers when its registry is present. */
export const inject = ['webServer']

/** Plugin config (composition entry): deployment defaults; the settings page overrides the model, voice and instructions in `settings.json`. */
export interface Config {
  /** Master switch. Default true. */
  enabled?: boolean
  /** Credential reference holding the provider key. Default: `GOOGLE_API_KEY`, then `GEMINI_API_KEY`. */
  apiKeyEnv?: string
  /** Provider API root. Default `https://generativelanguage.googleapis.com`. */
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
  /** Agent preset whose tools the live chat agent takes for tasks; `false` turns tasks off. Default `standard`. */
  toolsPreset?: string | false
  /** Initial provider route and model of tasks. Default: the session's model. */
  taskProvider?: string
  taskModel?: string
}

const DEFAULT_CREDENTIALS = ['GOOGLE_API_KEY', 'GEMINI_API_KEY'] as const
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const DEFAULT_SETTINGS: LiveSettings = { model: 'gemini-4-live', voice: 'Kore', instructions: '', taskProvider: '', taskModel: '' }
const DEFAULT_TOOLS_PRESET = 'standard'
/** Interval and count of the checks for the tools preset after start. */
const TOOLS_PRESET_POLL_MS = 500
const TOOLS_PRESET_POLLS = 60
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
  get(name: 'credentials'): { resolve(ref: string): Promise<{ value: string } | undefined> } | undefined
}

/** The agent preset registry surface this plugin uses. */
interface PresetRegistry {
  register(definition: { id: string; name: string; description: string; order: number; plugins: readonly unknown[] }): Promise<() => Promise<void>>
  /** Registered definitions by preset id: the registry's own record, read to take another preset's plugin rows. */
  readonly definitions?: ReadonlyMap<string, { readonly config: { readonly plugins: readonly unknown[] }; readonly context: { readonly agentPresets?: PresetRegistry } }>
}

/** The session controller surface this plugin uses. */
interface SessionController {
  prompt(request: { requestId: string; sessionId: string; mode: 'queue'; content: Array<{ type: 'text'; text: string }> }, signal: AbortSignal): Promise<unknown>
  cancel(request: { sessionId: string }): unknown
  /** The session's live agent, resumed when cold. */
  resolveAgent(sessionId: string): Promise<{ agent?: { model: { select(selection: { provider: string; model: string }): void } }; error?: { message?: string } }>
  modelCatalog(): Promise<{
    default: { provider: string; model: string }
    groups: ReadonlyArray<{ id: string; name: string; models: ReadonlyArray<{ id: string; name: string }> }>
  }>
}

function toRouteError(error: unknown): RouteError {
  if (error instanceof RouteError) return error
  if (error instanceof SettingsError || error instanceof TranscriptError || error instanceof PresetCopyError) return new RouteError(400, 'invalid', error.message)
  if (error instanceof TaskError) return new RouteError(error.reason === 'busy' ? 409 : error.reason === 'unknown' ? 404 : 503, 'invalid', error.message)
  if (error instanceof GeminiError) {
    return error.status === undefined ? new RouteError(502, 'unreachable', error.message) : new RouteError(502, 'upstream', error.message)
  }
  return new RouteError(500, 'upstream', errorMessage(error))
}

/** Settings of the composition entry over the built-in defaults; invalid entry values fall back to the built-in ones. */
function initialSettings(config: Config | undefined): LiveSettings {
  try {
    return normalizeSettings({
      model: config?.model,
      voice: config?.voice,
      instructions: config?.instructions,
      taskProvider: config?.taskProvider,
      taskModel: config?.taskModel,
    }, DEFAULT_SETTINGS)
  } catch {
    return DEFAULT_SETTINGS
  }
}

function applyImpl(ctx: Context, config?: Config): void {
  if (config?.enabled === false) return
  const services = ctx as unknown as Services
  const credentials = config?.apiKeyEnv === undefined ? [...DEFAULT_CREDENTIALS] : [config.apiKeyEnv]
  const baseURL = (config?.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const dataDir = config?.dataDir ?? dshHomePath('livechat')
  const store = new SettingsStore(join(dataDir, 'settings.json'), initialSettings(config))
  const transcripts = new TranscriptStore(join(dataDir, 'transcripts'))

  // The preset is registered again whenever its copy or its plugin rows change; registrations run one after another.
  const copyFile = join(dataDir, 'preset.json')
  const toolsPreset = config?.toolsPreset ?? DEFAULT_TOOLS_PRESET
  let copy: PresetCopy = readCopy(copyFile) ?? defaultCopy(Intl.DateTimeFormat().resolvedOptions().locale)
  let registry: PresetRegistry | undefined
  /** Plugin rows of the tools preset and the registry bound to that preset's context, which resolves the rows as declared. */
  let tools: { readonly plugins: readonly unknown[]; readonly registry: PresetRegistry } | undefined
  let registered: Promise<(() => Promise<void>) | undefined> = Promise.resolve(undefined)
  const registerPreset = (): void => {
    registered = registered.then(async (dispose) => {
      await dispose?.()
      if (registry === undefined) return undefined
      try {
        return await (tools?.registry ?? registry).register({
          id: LIVE_PRESET_ID,
          name: config?.presetName ?? copy.name,
          description: copy.description,
          order: config?.presetOrder ?? DEFAULT_PRESET_ORDER,
          plugins: tools?.plugins ?? [],
        })
      } catch (error) {
        ctx.logger.warn(`livechat: agent preset not registered: ${errorMessage(error)}`)
        return undefined
      }
    })
  }
  ctx.inject(['agentPresets'], (scope) => {
    const current = (scope as unknown as { agentPresets: PresetRegistry }).agentPresets
    registry = current
    registerPreset()
    // The tools preset registers on its own schedule: look for it until it appears, then register with its rows.
    let polls = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const adopt = (): void => {
      timer = undefined
      const source = toolsPreset === false ? undefined : current.definitions?.get(toolsPreset)
      if (source !== undefined && source.config.plugins.length > 0) {
        tools = { plugins: source.config.plugins, registry: source.context.agentPresets ?? current }
        registerPreset()
        return
      }
      polls += 1
      if (toolsPreset !== false && polls < TOOLS_PRESET_POLLS) timer = setTimeout(adopt, TOOLS_PRESET_POLL_MS)
      else if (toolsPreset !== false) ctx.logger.warn(`livechat: agent preset "${toolsPreset}" not found; tasks are off`)
    }
    adopt()
    scope.effect(() => () => {
      if (timer !== undefined) clearTimeout(timer)
      registry = undefined
      tools = undefined
      registerPreset()
    }, 'dsh-livechat: agent preset')
  })

  // Tasks run as queued prompts of the live chat session and are followed through its events.
  let controller: SessionController | undefined
  const runner = new TaskRunner({
    prompt: async (sessionId, requestId, text) => {
      if (controller === undefined) throw new TaskError('unavailable', 'the session controller is not available')
      await controller.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
    },
    cancel: (sessionId) => { controller?.cancel({ sessionId }) },
    // The model is selected on the session's agent alone: the controller's own selection also saves it as the default of new sessions.
    selectModel: async (sessionId, model) => {
      const resolved = await controller?.resolveAgent(sessionId)
      if (resolved?.agent === undefined) throw new TaskError('unavailable', resolved?.error?.message ?? 'the session agent is not available')
      resolved.agent.model.select(model)
    },
    now: () => Date.now(),
  })
  ctx.inject(['sessionController'], (scope) => {
    controller = (scope as unknown as { sessionController: SessionController }).sessionController
    const events = scope as unknown as { on(name: 'session/event', listener: (session: { id: string }, event: TaskEvent) => void): () => void }
    scope.effect(() => events.on('session/event', (session, event) => { runner.onEvent(session.id, event) }), 'dsh-livechat: task events')
    scope.effect(() => () => { controller = undefined }, 'dsh-livechat: session controller')
  })
  const tasksAvailable = (): boolean => tools !== undefined && controller !== undefined

  /** Provider key from the first credential reference that resolves. */
  const resolveKey = async (): Promise<string | undefined> => {
    for (const reference of credentials) {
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
    try { status = services.get('connection')?.requestRejection?.(req) } catch { status = undefined }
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
    return { ok: true, configured: await resolveKey() !== undefined, credentials, tasks: tasksAvailable(), settings: store.get() }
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
    const key = await resolveKey()
    if (key === undefined) throw new RouteError(503, 'unconfigured', `credential ${credentials.join(' / ')} is not set`)
    const created = await createToken(fetch, baseURL, key, Date.now())
    return { ok: true, url: socketURL(baseURL, created.token), setup: setupMessage(store.get(), tasksAvailable()), expiresAt: created.expiresAt }
  })

  route(LIVE_MODELS_API, 'models', async (req): Promise<LiveModelsResponse> => {
    guard(req, 'GET')
    if (controller === undefined) throw new TaskError('unavailable', 'the session controller is not available')
    const catalog = await controller.modelCatalog()
    return {
      ok: true,
      default: { provider: catalog.default.provider, model: catalog.default.model },
      groups: catalog.groups.map(group => ({ id: group.id, name: group.name, models: group.models.map(model => ({ id: model.id, name: model.name })) })),
    }
  })

  route(LIVE_TASK_API, 'task', async (req): Promise<LiveTaskResponse> => {
    guard(req, 'GET', 'POST', 'DELETE')
    const query = new URL(req.url ?? '', 'http://localhost').searchParams
    if (req.method === 'DELETE') return { ok: true, task: runner.cancel(query.get('id')) }
    if (req.method === 'GET') {
      const wait = Math.min(Math.max(Number(query.get('wait')) || 0, 0), MAX_TASK_WAIT_MS)
      const task = await runner.wait(query.get('id'), wait, (ms, wake) => {
        const timer = setTimeout(wake, ms)
        return () => { clearTimeout(timer) }
      })
      return { ok: true, task }
    }
    if (!tasksAvailable()) throw new TaskError('unavailable', 'tasks are not available in this composition')
    const body = await readJsonBody(req)
    const session = body?.session
    const instruction = body?.instruction
    if (typeof session !== 'string' || session === '' || session.length > 200) throw new RouteError(400, 'invalid', 'session must be a session id')
    if (typeof instruction !== 'string' || instruction.trim() === '' || instruction.length > MAX_TASK_INSTRUCTION) {
      throw new RouteError(400, 'invalid', `instruction must be 1 to ${String(MAX_TASK_INSTRUCTION)} characters`)
    }
    const { taskProvider, taskModel } = store.get()
    const model = taskProvider === '' ? undefined : { provider: taskProvider, model: taskModel }
    return { ok: true, task: await runner.start(session, instruction.trim(), model) }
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
