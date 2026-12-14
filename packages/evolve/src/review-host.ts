/**
 * Host wiring of the scheduled review: the usage record fed from session events, the review preset and the tools
 * of sessions under it, and the scheduled task kept in line with the configuration.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Evolve } from './engine.ts'
import type { Actor, ChangeRecord } from './model.ts'
import {
  REVIEW_PERSONA, REVIEW_PRESET, ReviewLog, reviewTools, scheduledTask, syncSchedule,
  type LogEvent, type ReviewRun, type ScheduleService,
} from './review.ts'
import { UsageLog } from './usage.ts'

/** Every tool a review session has besides its own two: the evolve tools, and the file tools its preset mounts. */
const ALLOWED_TOOLS = ['evolve_list', 'evolve_checkout', 'evolve_submit', 'evolve_history', 'read', 'write', 'edit']

interface ReviewSession {
  readonly id: unknown
  readonly header?: { readonly agentPreset?: string }
}

interface ReviewAgent {
  readonly session: ReviewSession
  readonly ctx: { tools: { restrict(filter: { allow: readonly string[] }): () => void; register(tool: unknown): unknown } }
}

interface Presets {
  register(definition: { id: string; name: string; description: string; order: number; plugins: readonly unknown[] }): Promise<() => Promise<void>>
  presetForSession(session: ReviewSession): string | null
}

interface Services {
  on(name: 'agent/created', listener: (payload: { agent: ReviewAgent }) => undefined): () => void
  get(name: 'agents'): { list(): ReviewAgent[] } | undefined
  get(name: 'agentPresets'): Presets | undefined
  get(name: 'sessionQuery'): { readSession(session: string): Promise<{ events: readonly LogEvent[] }> } | undefined
  get(name: 'schedule'): ScheduleService | undefined
}

/** A review run with the changes its session submitted. */
export interface ReviewSummary extends ReviewRun {
  records: ChangeRecord[]
}

export interface ReviewHost {
  /** Who a session's tool calls act as. */
  actor(session: ReviewSession | undefined): Actor
  /** Feed one session event into the usage record. */
  onEvent(session: { id: unknown }, event: { type: string; data: unknown }): void
  /** Bring the scheduled task in line with the configuration. */
  sync(): Promise<void>
  /**
   * Run the review now.
   * @returns `pending` while a run is in progress or the host's minimum spacing between runs has not passed;
   * `unavailable` when no scheduled task exists.
   */
  runNow(): Promise<'started' | 'pending' | 'unavailable'>
  /** Latest runs, newest first, whether the host can schedule the review, and why the last attempt to schedule it failed. */
  state(): Promise<{ available: boolean; scheduled: boolean; error?: string; runs: ReviewSummary[] }>
}


/**
 * Mount the review.
 * @param ctx - the plugin's context; the preset, the scheduled task and the tool restriction need services the host may not offer.
 * @param home - data directory.
 */
