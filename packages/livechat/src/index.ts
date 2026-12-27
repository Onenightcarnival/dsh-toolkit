/**
 * Host: the token route that opens a call with the key from the credential
 * service, the work of the sessions a voice assistant is open for, and the
 * settings and voice record routes.
 * Client: the voice assistant page of the right sidebar, its entry points and the settings page, in ./client.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { WebSocket, WebSocketServer } from 'ws'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { DOUBAO_URL, doubaoSetup } from './doubao.ts'
import { createToken, GeminiError, setupMessage, socketURL } from './gemini.ts'
import { duplexAnswer, duplexSession } from './gemini-duplex.ts'
import { errorMessage, isLoopbackRequest, readJsonBody, writeJson } from './http.ts'
import { gptLiveAnswer, gptLiveSession, OpenAIError, realtimeAnswer, realtimeSession } from './openai.ts'
import {
  COMPUTER_MODEL, DEFAULT_SETTINGS, LIVE_COMPUTER_SOCKET_API, LIVE_DOUBAO_KEY_API, LIVE_DOUBAO_SOCKET_API, LIVE_GEMINI_DUPLEX_SDP_API, LIVE_GEMINI_KEY_API, LIVE_GPT_KEY_API, LIVE_GPT_LIVE_SDP_API, LIVE_GPT_SDP_API, LIVE_QWEN_KEY_API, LIVE_QWEN_LIVE_SOCKET_API, LIVE_QWEN_SOCKET_API, LIVE_SCREEN_SOCKET_API, LIVE_SETTINGS_API, LIVE_STATUS_API,
  LIVE_TOKEN_API, LIVE_TRANSCRIPT_API, LIVE_WORK_API, MAX_MEMORY_BODY_BYTES, MAX_WORK_INSTRUCTION, MAX_WORK_WAIT_MS, memoryInput, openingRequest, screenFrameRate, takesScreen,
  type ComputerMessage, type LiveFailure, type LiveFailureCode, type LiveSettings, type LiveSettingsResponse, type LiveStatus,
  type LiveToken, type SdpAnswer, type LiveTranscriptResponse, type LiveWorkResponse,
} from './protocol.ts'
import { qwenLiveSetup, qwenSetup, qwenSocketURL } from './qwen.ts'
import { relayError, relayRealtime } from './realtime-relay.ts'
import { nativeScreen } from './native-screen.ts'
import { COMPUTER_INSTRUCTIONS, COMPUTER_TOOLS, ComputerRun } from './computer.ts'
import { computerAvailable, HelperDriver } from './computer-driver.ts'
import { ResponsesModel, responsesURL } from './computer-model.ts'
import { normalizeSettings, SettingsError, SettingsStore } from './settings.ts'
import { TranscriptError, TranscriptStore } from './transcripts.ts'
import { WorkError, WorkTracker, type SessionEvent } from './work.ts'

/** Stable cordis plugin name. */
export const name = 'livechat'

/** Services required before the routes mount; the key resolves through the credential service and work is followed once the session controller is present. */
export const inject = ['webServer']

