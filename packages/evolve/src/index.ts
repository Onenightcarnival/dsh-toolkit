/**
 * Host: versioned skills and plugins the agent maintains itself.
 * Mounts the change ledger, the live skill provider, the agent tools and the local API.
 */
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { adoptable, readAdoptable } from './adopt.ts'
import type { PluginHost } from './apply.ts'
import { modelAsk } from './ask.ts'
import { proposalSkill, registerCards, type ActionCardsService } from './cards.ts'
import { runCases } from './cases.ts'
import { Evolve } from './engine.ts'
import { readManifest } from './gate.ts'
import { reload, verifyClient, type ClientModules, type HotReload } from './reload.ts'
import { isLoopbackRequest, readJsonBody, writeJson } from './http.ts'
import { hookInstalls, type InstallHook } from './install-hook.ts'
import { API, EvolveError, KINDS, PAGE_PREFIX, PLUGIN_SCOPE, packageName, type Kind } from './model.ts'
import { pageId, readPage } from './pages.ts'
import { mountReview } from './review-host.ts'
import { signalFeed } from './signals-host.ts'
import { SignalLog } from './signals.ts'
import { ToolOwners } from './tool-owners.ts'
import { registerSkillProvider } from './skills.ts'
import { GUIDANCE, evolveTools } from './tools.ts'

export const name = 'evolve'
export const inject = ['webServer', 'tools', 'systemPrompt', 'skills']
export interface Config {
  enabled?: boolean
  /** Data directory; defaults to `$DSH_HOME/evolve`. */
  home?: string
}

/** The host's home directory: `$DSH_HOME`, default `~/.dsh`. */
function dshHome(): string {
  const home = process.env.DSH_HOME?.trim()
  return home === '~' ? homedir() : home?.startsWith('~/') || home?.startsWith('~\\') ? join(homedir(), home.slice(2)) : home || join(homedir(), '.dsh')
}

/** State of an installed managed plugin in the host. */
export interface PluginHealth {
  /** `incompatible`: the host refuses the package for its declared kernel version. `failed`: an entry did not start. */
  state: 'ok' | 'incompatible' | 'failed'
  detail?: string
}

/** The host's plugin manager, looked up per call so that the plugin also loads where none is offered. */
function pluginHost(ctx: Context, owners: ToolOwners, hook: () => InstallHook | undefined, invalidate: () => void): PluginHost {
  const idOf = (name: string) => pageId(name) ?? name.slice(PLUGIN_SCOPE.length + 1)
  /** Installations and removals started here are marked, so the install hook does not take them for the host's. */
  const own = <T>(key: string, run: () => Promise<T>) => hook()?.own(key, run) ?? run()
  const services = ctx as unknown as {
    get(name: 'profileContext'): { dir?: string } | undefined
    get(name: 'hmr'): HotReload | undefined
    get(name: 'clientModules'): ClientModules | undefined
    get(name: 'pluginInventory'): Inventory | undefined
  }
  return {
    profile: services.get('profileContext')?.dir,
    async install(spec, expected) {
      invalidate()
      const manager = ctx.get('pluginManager')
      if (!manager) return { ok: false, detail: 'plugin management is unavailable in this host' }
      const result = await owners.track(idOf(expected.name), () => own(spec, () => manager.installBundle(spec, { expected })), outcome => outcome.application === 'applied')
      if (result.application === 'applied') return { ok: true }
      if (result.application === 'restart-required') return { ok: true, restartRequired: true }
      return { ok: false, detail: result.error?.diagnostic ?? result.error?.code ?? result.application }
    },
    async remove(name) {
      invalidate()
      const manager = ctx.get('pluginManager')
      if (!manager) throw new Error('plugin management unavailable')
      // The host refuses a removal while an entry of the package is still stopping; it is asked again shortly after.
      for (let attempt = 0; attempt < REMOVE_ATTEMPTS; attempt++) {
        if (!(await manager.listBundles({ names: [name] })).some(bundle => bundle.name === name && bundle.installed)) {
          owners.forget(idOf(name))
          return
        }
        const result = await own(name, () => manager.removeBundle(name))
        if (result.application === 'applied' || result.application === 'restart-required') {
          owners.forget(idOf(name))
          return
        }
        ctx.logger.warn('evolve: %s was not removed (%s)', name, result.error?.code ?? result.application)
        if (attempt + 1 < REMOVE_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, 400))
      }
      throw new Error(`could not unload ${name}`)
    },
    async settle(name, files) {
      const manager = ctx.get('pluginManager')
      if (!manager) throw new Error('plugin management unavailable')
      const installed = async () => {
        const bundle = (await manager.listBundles({ names: [name] })).find(item => item.name === name)
        if (!bundle?.installed || !bundle.enabled || bundle.error || bundle.version !== readManifest(files)?.version) {
          throw new Error(bundle?.error?.diagnostic ?? `unexpected installed version: ${name}`)
        }
        return bundle.rows
      }
      const rows = await installed()
      const state = await reload(services.get('hmr'), rows.map(row => row.rowId))
      if (state === 'restart') return state
      const inventory = await services.get('pluginInventory')?.list()
      for (const row of await installed()) {
        const entry = inventory?.entries.find(item => item.entryId === row.entryId)
        if (!row.entryId || (inventory && entry?.fiberPhase !== 'active')) {
          throw new Error(entry?.diagnostic ?? `inactive plugin entry: ${row.rowId}`)
        }
      }
      verifyClient(services.get('clientModules'), name, files)
      invalidate()
      return 'live'
    },
  }
}

