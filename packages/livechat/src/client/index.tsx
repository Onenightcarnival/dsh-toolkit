/**
 * dsh-livechat client: the voice assistant page of the right sidebar, its
 * entry in the conversation input, the mark on conversation messages the
 * assistant handed over, call controls in the session header while the page
 * is off screen, and a Settings section.
 */
import type { ComponentType } from 'react'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { MicCapture } from '../../../voice/src/client/capture.ts'
import { PcmPlayer } from '../../../voice/src/client/player.ts'
import { ADDED_MARK, REQUEST_PREFIX } from '../protocol.ts'
import { plainText } from '../text.ts'
import { liveApi, type WebRtcProvider } from './api.ts'
import { LiveController, type Observable } from './controller.ts'
import { LiveButton } from './LiveButton.tsx'
import { LivePanel } from './LivePanel.tsx'
import { LivePill } from './LivePill.tsx'
import { LiveSession, type SocketLike } from './live-session.ts'
import { DoubaoSession } from './doubao-session.ts'
import { ComputerLink } from './computer-link.ts'
import { HelperScreen } from './helper-screen.ts'
import { DisplayCapture } from './screen.ts'
import { QwenLiveSession } from './qwen-live-session.ts'
import { QwenSession } from './qwen-session.ts'
import { GeminiDuplexSession } from './gemini-duplex-session.ts'
import { GptLiveSession } from './gpt-live-session.ts'
import { RealtimeSession } from './realtime-session.ts'
import type { WebRtcDeps } from './webrtc-call.ts'
import { LiveSettingsPage } from './LiveSettingsPage.tsx'
import { en, NS, zh } from './locales.ts'
import { ADDED_ATTRIBUTE, AddedTag, addedText, REQUEST_ATTRIBUTE, SourceTag } from './SourceTag.tsx'
import css from './styles.css'

const STYLE_ID = 'dsh-livechat/styles'
/** Identity of the page type in the right sidebar: the key its body registers under. */
const PANEL_ID = '@onenightcarnival/dsh-livechat/assistant'
/** Tab kind of the voice assistant page. */
export const PANEL_KIND = 'dshLivechat'
const PANEL_SLOT = 'sidebar.right.pane.tab'
const INPUT_SLOT = 'conversation.input.right'
const INPUT_ID = 'dsh-livechat'
const SOURCE_SLOT = 'conversation.chat.user.before'
const TEXT_NODE_SLOT = 'conversation.user.text.node'
/** Id of the user text rule that turns the head of an added instruction into its mark. */
const ADDED_RULE = 'dshLivechatAdded'
const HEADER_SLOT = 'conversation.session.header.utilities'
const SETTINGS_SLOT = 'settings.section'
/** Settings section id; the toolkit bundle registers its nav icon under the same id. */
export const SETTINGS_ID = 'dsh-livechat-settings'
/** Time a conversation message stays highlighted after the voice record pointed at it. */
const FLASH_MS = 1600
/** Local storage key set once a call of the service connected over TCP candidates only. */
const TCP_KEYS = { gpt: 'dsh-livechat:gpt-tcp', gptlive: 'dsh-livechat:gpt-tcp', geminiduplex: 'dsh-livechat:gemini-tcp' }

/** Run a callback after a delay; the returned function cancels it. */
function later(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms)
  return () => { clearTimeout(timer) }
}

/** Connection of a WebRTC call. */
function webrtc(provider: WebRtcProvider): WebRtcDeps {
  return {
    answer: async (sdp, signal, memory, call) => await liveApi.answer(provider, sdp, signal, memory, call),
    tcpOnly: () => {
      try { return localStorage.getItem(TCP_KEYS[provider]) === '1' } catch { return false }
    },
    rememberTcp: () => {
      try { localStorage.setItem(TCP_KEYS[provider], '1') } catch { /* The next call tries UDP again. */ }
    },
    later,
  }
}

/** Services required before the controls register. */
export const inject = ['slots', 'locale', 'sessions', 'sidebarRight', 'sidebarRightTabs', 'uiConversation']

function WaveformIcon({ size = 26, className }: IconProps) {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 24 24" fill="none" stroke="#13AC89" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M4 10.5v3M8 7v10M12 4v16M16 8v8M20 10.5v3" />
    </svg>
  )
}

