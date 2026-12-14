/** Client data layer: the local API and one polled store shared by every evolve surface. */
import type { FileDiff, ObjectSummary as StoredObject } from '../engine.ts'
import { API, type ChangeRecord, type Config, type Kind } from '../model.ts'
import type { ReviewSummary } from '../review-host.ts'

/** The scheduled review as the host reports it. */
export interface ReviewState {
  /** The host can schedule the review. */
  available: boolean
  /** A scheduled task exists. */
  scheduled: boolean
  /** Why the last attempt to schedule the review failed. */
  error?: string
  /** Latest runs, newest first. */
  runs: ReviewSummary[]
}

import type { Signal, SignalSummary } from '../signals.ts'

/** A managed object with the signals of its effective version and, for a plugin, how the host carries it. */
export type ObjectSummary = StoredObject & {
  signals?: SignalSummary
  health?: { state: 'ok' | 'incompatible' | 'failed'; detail?: string }
  /** Revision of the client half the host publishes for the plugin. */
  client?: string
}

/** What this page runs of the client halves the host publishes. */
export interface PageModules {
  /** Revision of a package's client half as this page runs it; undefined when the page runs none. */
  revision(name: string): string | undefined
  /** Why this page could not load a package's client half; undefined when it loaded. */
  failure(name: string): string | undefined
  /** Load the page again. */
  reload(): void
}

/** A skill of the user's own directory that can be brought under management. */
export interface Adoptable {
  id: string
  description: string
}

export type { FileDiff, Signal, SignalSummary }

export interface EvolveState {
  loaded: boolean
  error?: string
  objects: ObjectSummary[]
  pending: ChangeRecord[]
  config?: Config
  review?: ReviewState
  adoptable: Adoptable[]
  /** Whether installations by the host are observed; when not, pages the kernel creates are not taken under management. */
  hook?: { attached: boolean; reason?: string }
  /** Records submitted from each watched session. */
  sessions: Record<string, ChangeRecord[]>
  /** Record the page should show next. */
  focus?: string
}

async function request<T>(query: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${query}`, {
    credentials: 'same-origin',
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const parsed = await response.json().catch(() => null) as (T & { error?: string; detail?: string }) | null
  if (!response.ok || parsed === null) throw new Error(parsed?.detail || parsed?.error || `HTTP ${String(response.status)}`)
  return parsed
}

export const evolveApi = {
  state: () => request<{ objects: ObjectSummary[]; pending: ChangeRecord[]; config: Config; review: ReviewState; adoptable: Adoptable[]; hook: { attached: boolean; reason?: string } }>(''),
  history: (kind: Kind, id: string) => request<{ records: ChangeRecord[] }>(`?object=${encodeURIComponent(`${kind}/${id}`)}`),
  session: (id: string) => request<{ records: ChangeRecord[] }>(`?session=${encodeURIComponent(id)}`),
  diff: (record: string) => request<{ record: ChangeRecord; files: FileDiff[] }>(`?diff=${encodeURIComponent(record)}`),
  approve: (record: string) => request<{ record: ChangeRecord }>('', { action: 'approve', record }),
  reject: (record: string, note: string) => request<{ record: ChangeRecord }>('', { action: 'reject', record, note }),
  rollback: (kind: Kind, id: string, version: number) => request<{ record: ChangeRecord }>('', { action: 'rollback', kind, id, version }),
  pause: (kind: Kind, id: string, paused: boolean) => request<{ objects: ObjectSummary[] }>('', { action: 'pause', kind, id, paused }),
  config: (config: unknown) => request<{ config: Config }>('', { action: 'config', config }),
  review: () => request<{ review: ReviewState }>('', { action: 'review' }),
  signals: (kind: Kind, id: string) => request<{ signals: Signal[] }>(`?signals=${encodeURIComponent(`${kind}/${id}`)}`),
  problem: (kind: Kind, id: string, text: string) => request<{ objects: ObjectSummary[] }>('', { action: 'problem', kind, id, text }),
  adopt: (id: string, reason: string) => request<{ record: ChangeRecord }>('', { action: 'adopt', id, reason }),
  remove: (kind: Kind, id: string, mode: 'release' | 'delete') => request<{ objects: ObjectSummary[] }>('', { action: 'remove', kind, id, mode }),
}

export type EvolveApi = typeof evolveApi

const POLL_MS = 3000

export interface EvolveStore {
  subscribe(this: void, listener: () => void): () => void
  getSnapshot(this: void): EvolveState
  /** Read the state again now. */
  refresh(this: void): Promise<void>
  /** Keep the records of a session up to date while the returned function has not been called. */
  watchSession(this: void, sessionId: string): () => void
  /** Ask the page to show a record. */
  focus(this: void, record: string | undefined): void
}

/**
 * Create the store. It polls while it has subscribers and the document is visible.
 * @param api - the API to read from.
 * @param timers - timer functions, replaceable in tests.
 */
export function createStore(
  api: Pick<EvolveApi, 'state' | 'session'> = evolveApi,
  timers: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void; visible(): boolean } = {
    set: (run, ms) => setInterval(run, ms),
    clear: (handle) => { clearInterval(handle as ReturnType<typeof setInterval>) },
    visible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  },
): EvolveStore {
  let state: EvolveState = { loaded: false, objects: [], pending: [], sessions: {}, adoptable: [] }
  let serialized = ''
  const listeners = new Set<() => void>()
  const watched = new Map<string, number>()
  let timer: unknown

  const publish = (next: EvolveState) => {
    const text = JSON.stringify(next)
    if (text === serialized) return
    serialized = text
    state = next
    for (const listener of listeners) listener()
  }
  const refresh = async () => {
    try {
      const [main, ...sessions] = await Promise.all([api.state(), ...[...watched.keys()].map(async id => [id, (await api.session(id)).records] as const)])
      publish({ loaded: true, objects: main.objects, pending: main.pending, config: main.config, review: main.review, adoptable: main.adoptable, hook: main.hook, sessions: Object.fromEntries(sessions), focus: state.focus })
    } catch (error) {
      publish({ ...state, loaded: true, error: error instanceof Error ? error.message : String(error) })
    }
  }
  const tick = () => { if (timers.visible()) void refresh() }
  const sync = () => {
    const active = listeners.size > 0
    if (active && timer === undefined) { timer = timers.set(tick, POLL_MS); void refresh() } else if (!active && timer !== undefined) { timers.clear(timer); timer = undefined }
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      sync()
      return () => { listeners.delete(listener); sync() }
    },
    getSnapshot: () => state,
    refresh,
    watchSession: (sessionId) => {
      watched.set(sessionId, (watched.get(sessionId) ?? 0) + 1)
      void refresh()
      return () => {
        const count = (watched.get(sessionId) ?? 1) - 1
        if (count > 0) watched.set(sessionId, count)
        else watched.delete(sessionId)
      }
    },
    focus: (record) => { publish({ ...state, focus: record }) },
  }
}
