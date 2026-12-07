/**
 * dsh-voice client: a voice mode control in the conversation input and a
 * settings section. While voice mode is on, speech becomes the next prompt of
 * the session and the reply is spoken.
 */
import type { ComponentType } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { voiceApi } from './api.ts'
import { MicCapture } from './capture.ts'
import { VoiceController, type FeedChange, type Observable, type SessionPort } from './controller.ts'
import { en, NS, zh } from './locales.ts'
import { SpeechQueue } from './speech-queue.ts'
import { VoiceButton } from './VoiceButton.tsx'
import { VoiceSettingsPage } from './VoiceSettingsPage.tsx'
import css from './styles.css'

const STYLE_ID = 'dsh-voice/styles'
const INPUT_SLOT = 'conversation.input.right'
const INPUT_ID = 'dsh-voice'
const SETTINGS_SLOT = 'settings.section'
/** Settings section id; the toolkit bundle registers its nav icon under the same id. */
export const SETTINGS_ID = 'dsh-voice-settings'

/** Services required before the control registers. */
export const inject = ['slots', 'locale', 'sessions']

interface ConversationLike {
  send(text: string): Promise<void>
  cancel(): Promise<void>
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
  }
  sessions: {
    binding(sessionId: string): {
      readonly session: Observable<{ readonly running: boolean }>
      readonly eventSource: Observable<{ readonly change: FeedChange }>
    } | undefined
    scope(sessionId: string): { get(name: 'conversation'): ConversationLike | undefined } | undefined
  }
}

function injectStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-voice'
  tag.dataset.pluginCss = STYLE_ID
  tag.textContent = css
  document.head.appendChild(tag)
}

export function apply(ctx: ClientContext): void {
  injectStyles()
  const services = ctx as unknown as Services
  ctx.effect(() => services.locale.register(NS, { zh, en }), 'dsh-voice: dictionaries')

  const controller = new VoiceController({
    createCapture: () => new MicCapture(),
    createSpeech: options => new SpeechQueue(options),
    status: async () => await voiceApi.status(),
    transcribe: async (wav, signal) => await voiceApi.transcribe(wav, signal),
  })
  ctx.effect(() => () => { controller.stop() }, 'dsh-voice: controller')

  const portOf = (sessionId: string): SessionPort | undefined => {
    const binding = services.sessions.binding(sessionId)
    const conversation = services.sessions.scope(sessionId)?.get('conversation')
    if (binding === undefined || conversation === undefined) return undefined
    return {
      running: () => binding.session.getSnapshot().running,
      onRunning: listener => binding.session.subscribe(listener),
      feed: binding.eventSource,
      send: async (text) => { await conversation.send(text) },
      cancel: async () => { await conversation.cancel() },
    }
  }

  /** Register one list-slot entry; an entry of the same id from another copy of this plugin stays the only one. */
  const mount = (slot: string, options: Record<string, unknown>, component: ComponentType<never>, label: string): void => {
    ctx.effect(() => services.slots.inject(slot, () => {
      if (services.slots.entries(slot).some(entry => entry.options.id === options.id)) return () => undefined
      return services.slots.register({ name: slot, locale: NS, ...options }, component)
    }), `dsh-voice: ${label}`)
  }

  mount(INPUT_SLOT, { id: INPUT_ID, order: 50, inject: () => ({ controller, portOf }) }, VoiceButton as ComponentType<never>, 'input control')
  const t = services.locale.bind(NS)
  mount(SETTINGS_SLOT, {
    id: SETTINGS_ID,
    order: 140,
    label: () => t('settings.title'),
    inject: () => ({ api: voiceApi }),
  }, VoiceSettingsPage as ComponentType<never>, 'settings section')
}
