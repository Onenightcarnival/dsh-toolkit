/**
 * Host: versioned skills and plugins the agent maintains itself.
 * Mounts the change ledger, the live skill provider, the agent tools and the local API.
 */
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
import type { PluginHost } from './apply.ts'
import { proposalSkill, registerCards, type ActionCardsService } from './cards.ts'
import { Evolve } from './engine.ts'
import { isLoopbackRequest, readJsonBody, writeJson } from './http.ts'
import { API, EvolveError, KINDS, type Kind } from './model.ts'
import { mountReview } from './review-host.ts'
import { registerSkillProvider } from './skills.ts'
import { GUIDANCE, evolveTools } from './tools.ts'

export const name = 'evolve'
export const inject = ['webServer', 'tools', 'systemPrompt', 'skills']
export interface Config {
  enabled?: boolean
  /** Data directory; defaults to `$DSH_HOME/evolve`. */
  home?: string
}

function defaultHome(): string {
  const home = process.env.DSH_HOME?.trim()
  const resolved = home === '~' ? homedir() : home?.startsWith('~/') || home?.startsWith('~\\') ? join(homedir(), home.slice(2)) : home || join(homedir(), '.dsh')
  return join(resolved, 'evolve')
}

/** The host's plugin manager, looked up per call so that the plugin also loads where none is offered. */
function pluginHost(ctx: Context): PluginHost {
  return {
    async install(spec, expected) {
      const manager = ctx.get('pluginManager')
      if (!manager) return { ok: false, detail: 'plugin management is unavailable in this host' }
      const result = await manager.installBundle(spec, { expected })
      if (result.application === 'applied') return { ok: true }
      if (result.application === 'restart-required') return { ok: true, restartRequired: true }
      return { ok: false, detail: result.error?.diagnostic ?? result.error?.code ?? result.application }
    },
    async remove(packageName) {
      await ctx.get('pluginManager')?.removeBundle(packageName)
    },
  }
}

const HTTP_STATUS: Record<string, number> = { missing: 404, state: 409, unchanged: 409, paused: 409 }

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
  const home = config.home ?? defaultHome()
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
    review.onEvent(session, event)
    if (event.type === 'turn/end') flush(String(session.id))
    if (event.type !== 'tool/call' || !event.data.name.startsWith('evolve_')) return
    callTurns.set(`${String(session.id)}:${String(event.data.callId)}`, event.data.turn)
    if (callTurns.size > 500) callTurns.delete(callTurns.keys().next().value ?? '')
  })

  const evolve = Evolve.open({
    home,
    host: pluginHost(ctx),
    skillsChanged: invalidateSkills,
    afterTurn: (source, run) => {
      const sessionId = source.slice('session:'.length)
      waiting.set(sessionId, [...waiting.get(sessionId) ?? [], run])
    },
  })
  evolve.catch((error: unknown) => ctx.logger.warn('evolve: store is unavailable: %o', error))
  // A reloaded plugin opens the store again after the transitions running here finish.
  ctx.effect(() => () => { void evolve.then((store) => { store.close() }, () => undefined) }, 'evolve: store')
  // Changes that waited for a turn when the store was last closed take effect once plugins can be installed.
  ctx.inject(['pluginManager'], () => {
    void evolve.then(store => store.resumeScheduled()).catch((error: unknown) => ctx.logger.warn('evolve: resuming scheduled changes failed: %o', error))
  })

  const review = mountReview(ctx, home, evolve)

  const tools = evolveTools(evolve, {
    actor: exec => review.actor(exec.agent?.session),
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
        const diff = query.get('diff'), object = query.get('object'), session = query.get('session')
        if (session !== null) return writeJson(res, 200, { records: store.bySource(`session:${session}`) })
        if (diff !== null) return writeJson(res, 200, { record: store.record(diff), files: await store.diff(diff) })
        if (object !== null) {
          const [kind, id] = object.split('/')
          if (!KINDS.includes(kind as Kind) || !id) return writeJson(res, 400, { error: 'invalid' })
          return writeJson(res, 200, { records: store.history(kind as Kind, id) })
        }
        return writeJson(res, 200, { objects: store.list(), pending: store.pending(), config: store.config, review: await review.state() })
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
        case 'pause': store.setPaused(body.kind as Kind, String(body.id), body.paused === true); return writeJson(res, 200, { objects: store.list() })
        case 'config': {
          const saved = store.setConfig(body.config)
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