/** Plugin config (composition entry): deployment defaults; the settings page overrides the model, voice and instructions in `settings.json`. */
export interface Config {
  /** Master switch. Default true. */
  enabled?: boolean
  /** Gemini credential reference. Default: `GOOGLE_API_KEY`, then `GEMINI_API_KEY`. */
  apiKeyEnv?: string
  /** Bailian credential reference. Default `DASHSCOPE_API_KEY`. */
  qwenApiKeyEnv?: string
  doubaoApiKeyEnv?: string
  doubaoMode?: LiveSettings['doubaoMode']
  doubaoVoice?: string
  provider?: LiveSettings['provider']
  /** Bailian workspace ID for the selected region. */
  qwenWorkspace?: string
  qwenRegion?: LiveSettings['qwenRegion']
  qwenVoice?: string
  /** Initial backend model of Qwen-Audio-Live delegation. Default `qwen3.8-flash`. */
  qwenLiveBackend?: string
  /** Initial Qwen-Audio-Live voice. Default `zhixia`. */
  qwenLiveVoice?: string
  /** OpenAI credential reference. Default `OPENAI_API_KEY`. */
  openaiApiKeyEnv?: string
  /** OpenAI API root. Default `https://api.openai.com`. */
  openaiBaseURL?: string
  /** Initial OpenAI Realtime model. Default `gpt-realtime-2.1`. */
  gptModel?: string
  /** Initial OpenAI Realtime voice. Default `marin`. */
  gptVoice?: string
  /** Initial backend model of GPT-Live delegation. Default `gpt-6-luna`. */
  gptLiveBackend?: string
  /** Initial GPT-Live voice. Default `marin`. */
  gptLiveVoice?: string
  /** Initial frame rate of a screen shared with GPT-Live, from 1 to 30. Default `2`. */
  gptLiveFrameRate?: number
  /** Whether GPT-Live may operate this computer at first. Default `false`. */
  gptLiveComputer?: boolean
  /** Gemini API root. Default `https://generativelanguage.googleapis.com`. */
  baseURL?: string
  /** Data directory holding settings.json and transcripts. Default `$DSH_HOME/livechat`. */
  dataDir?: string
  /** Initial Gemini Live Duplex voice. Default `Fola`. */
  geminiDuplexVoice?: string
  /** Initial live model. Default `gemini-live-1`. */
  model?: string
  /** Initial prebuilt voice. Default `Kore`. */
  voice?: string
  /** Initial system instruction appended to the built-in one. */
  instructions?: string
  /** Initial choice of starting a call with the session's earlier voice record. Default true. */
  restoreMemory?: boolean
}

const DEFAULT_CREDENTIALS = ['GOOGLE_API_KEY', 'GEMINI_API_KEY'] as const
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com'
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
  get(name: 'credentials'): {
    resolve(ref: string): Promise<{ value: string } | undefined>
    set(ref: string, value: string): Promise<void>
  } | undefined
  get(name: 'jobs'): {
    /** Every job the caller owns; a foreground shell call is listed with `attached`. */
    list(caller?: string): ReadonlyArray<{ readonly id: string; readonly owner?: string; readonly status: string; readonly attached?: boolean }>
    kill(id: string, caller?: string, reason?: string): unknown
  } | undefined
}

/** The session's live agent surface this plugin uses. */
interface SessionAgent {
  cancel(cause: { kind: 'user' }, options: { keepInbox: boolean }): void
}

/** The session controller surface this plugin uses. */
interface SessionController {
  prompt(request: { requestId: string; sessionId: string; mode: 'queue' | 'steer'; content: Array<{ type: 'text'; text: string }> }, signal: AbortSignal): Promise<unknown>
  state(request: { sessionId: string }, signal: AbortSignal): Promise<{ running: boolean; queue: readonly unknown[] | null; pendingInput: readonly string[] }>
  /** The session's live agent, resumed when cold. */
  resolveAgent(sessionId: string): Promise<{ agent?: SessionAgent; error?: { message?: string } }>
}

/** The JSON object of a text; empty when it is none. */
function parseObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** What the user says to a task on the computer; undefined for a malformed frame. */
function computerMessage(text: string): ComputerMessage | undefined {
  const { text: said, approval } = parseObject(text)
  if (typeof said !== 'string' || said.trim() === '' || said.length > MAX_WORK_INSTRUCTION) return undefined
  return { text: said.trim(), ...(approval === 'yes' || approval === 'no' ? { approval } : {}) }
}

function toRouteError(error: unknown): RouteError {
  if (error instanceof RouteError) return error
  if (error instanceof SettingsError || error instanceof TranscriptError) return new RouteError(400, 'invalid', error.message)
  if (error instanceof WorkError) return new RouteError(503, 'upstream', error.message)
  if (error instanceof GeminiError || error instanceof OpenAIError) {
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
      doubaoMode: config?.doubaoMode,
      doubaoVoice: config?.doubaoVoice,
      qwenVoice: config?.qwenVoice,
      qwenLiveBackend: config?.qwenLiveBackend,
      qwenLiveVoice: config?.qwenLiveVoice,
      gptModel: config?.gptModel,
      gptVoice: config?.gptVoice,
      gptLiveBackend: config?.gptLiveBackend,
      gptLiveVoice: config?.gptLiveVoice,
      gptLiveFrameRate: config?.gptLiveFrameRate,
      gptLiveComputer: config?.gptLiveComputer,
      model: config?.model,
      geminiDuplexVoice: config?.geminiDuplexVoice,
      voice: config?.voice,
      instructions: config?.instructions,
      restoreMemory: config?.restoreMemory,
    }, DEFAULT_SETTINGS)
  } catch {
    return DEFAULT_SETTINGS
  }
}

