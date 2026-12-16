/**
 * dsh-evolve client: the Evolve page of the right sidebar, its entry in the
 * conversation input, the change notice below an answer, the body of proposal cards, and a Settings section.
 */
import type { ComponentType } from 'react'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createStore, evolveApi, type PageModules } from './api.ts'
import { ChangeNotice } from './ChangeNotice.tsx'
import { EvolveButton } from './EvolveButton.tsx'
import { EvolvePanel } from './EvolvePanel.tsx'
import { EvolveSettings } from './EvolveSettings.tsx'
import { BranchIcon } from './icons.tsx'
import { en, NS, zh } from './locales.ts'
import { ProposalCard } from './ProposalCard.tsx'
import { CREATE_ACTION, IMPROVE_ACTION } from '../card-fields.ts'
import css from './styles.css'

const STYLE_ID = 'dsh-evolve/styles'
/** Identity of the page type in the right sidebar: the key its body registers under. */
const PANEL_ID = '@onenightcarnival/dsh-evolve/page'
/** Tab kind of the Evolve page. */
export const PANEL_KIND = 'dshEvolve'
const PANEL_SLOT = 'sidebar.right.pane.tab'
const INPUT_SLOT = 'conversation.input.right'
const INPUT_ID = 'dsh-evolve'
const NOTICE_SLOT = 'conversation.chat.turnTail'
const NOTICE_ID = 'dsh-evolve'
const SETTINGS_SLOT = 'settings.section'
/** Settings section id; the toolkit bundle registers its nav icon under the same id. */
export const SETTINGS_ID = 'dsh-evolve-settings'

/** Services required before the surfaces register. */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs']

function EvolveIcon(props: IconProps) {
  return <BranchIcon {...props} color="#9975EE" />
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
  sidebarRight: { openTabIn(sessionId: string, kind: string): void }
  sidebarRightTabs: {
    register(definition: {
      id: string
      kind: string
      title: (address: string) => string
      guide?: ReadonlyArray<{ id: string; order: number; icon: ComponentType<IconProps>; title: () => string; description?: () => string }>
    }): () => void
  }
}

/** The page's module system, reduced to what comparing revisions needs. */
interface ModuleSystem {
  manifest: { modules: ReadonlyArray<{ id: string; rev: string }> }
  entries: { state: { getSnapshot(): { failures: ReadonlyArray<{ id: string; message: string }> } } }
}

function injectStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-evolve'
  tag.dataset.pluginCss = STYLE_ID
  tag.textContent = css
  document.head.appendChild(tag)
}

export function apply(ctx: ClientContext): void {
  injectStyles()
  const services = ctx as unknown as Services
  ctx.effect(() => services.locale.register(NS, { zh, en }), 'dsh-evolve: dictionaries')
  const t = services.locale.bind(NS)
  const store = createStore()
  // The host names the review task in the interface language: each state read compares the two and reports a difference.
  let reporting = false
  ctx.effect(() => store.subscribe(() => {
    const configured = store.getSnapshot().config?.language
    const language = document.documentElement.lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
    if (configured === undefined || configured === language || reporting) return
    reporting = true
    void evolveApi.config({ language }).catch(() => undefined).finally(() => { reporting = false })
  }), 'dsh-evolve: interface language')

  // The page's own module table: which revision of each client half it runs, and which it could not load.
  const modules = (ctx as unknown as { get(name: 'modules'): ModuleSystem | undefined }).get('modules')
  const page: PageModules = {
    revision: (name) => { try { return modules?.manifest.modules.find(row => row.id === name)?.rev } catch { return undefined } },
    failure: (name) => { try { return modules?.entries.state.getSnapshot().failures.find(failure => failure.id === name)?.message } catch { return undefined } },
    reload: () => { window.location.reload() },
  }

  const openPanel = (sessionId: string): void => {
    try {
      services.sidebarRight.openTabIn(sessionId, PANEL_KIND)
    } catch { /* the session left the screen */ }
  }

  // The page type: one Evolve page per session, opened by kind.
  ctx.effect(() => services.sidebarRightTabs.register({
    id: PANEL_ID,
    kind: PANEL_KIND,
    title: () => t('panel.title'),
    guide: [{ id: 'evolve', order: 62, icon: EvolveIcon, title: () => t('panel.title'), description: () => t('panel.description') }],
  }), 'dsh-evolve: page type')
  ctx.effect(() => services.slots.inject(PANEL_SLOT, () => services.slots.register({
    name: PANEL_SLOT,
    key: PANEL_ID,
    locale: NS,
    inject: () => ({ api: evolveApi, store, page }),
  }, EvolvePanel as ComponentType<never>)), 'dsh-evolve: page')

  ctx.effect(() => services.slots.inject(INPUT_SLOT, () => {
    if (services.slots.entries(INPUT_SLOT).some(entry => entry.options.id === INPUT_ID)) return () => undefined
    return services.slots.register({
      name: INPUT_SLOT,
      id: INPUT_ID,
      order: 47,
      locale: NS,
      inject: () => ({ store, openPanel }),
    }, EvolveButton as ComponentType<never>)
  }), 'dsh-evolve: input entry')

  // Below an answer: the changes its turn submitted.
  ctx.effect(() => services.slots.inject(NOTICE_SLOT, () => services.slots.register({
    name: NOTICE_SLOT,
    id: NOTICE_ID,
    locale: NS,
    inject: (sessionId: string) => ({ sessionId, api: evolveApi, store, openPanel }),
  }, ChangeNotice as ComponentType<never>)), 'dsh-evolve: change notice')

  // Proposal cards: the kernel's card frame renders this body for both kinds.
  ctx.inject(['actionCards'], (scope) => {
    const { actionCards } = scope as unknown as { actionCards: { register(descriptor: { action: string; locale: string; Body: ComponentType<never> }): () => void } }
    for (const action of [CREATE_ACTION, IMPROVE_ACTION]) {
      scope.effect(() => actionCards.register({ action, locale: NS, Body: ProposalCard as ComponentType<never> }), `dsh-evolve: card body ${action}`)
    }
  })

  ctx.effect(() => services.slots.inject(SETTINGS_SLOT, () => {
    if (services.slots.entries(SETTINGS_SLOT).some(entry => entry.options.id === SETTINGS_ID)) return () => undefined
    return services.slots.register({
      name: SETTINGS_SLOT,
      id: SETTINGS_ID,
      order: 152,
      label: () => t('settings.title'),
      locale: NS,
      inject: () => ({ api: evolveApi }),
    }, EvolveSettings as ComponentType<never>)
  }), 'dsh-evolve: settings section')
}
