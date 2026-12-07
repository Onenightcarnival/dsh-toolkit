/**
 * dsh-livechat client: sessions of the live chat agent preset show call
 * controls in place of the composer, and Settings gains a live chat section.
 */
import type { ComponentType } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { MicCapture } from '../../../voice/src/client/capture.ts'
import { PcmPlayer } from '../../../voice/src/client/player.ts'
import { LIVE_PRESET_ID } from '../protocol.ts'
import { liveApi } from './api.ts'
import { LiveController, type Observable } from './controller.ts'
import { LiveComposer } from './LiveComposer.tsx'
import { LiveSession, type SocketLike } from './live-session.ts'
import { LiveSettingsPage } from './LiveSettingsPage.tsx'
import { en, NS, zh } from './locales.ts'
import css from './styles.css'

const STYLE_ID = 'dsh-livechat/styles'
const COMPOSER_SLOT = 'conversation.composer'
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
    createSession: events => new LiveSession({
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
    startTask: async (session, instruction) => await liveApi.startTask(session, instruction),
    readTask: async (id, waitMs) => await liveApi.readTask(id, waitMs),
    cancelTask: async id => await liveApi.cancelTask(id),
    isShown: sessionId => (services.sessions.list.getSnapshot().byId[sessionId]?.retainedBy?.mainView ?? 0) > 0,
    now: () => Date.now(),
    later: (ms, run) => {
      const timer = setTimeout(run, ms)
      return () => { clearTimeout(timer) }
    },
  })
  ctx.effect(() => () => { controller.stop() }, 'dsh-livechat: controller')

  /** Ids of the sessions whose agent preset is live chat, sorted. */
  const liveSessions = (): string[] => Object.entries(services.sessions.list.getSnapshot().byId)
    .filter(([, row]) => row?.projectionValues?.agentPreset === LIVE_PRESET_ID)
    .map(([id]) => id)
    .sort()

  // The composer chain elects per session; the entry is registered again whenever the set of
  // live chat sessions changes, so a blank session that takes or leaves the preset is re-elected.
  ctx.effect(() => services.slots.inject(COMPOSER_SLOT, () => {
    let live = new Set(liveSessions())
    let signature = [...live].join('\n')
    const register = (): (() => void) => services.slots.register({
      name: COMPOSER_SLOT,
      locale: NS,
      // An approval or a question of the session's agent takes the composer; the call controls return when it is answered.
      select: (owner: { sessionId?: string; pendingInteraction?: unknown }) => (
        owner.sessionId !== undefined && owner.pendingInteraction === undefined && live.has(owner.sessionId) ? { sessionId: owner.sessionId } : null
      ),
      inject: () => ({ controller }),
    }, LiveComposer as ComponentType<never>)
    let dispose = register()
    const unsubscribe = services.sessions.list.subscribe(() => {
      const ids = liveSessions()
      const next = ids.join('\n')
      if (next === signature) return
      signature = next
      live = new Set(ids)
      dispose()
      dispose = register()
    })
    return () => {
      unsubscribe()
      dispose()
    }
  }), 'dsh-livechat: composer')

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
