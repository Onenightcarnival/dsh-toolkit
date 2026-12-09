/**
 * dsh-livechat client: sessions of the live chat agent preset show call
 * controls and the state of their work in place of the composer, keep both
 * in the session header while the composer is displaced, and Settings gains
 * a live chat section.
 */
import type { ComponentType } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { MicCapture } from '../../../voice/src/client/capture.ts'
import { PcmPlayer } from '../../../voice/src/client/player.ts'
import { LIVE_PRESET_ID } from '../protocol.ts'
import { liveApi } from './api.ts'
import { LiveController, type Observable } from './controller.ts'
import { LiveComposer } from './LiveComposer.tsx'
import { LivePill } from './LivePill.tsx'
import { LiveSession, type SocketLike } from './live-session.ts'
import { QwenSession } from './qwen-session.ts'
import { LiveSettingsPage } from './LiveSettingsPage.tsx'
import { en, NS, zh } from './locales.ts'
import css from './styles.css'

const STYLE_ID = 'dsh-livechat/styles'
const COMPOSER_SLOT = 'conversation.composer'
const HEADER_SLOT = 'conversation.session.header.utilities'
const SETTINGS_SLOT = 'settings.section'
/** Settings section id; the toolkit bundle registers its nav icon under the same id. */
export const SETTINGS_ID = 'dsh-livechat-settings'

/** Services required before the controls register. */
export const inject = ['slots', 'locale', 'sessions']

interface SessionRow {
  readonly projectionValues?: { readonly agentPreset?: unknown }
  readonly retainedBy?: { readonly mainView?: number }
}

interface Services {
  slots: {
    inject(key: string, callback: () => () => void): () => void
    entries(name: string): ReadonlyArray<{ readonly options: { readonly id?: unknown } }>
    register(options: Record<string, unknown>, component: ComponentType<never>): () => void
  }
  locale: {
    register(ns: string, dicts: unknown): () => void
    bind(ns: string): (key: string, values?: Record<string, string | number>) => string
    subscribe(listener: () => void): () => void
  }
  sessions: { readonly list: Observable<{ readonly byId: Readonly<Record<string, SessionRow | undefined>> }> }
}

function injectStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-livechat'
  tag.dataset.pluginCss = STYLE_ID
  tag.textContent = css
  document.head.appendChild(tag)
}

export function apply(ctx: ClientContext): void {
  injectStyles()
  const services = ctx as unknown as Services
  ctx.effect(() => services.locale.register(NS, { zh, en }), 'dsh-livechat: dictionaries')
  const t = services.locale.bind(NS)

  // The mode selector shows the preset's registered name: report it in the interface language, now and on a language switch.
  let reported = ''
  const reportCopy = (): void => {
    const name = t('preset.name')
    const description = t('preset.description')
    if (`${name}\n${description}` === reported) return
    reported = `${name}\n${description}`
    void liveApi.presetCopy(name, description).catch(() => { reported = '' })
  }
  reportCopy()
  ctx.effect(() => services.locale.subscribe(reportCopy), 'dsh-livechat: preset copy')

  const controller = new LiveController({
    createCapture: () => new MicCapture(),
    createPlayer: onIdle => new PcmPlayer(onIdle),
    createSession: (events, provider) => provider === 'qwen' ? new QwenSession(events, liveApi.qwenAnswer) : new LiveSession({
      ...events,
      ticket: async () => await liveApi.token(),
      open: url => new WebSocket(url) as unknown as SocketLike,
      now: () => Date.now(),
      delay: async (ms) => { await new Promise<void>((resolve) => { setTimeout(resolve, ms) }) },
    }),
    status: async () => await liveApi.status(),
    transcript: async session => await liveApi.transcript(session),
    appendTranscript: async (session, entries) => { await liveApi.appendTranscript(session, entries) },
    clearTranscript: async (session) => { await liveApi.clearTranscript(session) },
    work: async (session, after, waitMs, signal) => await liveApi.work(session, after, waitMs, signal),
    command: async (session, action, instruction) => {
      const { work, outcome } = await liveApi.command(session, action, instruction)
      return { work, outcome: outcome ?? 'none' }
    },
    isShown: sessionId => (services.sessions.list.getSnapshot().byId[sessionId]?.retainedBy?.mainView ?? 0) > 0,
    now: () => Date.now(),
    later: (ms, run) => {
      const timer = setTimeout(run, ms)
      return () => { clearTimeout(timer) }
    },
  })
  ctx.effect(() => () => { controller.stop() }, 'dsh-livechat: controller')

  /** Ids of the sessions whose agent preset is live chat, sorted; the same array until the set changes. */
  const readLive = (): string[] => Object.entries(services.sessions.list.getSnapshot().byId)
    .filter(([, row]) => row?.projectionValues?.agentPreset === LIVE_PRESET_ID)
    .map(([id]) => id)
    .sort()
  let liveIds: readonly string[] = readLive()
  const liveListeners = new Set<() => void>()
  ctx.effect(() => services.sessions.list.subscribe(() => {
    const next = readLive()
    if (next.join('\n') === liveIds.join('\n')) return
    liveIds = next
    for (const listener of [...liveListeners]) listener()
  }), 'dsh-livechat: live sessions')
  const liveSessions: Observable<readonly string[]> = {
    getSnapshot: () => liveIds,
    subscribe: (listener) => {
      liveListeners.add(listener)
      return () => { liveListeners.delete(listener) }
    },
  }

  // The composer chain elects per session; the entry is registered again whenever the set of
  // live chat sessions changes, so a blank session that takes or leaves the preset is re-elected.
  ctx.effect(() => services.slots.inject(COMPOSER_SLOT, () => {
    const register = (): (() => void) => {
      const live = new Set(liveIds)
      return services.slots.register({
        name: COMPOSER_SLOT,
        locale: NS,
        select: (owner: { sessionId?: string; pendingInteraction?: unknown }) => (
          owner.sessionId !== undefined && owner.pendingInteraction === undefined && live.has(owner.sessionId) ? { sessionId: owner.sessionId } : null
        ),
        inject: () => ({ controller }),
      }, LiveComposer as ComponentType<never>)
    }
    let dispose = register()
    const unsubscribe = liveSessions.subscribe(() => {
      dispose()
      dispose = register()
    })
    return () => {
      unsubscribe()
      dispose()
    }
  }), 'dsh-livechat: composer')

  // An approval or a question takes the composer; the header keeps the call and the work in reach meanwhile.
  ctx.effect(() => services.slots.inject(HEADER_SLOT, () => services.slots.register({
    name: HEADER_SLOT,
    id: 'dsh-livechat',
    order: -8,
    locale: NS,
    inject: () => ({ controller, liveSessions }),
  }, LivePill as ComponentType<never>)), 'dsh-livechat: header controls')

  ctx.effect(() => services.slots.inject(SETTINGS_SLOT, () => {
    if (services.slots.entries(SETTINGS_SLOT).some(entry => entry.options.id === SETTINGS_ID)) return () => undefined
    return services.slots.register({
      name: SETTINGS_SLOT,
      id: SETTINGS_ID,
      order: 150,
      label: () => t('settings.title'),
      locale: NS,
      inject: () => ({ api: liveApi }),
    }, LiveSettingsPage as ComponentType<never>)
  }), 'dsh-livechat: settings section')
}