function applyImpl(ctx: Context, config?: Config): void {
  if (config?.enabled === false) return
  const services = ctx as unknown as Services
  const doubaoCredential = config?.doubaoApiKeyEnv ?? 'VOLCENGINE_SPEECH_API_KEY'
  const doubaoCredentials = [doubaoCredential]
  const qwenCredential = config?.qwenApiKeyEnv ?? 'DASHSCOPE_API_KEY'
  const qwenCredentials = [qwenCredential]
  const gptCredential = config?.openaiApiKeyEnv ?? 'OPENAI_API_KEY'
  const gptCredentials = [gptCredential]
  const openaiBaseURL = (config?.openaiBaseURL ?? DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')
  const credentials = config?.apiKeyEnv === undefined ? [...DEFAULT_CREDENTIALS] : [config.apiKeyEnv]
  const baseURL = (config?.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  const dataDir = config?.dataDir ?? dshHomePath('livechat')
  const store = new SettingsStore(join(dataDir, 'settings.json'), initialSettings(config))
  const transcripts = new TranscriptStore(join(dataDir, 'transcripts'))

  // Work is read from and commanded through the session controller, and followed through session events.
  let controller: SessionController | undefined
  const requireController = (): SessionController => {
    if (controller === undefined) throw new WorkError('the session controller is not available')
    return controller
  }
  const agentOf = async (sessionId: string): Promise<SessionAgent> => {
    const resolved = await requireController().resolveAgent(sessionId)
    if (resolved.agent === undefined) throw new WorkError(resolved.error?.message ?? 'the session agent is not available')
    return resolved.agent
  }
  /** Background jobs the session owns that have not settled. */
  const liveJobs = (sessionId: string): Array<{ readonly id: string; readonly status: string }> => (services.get('jobs')?.list(sessionId) ?? [])
    .filter(job => job.owner === sessionId && job.attached !== true && (job.status === 'running' || job.status === 'stopping'))
  const work = new WorkTracker({
    read: async (sessionId) => {
      const state = await requireController().state({ sessionId }, new AbortController().signal)
      return { running: state.running, queued: state.queue?.length ?? 0, pending: state.pendingInput, jobs: liveJobs(sessionId).length }
    },
    prompt: async (sessionId, requestId, text, mode) => {
      await requireController().prompt({ requestId, sessionId, mode, content: [{ type: 'text', text }] }, new AbortController().signal)
    },
    // The controller's own cancellation keeps the queued inputs, which then run as the next turn,
    // and leaves background jobs running, whose completion opens a turn on the idle agent.
    cancel: async (sessionId) => {
      for (const job of liveJobs(sessionId)) {
        if (job.status !== 'running') continue
        try {
          services.get('jobs')?.kill(job.id, sessionId, 'stopped by the user')
        } catch (error) {
          ctx.logger.warn(`livechat: background job ${job.id} not killed: ${errorMessage(error)}`)
        }
      }
      (await agentOf(sessionId)).cancel({ kind: 'user' }, { keepInbox: false })
    },
    record: (sessionId, entry) => {
      try {
        transcripts.append(sessionId, [entry])
      } catch (error) {
        ctx.logger.warn(`livechat: voice record of ${sessionId} not written: ${errorMessage(error)}`)
      }
    },
    now: () => Date.now(),
    later: (ms, run) => {
      const timer = setTimeout(run, ms)
      return () => { clearTimeout(timer) }
    },
    id: () => randomUUID(),
    requestId: action => openingRequest(action, randomUUID()),
  })
  ctx.effect(() => () => { work.dispose() }, 'dsh-livechat: work')
  ctx.inject(['sessionController'], (scope) => {
    controller = (scope as unknown as { sessionController: SessionController }).sessionController
    const events = scope as unknown as { on(name: 'session/event', listener: (session: { id: string }, event: SessionEvent) => void): () => void }
    scope.effect(() => events.on('session/event', (session, event) => { work.onEvent(session.id, event) }), 'dsh-livechat: work events')
    scope.effect(() => () => { controller = undefined }, 'dsh-livechat: session controller')
  })
  const tasksAvailable = (): boolean => controller !== undefined

  /** Provider key from the first credential reference that resolves. */
  const resolveKey = async (references: readonly string[]): Promise<string | undefined> => {
    for (const reference of references) {
      const resolved = await services.get('credentials')?.resolve(reference).catch(() => undefined)
      const value = resolved?.value ?? process.env[reference]
      if (value !== undefined && value !== '') return value
    }
    return undefined
  }

  /** Trust fence after route admission: loopback and method. */
  const guard = (req: IncomingMessage, ...methods: Array<'GET' | 'POST' | 'PUT' | 'DELETE'>): void => {
    if (!isLoopbackRequest(req)) throw new RouteError(403, 'invalid', 'forbidden: loopback-only')
    if (!methods.includes(req.method as 'GET')) throw new RouteError(405, 'invalid', `method not allowed: ${String(req.method)}`)
  }

  const route = (path: string, label: string, run: (req: IncomingMessage) => Promise<unknown>): void => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path,
      auth: 'required',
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
    const [gemini, qwen, gpt, doubao] = await Promise.all([resolveKey(credentials), resolveKey(qwenCredentials), resolveKey(gptCredentials), resolveKey(doubaoCredentials)])
    const providers = {
      gemini: { configured: gemini !== undefined, credentials },
      geminiduplex: { configured: gemini !== undefined, credentials },
      qwen: { configured: qwen !== undefined, credentials: qwenCredentials },
      qwenlive: { configured: qwen !== undefined, credentials: qwenCredentials },
      doubao: { configured: doubao !== undefined, credentials: doubaoCredentials },
      gpt: { configured: gpt !== undefined, credentials: gptCredentials },
      gptlive: { configured: gpt !== undefined, credentials: gptCredentials },
    }
    return { ok: true, ...providers[settings.provider], providers, tasks: tasksAvailable(), computer: computerAvailable(), settings }
  })

  route(LIVE_SETTINGS_API, 'settings', async (req): Promise<LiveSettingsResponse> => {
    guard(req, 'GET', 'PUT')
    return { ok: true, settings: req.method === 'PUT' ? store.save(await readJsonBody(req)) : store.get() }
  })

  route(LIVE_TOKEN_API, 'token', async (req): Promise<LiveToken> => {
    guard(req, 'POST')
    const settings = store.get()
    if (settings.provider !== 'gemini') throw new RouteError(409, 'invalid', 'Gemini Live is not selected')
    const key = await resolveKey(credentials)
    if (key === undefined) throw new RouteError(503, 'unconfigured', `credential ${credentials.join(' / ')} is not set`)
    const created = await createToken(fetch, baseURL, key, Date.now())
    return { ok: true, url: socketURL(baseURL, created.token), setup: setupMessage(settings, tasksAvailable()), expiresAt: created.expiresAt }
  })

  /** A route that writes a provider key into its credential reference. */
  const keyRoute = (path: string, label: string, reference: string, provider: string): void => {
    route(path, label, async (req): Promise<{ ok: true }> => {
      guard(req, 'PUT')
      const value = (await readJsonBody(req))?.key
      const key = typeof value === 'string' ? value.trim() : ''
      if (!/^[!-~]{1,4096}$/.test(key)) throw new RouteError(400, 'invalid', `invalid ${provider} API key`)
      const credentialService = services.get('credentials')
      if (!credentialService) throw new RouteError(503, 'unconfigured', 'host credential service unavailable')
      try {
        await credentialService.set(reference, key)
      } catch {
        throw new RouteError(500, 'upstream', `could not write the ${provider} API key to the host credential store`)
      }
      return { ok: true }
    })
  }
  keyRoute(LIVE_GEMINI_KEY_API, 'gemini key', credentials[0] ?? DEFAULT_CREDENTIALS[0], 'Google')
  keyRoute(LIVE_QWEN_KEY_API, 'qwen key', qwenCredential, 'Bailian')
  keyRoute(LIVE_DOUBAO_KEY_API, 'doubao key', doubaoCredential, 'Volcengine Speech')
  keyRoute(LIVE_GPT_KEY_API, 'gpt key', gptCredential, 'OpenAI')

  /** An authenticated same-origin WebSocket route; `open` takes the accepted socket and the current settings. */
  const socketRoute = (path: string, label: string, open: (browser: WebSocket, settings: LiveSettings) => void): void => {
    ctx.effect(() => {
      const sockets = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
      const unregister = ctx.webServer.registerUpgrade({
        path,
        auth: 'required',
        handler: (req, socket, head) => {
          try {
            guard(req, 'GET')
            if (!req.headers.origin) throw new RouteError(403, 'invalid', 'browser origin required')
          } catch (error) {
            socket.end(`HTTP/1.1 ${String(toRouteError(error).status)} Request rejected\r\nConnection: close\r\n\r\n`)
            return
          }
          sockets.handleUpgrade(req, socket, head, (browser) => {
            browser.on('error', () => { browser.terminate() })
            open(browser, store.get())
          })
        },
      })
      return () => {
        unregister()
        for (const client of sockets.clients) client.terminate()
        sockets.close()
      }
    }, `dsh-livechat: ${label} WebSocket`)
  }
  /** Resolve the key of a relayed call; `open` connects the browser that still waits for it. */
  const withKey = (browser: WebSocket, provider: string, credential: string, open: (key: string) => void): void => {
    void resolveKey([credential]).then((key) => {
      if (browser.readyState !== WebSocket.OPEN) return
      if (key) open(key)
      else relayError(browser, 'credential ' + credential + ' is not set')
    }).catch(() => { relayError(browser, 'Could not open the ' + provider + ' WebSocket') })
  }
  const relayRoute = (path: string, provider: 'doubao' | 'qwen', credential: string): void => {
    socketRoute(path, provider, (browser, settings) => {
      if (settings.provider !== provider) { relayError(browser, provider + ' is not selected'); return }
      withKey(browser, provider, credential, (key) => {
        if (provider === 'doubao') relayRealtime(browser, DOUBAO_URL, key, doubaoSetup(settings, tasksAvailable()))
        else relayRealtime(browser, qwenSocketURL(settings), key, qwenSetup(settings, tasksAvailable()))
      })
    })
  }
  relayRoute(LIVE_QWEN_SOCKET_API, 'qwen', qwenCredential)
  relayRoute(LIVE_DOUBAO_SOCKET_API, 'doubao', doubaoCredential)
  socketRoute(LIVE_QWEN_LIVE_SOCKET_API, 'qwenlive', (browser, settings) => {
    if (settings.provider !== 'qwenlive') { relayError(browser, 'Qwen-Audio-Live is not selected'); return }
    browser.once('message', (data: Buffer) => {
      const request = parseObject(data.toString())
      if (request.type !== 'call') { relayError(browser, 'invalid call request'); return }
      withKey(browser, 'qwenlive', qwenCredential, (key) => {
        relayRealtime(browser, qwenSocketURL(settings), key, qwenLiveSetup(settings, tasksAvailable(), memoryInput(request.memory)))
      })
    })
  })
  socketRoute(LIVE_SCREEN_SOCKET_API, 'screen', (browser, settings) => {
    if (takesScreen(settings.provider)) nativeScreen(browser, screenFrameRate(settings))
    else browser.close(1000, 'unavailable')
  })

  /** Whether a call with these settings may operate this computer. */
  const operatesComputer = (settings: LiveSettings): boolean => settings.provider === 'gptlive' && settings.gptLiveComputer && computerAvailable()
  /** One task at a time has the mouse and the keyboard. */
  let operating: WebSocket | undefined
  socketRoute(LIVE_COMPUTER_SOCKET_API, 'computer', (browser, settings) => {
    if (!operatesComputer(settings)) { relayError(browser, 'operating the computer is turned off'); return }
    if (operating !== undefined) { relayError(browser, 'another task is operating the computer'); return }
    operating = browser
    let run: ComputerRun | undefined
    const early: ComputerMessage[] = []
    browser.once('close', () => {
      operating = undefined
      run?.stop()
    })
    browser.on('message', (data: Buffer) => {
      const message = computerMessage(data.toString())
      if (message === undefined) { relayError(browser, 'invalid message'); return }
      if (run !== undefined) { run.say(message); return }
      if (early.push(message) > 1) return
      withKey(browser, 'computer', gptCredential, (key) => {
        run = new ComputerRun({
          driver: new HelperDriver(() => { run?.stop() }),
          model: new ResponsesModel(responsesURL(openaiBaseURL), key, { model: COMPUTER_MODEL, instructions: COMPUTER_INSTRUCTIONS, tools: COMPUTER_TOOLS, reasoning: { effort: 'none' }, service_tier: 'fast', truncation: 'auto' }),
          report: (event) => {
            if (browser.readyState !== WebSocket.OPEN) return
            browser.send(JSON.stringify(event))
            if (event.type !== 'step' && event.type !== 'ask') browser.close(1000)
          },
          now: () => Date.now(),
          delay: async (ms) => { await new Promise<void>((resolve) => { setTimeout(resolve, ms) }) },
        })
        const [goal, ...rest] = early
        void run.start((goal as ComputerMessage).text)
        for (const said of rest) run.say(said)
      })
    })
  })

  /** A route that exchanges the browser's SDP offer for the answer of a call. */
  const sdpRoute = (
    path: string, provider: LiveSettings['provider'], label: string, references: readonly string[],
    answer: (settings: LiveSettings, key: string, offer: string, body: Record<string, unknown>) => Promise<{ sdp: string; call?: string }>,
  ): void => {
    route(path, `${provider} sdp`, async (req): Promise<SdpAnswer> => {
      guard(req, 'POST')
      const settings = store.get()
      if (settings.provider !== provider) throw new RouteError(409, 'invalid', `${label} is not selected`)
      const body = await readJsonBody(req, MAX_MEMORY_BODY_BYTES)
      const offer = body?.sdp
      if (body === null || typeof offer !== 'string' || !offer.startsWith('v=0')) throw new RouteError(400, 'invalid', 'invalid SDP offer')
      const key = await resolveKey(references)
      if (key === undefined) throw new RouteError(503, 'unconfigured', `credential ${references.join(' / ')} is not set`)
      return { ok: true, ...await answer(settings, key, offer, body) }
    })
  }
  sdpRoute(LIVE_GPT_SDP_API, 'gpt', 'OpenAI Realtime', gptCredentials, async (settings, key, offer) =>
    ({ sdp: await realtimeAnswer(fetch, openaiBaseURL, key, realtimeSession(settings, tasksAvailable()), offer) }))
  sdpRoute(LIVE_GPT_LIVE_SDP_API, 'gptlive', 'OpenAI GPT-Live', gptCredentials, async (settings, key, offer, body) =>
    ({ sdp: await gptLiveAnswer(fetch, openaiBaseURL, key, gptLiveSession(settings, tasksAvailable(), memoryInput(body.memory), operatesComputer(settings)), offer) }))
  sdpRoute(LIVE_GEMINI_DUPLEX_SDP_API, 'geminiduplex', 'Gemini Live Duplex', credentials, async (settings, key, offer, body) =>
    await duplexAnswer(fetch, baseURL, key, typeof body.call === 'string' ? body.call : duplexSession(settings, tasksAvailable(), memoryInput(body.memory)), offer))

  route(LIVE_WORK_API, 'work', async (req): Promise<LiveWorkResponse> => {
    guard(req, 'GET', 'POST')
    const sessionOf = (value: unknown): string => {
      if (typeof value !== 'string' || value === '' || value.length > 200) throw new RouteError(400, 'invalid', 'session must be a session id')
      return value
    }
    if (req.method === 'GET') {
      const query = new URL(req.url ?? '', 'http://localhost').searchParams
      const wait = Math.min(Math.max(Number(query.get('wait')) || 0, 0), MAX_WORK_WAIT_MS)
      const after = Math.max(Math.trunc(Number(query.get('after')) || 0), 0)
      return { ok: true, ...await work.wait(sessionOf(query.get('session')), after, wait) }
    }
    const body = await readJsonBody(req)
    const session = sessionOf(body?.session)
    const action: unknown = body?.action
    if (action === 'stop') return { ok: true, events: [], ...await work.stop(session, body?.by === 'screen' ? 'screen' : 'voice') }
    if (action !== 'add' && action !== 'next' && action !== 'replace') throw new RouteError(400, 'invalid', 'action must be add, next, replace or stop')
    if (!tasksAvailable()) throw new WorkError('tasks are not available in this composition')
    const instruction: unknown = body?.instruction
    if (typeof instruction !== 'string' || instruction.trim() === '' || instruction.length > MAX_WORK_INSTRUCTION) {
      throw new RouteError(400, 'invalid', `instruction must be 1 to ${String(MAX_WORK_INSTRUCTION)} characters`)
    }
    return { ok: true, events: [], ...await work.send(session, instruction.trim(), action) }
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