const REMOVE_ATTEMPTS = 3

const HTTP_STATUS: Record<string, number> = { missing: 404, state: 409, unchanged: 409, paused: 409, occupied: 409 }

interface Inventory {
  list(): Promise<{ entries: ReadonlyArray<{ entryId: unknown; fiberPhase: string | null; diagnostic?: string }> }>
}

/** The session controller surface this plugin uses. */
interface SessionController {
  prompt(request: { requestId: string; sessionId: string; mode: 'queue' | 'steer'; content: Array<{ type: 'text'; text: string }> }, signal: AbortSignal): Promise<unknown>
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

export const apply = mountOnce('dsh-evolve', applyImpl)

function applyImpl(ctx: Context, config: Config = {}): void {
  if (config.enabled === false) return
  const home = config.home ?? join(dshHome(), 'evolve')
  const userSkills = join(dshHome(), 'skills')
  mkdirSync(home, { recursive: true })
  let hook: InstallHook | undefined
  let health: { at: number; value: Record<string, PluginHealth> } = { at: 0, value: {} }
  const owners = new ToolOwners(home, () => {
    try { return ctx.tools.getAll().map(tool => tool.name) } catch { return undefined }
  })
  const invalidateSkills = registerSkillProvider(ctx, join(home, 'live', 'skills'))

  /** Runs waiting for a session's current turn to end. */
  const waiting = new Map<string, (() => Promise<void>)[]>()
  const flush = (sessionId: string) => {
    const runs = waiting.get(sessionId)
    if (!runs) return
    waiting.delete(sessionId)
    for (const run of runs) void run().catch((error: unknown) => ctx.logger.warn('evolve: deferred change failed: %o', error))
  }
  /** Turn of each evolve tool call, by `<session>:<call>`; bounded, oldest dropped first. */
  const callTurns = new Map<string, number>()
  ctx.on('session/event', (session, event) => {
    feed.onEvent(session, event)
    if (event.type === 'turn/end') flush(String(session.id))
    if (event.type !== 'tool/call' || !event.data.name.startsWith('evolve_')) return
    callTurns.set(`${String(session.id)}:${String(event.data.callId)}`, event.data.turn)
    if (callTurns.size > 500) callTurns.delete(callTurns.keys().next().value ?? '')
  })

  const evolve = Evolve.open({
    home,
    host: pluginHost(ctx, owners, () => hook, () => { health.at = 0 }),
    skillsChanged: invalidateSkills,
    userSkills,
    cases: (files, previous) => {
      const ask = modelAsk(ctx)
      return ask ? runCases(files, previous, ask) : Promise.resolve({ check: 'cases', outcome: 'failed', detail: 'no model is available to run the cases' })
    },
    afterTurn: (source, run) => {
      const sessionId = source.slice('session:'.length)
      waiting.set(sessionId, [...waiting.get(sessionId) ?? [], run])
    },
  })
  evolve.catch((error: unknown) => ctx.logger.warn('evolve: store is unavailable: %o', error))
  // A reloaded plugin opens the store again after the transitions running here finish.
  ctx.effect(() => () => { void evolve.then((store) => { store.close() }, () => undefined) }, 'evolve: store')
  /** Take every installed page under management; defined while the plugin manager is available. */
  let scanPages: (() => Promise<void>) | undefined
  /** Take an installed page of the kernel under management; a page the user released returns only on a new installation. */
  const adoptPage = async (name: string, spec: string, revive: boolean): Promise<void> => {
    const id = pageId(name)
    if (id === undefined) return
    const store = await evolve
    if (!store.config.pages) return
    const profile = (ctx as unknown as { get(name: 'profileContext'): { dir?: string } | undefined }).get('profileContext')?.dir
    const page = readPage(name, spec, profile && join(profile, 'node_modules'), store.config.language)
    if (!page) return
    const reason = store.config.language === 'zh' ? '由内核的「个性化页面」卡片创建。' : 'Created from the kernel\'s personalized page card.'
    await store.adoptInstalled({ id, package: name, title: page.title, files: page.files, reason, revive })
    health.at = 0
  }
  ctx.inject(['pluginManager'], (scope) => {
    const manager = scope.pluginManager
    // Changes that waited for a turn when the store was last closed take effect once plugins can be installed.
    void evolve.then(store => store.resumeScheduled()).catch((error: unknown) => ctx.logger.warn('evolve: resuming scheduled changes failed: %o', error))
    // The host has no extension point at installation, so its plugin manager is observed from outside.
    const attached = hookInstalls(manager, {
      installed: async (spec, outcome, own) => {
        if (own || (outcome.application !== 'applied' && outcome.application !== 'restart-required') || typeof outcome.bundle !== 'string') return
        await adoptPage(outcome.bundle, spec, true)
      },
      removed: async (name, own) => {
        if (own) return
        if (await (await evolve).uninstalled(name)) owners.forget(pageId(name) ?? name.slice(PLUGIN_SCOPE.length + 1))
        health.at = 0
      },
    }, (message, error) => { ctx.logger.warn(`${message}: %o`, error) })
    hook = attached
    if (!attached.attached) ctx.logger.warn('evolve: installations are not observed: %s', attached.reason)
    scope.effect(() => () => {
      attached.detach()
      if (hook === attached) hook = undefined
    }, 'evolve: install hook')
    // Pages installed before this plugin, while it was not running, or while the setting was off.
    scanPages = async () => {
      for (const bundle of await manager.listBundles()) if (bundle.installed && bundle.name.startsWith(PAGE_PREFIX)) await adoptPage(bundle.name, '', false)
    }
    scope.effect(() => () => { scanPages = undefined }, 'evolve: page scan')
    void scanPages().catch((error: unknown) => { ctx.logger.warn('evolve: installed pages were not read: %o', error) })
  })

  const signals = new SignalLog(home)
  let opened: Evolve | undefined
  void evolve.then((store) => { opened = store }, () => undefined)
  const feed = signalFeed({ signals, store: () => opened, toolOwner: tool => owners.owner(tool) })
  const review = mountReview(ctx, home, evolve, signals)
  /** Managed objects with the signals of their effective version. */
  const objects = async (store: Evolve) => {
    const states = await pluginHealth(store)
    // Revision of each client half the host publishes; a page compares it with the one it runs.
    const revisions = new Map<string, string>()
    try {
      for (const row of (ctx as unknown as { get(name: 'clientModules'): ClientModules | undefined }).get('clientModules')?.graph().entries ?? []) revisions.set(row.id, row.rev)
    } catch { /* the graph is being composed */ }
    return store.list().map(object => ({
      ...object,
      ...(object.effective === null ? {} : { signals: signals.summary(object.kind, object.id, object.effective, object.previous ?? undefined) }),
      ...(object.kind === 'plugin' && states[object.id] ? { health: states[object.id] } : {}),
      ...(object.kind === 'plugin' && object.effective !== null && revisions.has(object.package ?? '') ? { client: revisions.get(object.package ?? '') } : {}),
    }))
  }
  const candidates = (store: Evolve) => adoptable(userSkills, new Set(store.list().filter(object => object.kind === 'skill').map(object => object.id)))
  /** How the host carries each effective managed plugin; read at most every twenty seconds. */
  const pluginHealth = async (store: Evolve): Promise<Record<string, PluginHealth>> => {
    const manager = ctx.get('pluginManager')
    if (!manager || Date.now() - health.at < 20000) return health.value
    const value: Record<string, PluginHealth> = {}
    try {
      const plugins = store.list().filter(object => object.kind === 'plugin' && object.effective !== null)
      const bundles = plugins.length === 0 ? [] : await manager.listBundles({ names: plugins.map(object => object.package ?? packageName(object.id)) })
      const entries = plugins.length === 0 ? [] : (await (ctx as unknown as { get(name: 'pluginInventory'): Inventory | undefined }).get('pluginInventory')?.list())?.entries ?? []
      for (const object of plugins) {
        const bundle = bundles.find(candidate => candidate.name === (object.package ?? packageName(object.id)))
        if (!bundle) continue
        const failed = bundle.rows.map(row => entries.find(entry => entry.entryId === row.entryId)).find(entry => entry?.fiberPhase === 'failed')
        value[object.id] = bundle.error?.code === 'incompatible-version'
          ? { state: 'incompatible', ...(bundle.error.diagnostic ? { detail: bundle.error.diagnostic } : {}) }
          : failed ? { state: 'failed', ...(failed.diagnostic ? { detail: failed.diagnostic } : {}) } : { state: 'ok' }
      }
    } catch (error) {
      ctx.logger.warn('evolve: plugin states were not read: %o', error)
    }
    health = { at: Date.now(), value }
    return value
  }
  /** Edits made by hand to live skills are recorded when the state is read, at most once every few seconds. */
  let reconciled = 0
  const reconcile = async (store: Evolve): Promise<void> => {
    if (Date.now() - reconciled < 5000) return
    reconciled = Date.now()
    await store.reconcile().catch((error: unknown) => { ctx.logger.warn('evolve: manual edits were not recorded: %o', error) })
  }

  const tools = evolveTools(evolve, {
    actor: exec => review.actor(exec.agent?.session),
    signals,
    health: store => pluginHealth(store),
    cwd: async exec => exec.agent ? ctx.get('workingDirectory')?.ensure(exec.agent, exec.signal) : undefined,
    turn: exec => callTurns.get(`${String(exec.agent?.session.id)}:${String(exec.callId)}`),
  })
  for (const tool of tools) ctx.effect(() => ctx.tools.register(tool), `evolve: tool ${tool.name}`)
  ctx.effect(() => ctx.systemPrompt.section({ name: 'plugin:evolve', order: 156, text: GUIDANCE, interpolate: false }), 'evolve: guidance')

  // Proposal cards exist where the host offers action cards; starting one needs the session controller.
  let controller: SessionController | undefined
  ctx.inject(['sessionController'], (scope) => {
    controller = (scope as unknown as { sessionController: SessionController }).sessionController
    scope.effect(() => () => { controller = undefined }, 'evolve: session controller')
  })
  ctx.inject(['actionCards'], (scope) => {
    const cards = (scope as unknown as { actionCards: ActionCardsService }).actionCards
    scope.skills.registerProvider(proposalSkill(cards))
    scope.effect(() => registerCards({
      cards,
      evolve,
      prompter: () => {
        const current = controller
        return current === undefined ? undefined : async (sessionId, requestId, text) => {
          await current.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
        }
      },
      warn: (message, error) => { ctx.logger.warn(`${message}: %o`, error) },
    }), 'evolve: proposal cards')
  })

  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: API, auth: 'required', handler: async (req, res) => {
    if (!isLoopbackRequest(req)) return writeJson(res, 403, { error: 'forbidden' })
    try {
      const store = await evolve
      if (req.method === 'GET') {
        const query = new URL(req.url ?? '/', 'http://localhost').searchParams
        const diff = query.get('diff'), object = query.get('object'), session = query.get('session'), signalsOf = query.get('signals')
        if (signalsOf !== null) {
          const [kind, id] = signalsOf.split('/')
          if (!KINDS.includes(kind as Kind) || !id) return writeJson(res, 400, { error: 'invalid' })
          return writeJson(res, 200, { signals: signals.signals(kind as Kind, id) })
        }
        if (session !== null) return writeJson(res, 200, { records: store.bySource(`session:${session}`) })
        if (diff !== null) return writeJson(res, 200, { record: store.record(diff), files: await store.diff(diff) })
        if (object !== null) {
          const [kind, id] = object.split('/')
          if (!KINDS.includes(kind as Kind) || !id) return writeJson(res, 400, { error: 'invalid' })
          return writeJson(res, 200, { records: store.history(kind as Kind, id) })
        }
        await reconcile(store)
        return writeJson(res, 200, { objects: await objects(store), pending: store.pending(), config: store.config, review: await review.state(), adoptable: candidates(store), hook: { attached: hook?.attached === true, ...(hook?.reason ? { reason: hook.reason } : {}) } })
      }
      if (req.method !== 'POST') return writeJson(res, 405, { error: 'method' })
      const body = await readJsonBody(req)
      if (!body) return writeJson(res, 400, { error: 'invalid' })
      switch (body.action) {
        case 'approve': return writeJson(res, 200, { record: await store.approve(String(body.record)) })
        case 'reject': return writeJson(res, 200, { record: await store.reject(String(body.record), typeof body.note === 'string' ? body.note : '') })
        case 'rollback': return writeJson(res, 200, { record: await store.rollback({
          kind: body.kind as Kind, id: String(body.id), version: Number(body.version), actor: 'user', source: 'ui',
        }) })
        case 'pause': store.setPaused(body.kind as Kind, String(body.id), body.paused === true); return writeJson(res, 200, { objects: await objects(store) })
        case 'remove': {
          if (body.mode !== 'release' && body.mode !== 'delete') return writeJson(res, 400, { error: 'invalid' })
          await store.remove(body.kind as Kind, String(body.id), body.mode)
          return writeJson(res, 200, { objects: await objects(store) })
        }
        case 'adopt': {
          // A skill of the user's own directory moves under management: its content becomes a version, the original is removed.
          const id = String(body.id)
          const source = candidates(store).some(candidate => candidate.id === id) ? readAdoptable(userSkills, id) : undefined
          if (!source || typeof body.reason !== 'string' || body.reason.trim() === '') return writeJson(res, 400, { error: 'invalid' })
          const record = await store.submit({ kind: 'skill', id, files: source.files, reason: body.reason, actor: 'user', source: 'ui' })
          if (record.status === 'effective') source.remove()
          return writeJson(res, 200, { record })
        }
        case 'problem': {
          const text = typeof body.text === 'string' ? body.text.trim() : ''
          const target = store.list().find(object => object.kind === body.kind && object.id === body.id)
          if (text === '' || !target || target.effective === null) return writeJson(res, 400, { error: 'invalid' })
          signals.signal({ kind: target.kind, id: target.id, version: target.effective, type: 'problem', detail: text })
          return writeJson(res, 200, { objects: await objects(store) })
        }
        case 'config': {
          const pagesBefore = store.config.pages
          const saved = store.setConfig(body.config)
          if (saved.pages && !pagesBefore) await scanPages?.().catch((error: unknown) => { ctx.logger.warn('evolve: installed pages were not read: %o', error) })
          await review.sync().catch((error: unknown) => { ctx.logger.warn('evolve: the review task was not updated: %o', error) })
          return writeJson(res, 200, { config: store.config.review.enabled === saved.review.enabled ? saved : store.config })
        }
        case 'review': {
          const outcome = await review.runNow()
          return outcome === 'started' ? writeJson(res, 200, { review: await review.state() }) : writeJson(res, 409, { error: outcome })
        }
        default: return writeJson(res, 400, { error: 'invalid' })
      }
    } catch (error) {
      const known = error instanceof EvolveError
      writeJson(res, known ? HTTP_STATUS[error.code] ?? 400 : 500, { error: known ? error.code : 'storage', detail: known ? error.detail : '' })
    }
  } }), 'evolve: API')
}