interface SessionRow {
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
  sidebarRight: {
    openTabIn(sessionId: string, kind: string): void
    registerCloseHandler(kind: string, handler: (sessionId: string) => void): () => void
  }
  uiConversation: {
    userText: {
      register(rule: {
        id: string
        order: number
        match(this: void, text: string, from: number): { id: string; start: number; end: number; data: Record<string, never> } | undefined
      }): () => void
    }
  }
  sidebarRightTabs: {
    register(definition: {
      id: string
      kind: string
      title: (address: string) => string
      guide?: ReadonlyArray<{ id: string; order: number; icon: ComponentType<IconProps>; title: () => string; description?: () => string }>
    }): () => void
  }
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

/** Scroll a mark of the conversation into view and highlight it for a moment. */
function reveal(mark: HTMLElement): true {
  mark.scrollIntoView({ block: 'center', behavior: 'smooth' })
  mark.dataset.flash = 'true'
  setTimeout(() => { delete mark.dataset.flash }, FLASH_MS)
  return true
}

/**
 * Bring a conversation message of the voice assistant into view.
 * @param request - request id of the message that opened the turn.
 * @param added - text of a message added to that work; the message that began the work is shown when it is not found.
 * @returns false when the message is not rendered.
 */
function jumpToMessage(request: string, added?: string): boolean {
  if (added !== undefined) {
    const wanted = added.replace(/\s+/g, '').slice(0, 80)
    // The latest message with that text is the one meant.
    const mark = [...document.querySelectorAll<HTMLElement>(`[${ADDED_ATTRIBUTE}]`)]
      .filter(element => addedText(element).replace(/\s+/g, '').startsWith(wanted))
      .at(-1)
    if (mark !== undefined) return reveal(mark)
  }
  const mark = [...document.querySelectorAll<HTMLElement>(`[${REQUEST_ATTRIBUTE}]`)].find(element => element.getAttribute(REQUEST_ATTRIBUTE) === request)
  return mark === undefined ? false : reveal(mark)
}

export function apply(ctx: ClientContext): void {
  injectStyles()
  const services = ctx as unknown as Services
  ctx.effect(() => services.locale.register(NS, { zh, en }), 'dsh-livechat: dictionaries')
  const t = services.locale.bind(NS)

  // The desktop client offers pages no display capture: its host runs a helper with the system's picker.
  const helperDesktop = globalThis.location?.protocol === 'dsh-app:' && /Windows|Macintosh/.test(navigator.userAgent)
  const displayCapture = typeof globalThis.navigator?.mediaDevices?.getDisplayMedia === 'function' ? (frameRate: number) => new DisplayCapture(frameRate) : undefined
  const controller = new LiveController({
    announcement: (event) => {
      const detail = plainText(event.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
      switch (event.kind) {
        case 'done': return [t('work.done'), detail].filter(Boolean).join(' ')
        case 'failed': return t('work.failed', { detail })
        case 'stopped': return t('work.stopped')
        case 'stuck': return t(detail === '' ? 'work.stuck' : 'work.stuck.dropped')
        case 'waiting': return t('work.waiting')
        default: return undefined
      }
    },
    createScreen: helperDesktop ? () => new HelperScreen() : displayCapture,
    openComputer: onEvent => new ComputerLink(onEvent),
    createCapture: () => new MicCapture(),
    createPlayer: onIdle => new PcmPlayer(onIdle),
    createSession: (events, provider, frameRate) => {
      if (provider === 'gpt') return new RealtimeSession(events, webrtc(provider))
      if (provider === 'gptlive') return new GptLiveSession(events, webrtc(provider), frameRate)
      if (provider === 'geminiduplex') return new GeminiDuplexSession(events, webrtc(provider), frameRate)
      if (provider === 'qwenlive') return new QwenLiveSession(events, later)
      if (provider === 'doubao') return new DoubaoSession(events)
      if (provider === 'qwen') return new QwenSession(events)
      return new LiveSession({
        ...events,
        ticket: async () => await liveApi.token(),
        open: url => new WebSocket(url) as unknown as SocketLike,
        now: () => Date.now(),
        delay: async (ms) => { await new Promise<void>((resolve) => { setTimeout(resolve, ms) }) },
      })
    },
    status: async () => await liveApi.status(),
    transcript: async session => await liveApi.transcript(session),
    appendTranscript: async (session, entries) => { await liveApi.appendTranscript(session, entries) },
    clearTranscript: async (session) => { await liveApi.clearTranscript(session) },
    work: async (session, after, waitMs, signal) => await liveApi.work(session, after, waitMs, signal),
    command: async (session, action, by, instruction) => {
      const { work, outcome } = await liveApi.command(session, action, by, instruction)
      return { work, outcome: outcome ?? 'none' }
    },
    isShown: sessionId => (services.sessions.list.getSnapshot().byId[sessionId]?.retainedBy?.mainView ?? 0) > 0,
    now: () => Date.now(),
    later,
  })
  ctx.effect(() => () => { controller.stop() }, 'dsh-livechat: controller')

  const openPanel = (sessionId: string): void => {
    try {
      services.sidebarRight.openTabIn(sessionId, PANEL_KIND)
    } catch { /* the session left the screen */ }
  }

  // The page type: one voice assistant page per session, opened by kind.
  ctx.effect(() => services.sidebarRightTabs.register({
    id: PANEL_ID,
    kind: PANEL_KIND,
    title: () => t('panel.title'),
    guide: [{ id: 'assistant', order: 60, icon: WaveformIcon, title: () => t('panel.title'), description: () => t('panel.description') }],
  }), 'dsh-livechat: page type')
  ctx.effect(() => services.slots.inject(PANEL_SLOT, () => services.slots.register({
    name: PANEL_SLOT,
    key: PANEL_ID,
    locale: NS,
    inject: () => ({ controller, jump: jumpToMessage }),
  }, LivePanel as ComponentType<never>)), 'dsh-livechat: page')
  // Closing the page ends the session's call.
  ctx.effect(() => services.sidebarRight.registerCloseHandler(PANEL_KIND, (sessionId) => {
    if (controller.getSnapshot().sessionId === sessionId) controller.stop()
  }), 'dsh-livechat: page close')

  ctx.effect(() => services.slots.inject(INPUT_SLOT, () => {
    if (services.slots.entries(INPUT_SLOT).some(entry => entry.options.id === INPUT_ID)) return () => undefined
    return services.slots.register({
      name: INPUT_SLOT,
      id: INPUT_ID,
      order: 46,
      locale: NS,
      inject: () => ({ controller, openPanel }),
    }, LiveButton as ComponentType<never>)
  }), 'dsh-livechat: input entry')

  // A conversation message the voice assistant handed over carries the request id prefix.
  ctx.effect(() => services.slots.inject(SOURCE_SLOT, () => services.slots.register({
    name: SOURCE_SLOT,
    locale: NS,
    select: (owner: { source?: unknown }) => {
      const { kind, rpcId } = (owner.source ?? {}) as { kind?: unknown; rpcId?: unknown }
      return kind === 'user' && typeof rpcId === 'string' && rpcId.startsWith(REQUEST_PREFIX) ? { request: rpcId } : null
    },
    inject: () => ({ controller, openPanel }),
  }, SourceTag as ComponentType<never>)), 'dsh-livechat: message source')

  // A message that joins a running turn has no seat above it: its leading text is shown as the mark.
  ctx.effect(() => services.uiConversation.userText.register({
    id: ADDED_RULE,
    order: 0,
    match: (text, from) => from === 0 && text.startsWith(ADDED_MARK) ? { id: ADDED_RULE, start: 0, end: ADDED_MARK.length, data: {} } : undefined,
  }), 'dsh-livechat: added instruction rule')
  ctx.effect(() => services.slots.inject(TEXT_NODE_SLOT, () => services.slots.register({
    name: TEXT_NODE_SLOT,
    key: ADDED_RULE,
    locale: NS,
    inject: () => ({ controller, openPanel }),
  }, AddedTag as ComponentType<never>)), 'dsh-livechat: added instruction mark')

  // While the page is off screen the header keeps the call and the work in reach.
  ctx.effect(() => services.slots.inject(HEADER_SLOT, () => services.slots.register({
    name: HEADER_SLOT,
    id: 'dsh-livechat',
    order: -8,
    locale: NS,
    inject: () => ({ controller, openPanel }),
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