export function mountReview(ctx: Context, home: string, evolve: Promise<Evolve>): ReviewHost {
  const services = ctx as unknown as Services
  const usage = new UsageLog(home)
  const log = new ReviewLog(home)
  let store: Evolve | undefined
  void evolve.then((opened) => { store = opened }, () => undefined)

  const isReview = (session: ReviewSession | undefined): boolean => {
    if (session === undefined) return false
    let preset: string | null | undefined
    try { preset = services.get('agentPresets')?.presetForSession(session) } catch { /* The session's projection is not ready; its header decides. */ }
    return (preset ?? session.header?.agentPreset) === REVIEW_PRESET
  }

  const tools = reviewTools({
    evolve,
    usage,
    log,
    readSession: async (session) => {
      const query = services.get('sessionQuery')
      if (query === undefined) throw new Error('session logs are unavailable')
      return (await query.readSession(session)).events
    },
  })
  // A review session sees its own tools, the file tools of its preset, and the evolve tools; nothing else.
  const equipped = new WeakSet()
  const equip = (agent: ReviewAgent): void => {
    if (equipped.has(agent) || !isReview(agent.session)) return
    equipped.add(agent)
    agent.ctx.tools.restrict({ allow: ALLOWED_TOOLS })
    for (const tool of tools) agent.ctx.tools.register(tool)
  }
  ctx.effect(() => services.on('agent/created', ({ agent }) => { equip(agent); return undefined }), 'evolve: review agents')
  ctx.inject(['agents'], () => { for (const agent of services.get('agents')?.list() ?? []) equip(agent) })

  ctx.inject(['agentPresets'], (scope) => {
    let dispose: (() => Promise<void>) | undefined
    let gone = false
    void (scope as unknown as { agentPresets: Presets }).agentPresets.register({
      id: REVIEW_PRESET,
      name: 'Evolve review',
      description: 'Preset of the scheduled review: reads how managed objects were used and submits changes.',
      order: 90,
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: REVIEW_PERSONA, complete: true, includeRuntimeContext: true } },
        { id: 'latest-reminder', name: '@deepseek-ai/dsh-latest-reminder' },
        { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { read: true, readImage: false, write: true, edit: true } },
        {
          id: 'compaction', name: 'cordis:group', group: true, isolate: { compaction: true },
          config: [{ id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' }],
        },
      ],
    }).then((disposer) => {
      if (gone) void disposer()
      else dispose = disposer
    }, (error: unknown) => { ctx.logger.warn('evolve: the review preset was not registered: %o', error) })
    scope.effect(() => () => {
      gone = true
      void dispose?.()
    }, 'evolve: review preset')
  })

  let failure: string | undefined
  const sync = async (): Promise<void> => {
    const schedule = services.get('schedule')
    const opened = await evolve
    if (schedule === undefined) return
    failure = undefined
    const outcome = await syncSchedule({
      schedule,
      home,
      config: opened.config.review,
      title: opened.config.language === 'zh' ? '演进复盘' : 'Evolve review',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    }).catch((error: unknown) => {
      failure = error instanceof Error ? error.message : String(error)
      throw error
    })
    // The user deleted the task in the host's task list: the review is off until it is enabled again.
    if (outcome === 'removed') opened.setConfig({ review: { enabled: false } })
  }
  // The task creates sessions, which the host can do once its session controller is up.
  ctx.inject(['schedule', 'agentPresets', 'sessionController'], () => {
    void sync().catch((error: unknown) => { ctx.logger.warn('evolve: the review task was not scheduled: %o', error) })
  })

  return {
    actor: session => isReview(session) ? 'review' : 'agent',
    onEvent(session, event) {
      const data = (event.data ?? {}) as { name?: unknown; arguments?: unknown; turn?: unknown; reason?: { kind?: unknown; reason?: { kind?: unknown } } }
      const sessionId = String(session.id)
      if (event.type === 'turn/end') {
        usage.turnEnded(sessionId, Number(data.turn), data.reason?.kind === 'aborted' && data.reason.reason?.kind === 'user')
        return
      }
      if (event.type !== 'tool/call' || data.name !== 'skill' || store?.config.signals !== true) return
      let name: unknown
      try { name = (JSON.parse(String(data.arguments)) as { name?: unknown }).name } catch { return }
      const managed = store.list().some(object => object.kind === 'skill' && object.id === name && object.effective !== null)
      if (managed) usage.use('skill', String(name), sessionId, Number(data.turn))
    },
    sync,
    async runNow() {
      const schedule = services.get('schedule')
      const id = scheduledTask(home)
      if (schedule === undefined || id === undefined) return 'unavailable'
      const result = await schedule.run({ id })
      if (result.code === 'schedule_not_found') return 'unavailable'
      return result.code === 'schedule_execution_pending' ? 'pending' : 'started'
    },
    async state() {
      const opened = await evolve
      const runs = log.runs().slice(-10).reverse().map(run => ({ ...run, records: opened.bySource(`session:${run.session}`) }))
      return { available: services.get('schedule') !== undefined, scheduled: scheduledTask(home) !== undefined, ...(failure === undefined ? {} : { error: failure }), runs }
    },
  }
}
