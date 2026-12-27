/**
 * dsh-html client: an HTML implementation for the right sidebar's document
 * preview. It takes precedence over the built-in HTML preview, which stays
 * available in the preview's viewer menu. With dsh-better-sidebar, which opens
 * files in its own editor tabs, it also registers as that sidebar's HTML viewer.
 */
import type { ComponentType, ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { HTML_ASSET_API, HTML_EDIT_API, HTML_EXTENSIONS, type HtmlAssetResponse, type HtmlEditResponse, type HtmlFailure } from '../protocol.ts'
import { HtmlEditorAction } from './HtmlEditorAction.tsx'
import { HtmlEditorBody, type HtmlEditorInjected } from './HtmlEditorBody.tsx'
import { en, NS, zh } from './locales.ts'
import { nextQuoteIndex, type QuoteSummaryLike } from './quote.ts'
import type { ReadRelated } from './read-relative.ts'
import type { ResourcesLike } from './file-watch.ts'
import { SidebarViewer, type SidebarViewerProps } from './SidebarViewer.tsx'
import { TabStore } from './state.ts'
import css from './styles.css'

/** Implementation id: document preview registration and keyed slot entries. */
export const HTML_EDITOR_ID = '@onenightcarnival/dsh-html/editor'

const STYLE_ID = 'dsh-html/styles'

/** better-sidebar viewer priority: above its built-in viewers (0). */
const SIDEBAR_VIEWER_PRIORITY = 10

/** Services required before the preview registers. */
export const inject = ['slots', 'locale', 'documentPreviews', 'remote', 'remote:workspaceFiles', 'configForms', 'sessions', 'resources']

interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface SessionInputLike {
  readonly state: Observable<{ readonly draft: string }>
  insertQuote(text: string, summary?: QuoteSummaryLike): boolean
  focus(): void
}

interface Services {
  slots: {
    inject(key: string, callback: () => () => void): () => void
    register(options: Record<string, unknown>, component: ComponentType<never>): () => void
  }
  locale: {
    register(ns: string, dicts: unknown): () => void
    bind(ns: string): (key: string, values?: Record<string, string | number>) => string
  }
  documentPreviews: {
    register(definition: {
      id: string
      extensions: readonly string[]
      priority: 'extension'
      title: () => string
      loading: 'bytes-complete'
      wrap: boolean
    }): () => void
  }
  remote: {
    workspaceFiles: {
      readBytes(sessionId: string, location: { path: string; hostId?: string }, options: { baseFile: string }, signal: AbortSignal): ReturnType<ReadRelated>
    }
  }
  configForms: { developerTools: { enabled: Observable<boolean> } }
  resources: ResourcesLike
  sessions: {
    scope(sessionId: string): { get(name: 'conversation'): { input: { for(scope: unknown): SessionInputLike } } | undefined } | undefined
  }
}

/** The dsh-better-sidebar service surface this plugin uses. */
interface BetterSidebarLike {
  registerFileViewer(descriptor: {
    id: string
    title: () => string
    icon: (size: number) => ReactNode
    exts: readonly string[]
    priority: number
    fetchStrategy: 'fsRead'
    component: (props: SidebarViewerProps) => ReactNode
  }): () => void
}

function ViewerIcon({ size }: { readonly size: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M2.5 10v2.5a1 1 0 0 0 1 1H6" />
      <path d="m8 8 6 2.2-2.6 1.2L10.2 14z" />
    </svg>
  )
}

function injectStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-html'
  tag.dataset.pluginCss = STYLE_ID
  tag.textContent = css
  document.head.appendChild(tag)
}

/**
 * Post a JSON request to a host route.
 * @param route - route path.
 * @param request - request body.
 * @returns the route's response body; transport failures become an `unwritable` failure.
 */
async function post<Response extends { ok: true } | HtmlFailure>(route: string, request: unknown): Promise<Response | HtmlFailure> {
  try {
    const response = await fetch(route, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    })
    const body = await response.json() as Response | HtmlFailure | null
    if (typeof body === 'object' && body !== null && 'ok' in body) return body
    return { ok: false, code: 'unwritable', error: `HTTP ${String(response.status)}` }
  } catch (error) {
    return { ok: false, code: 'unwritable', error: error instanceof Error ? error.message : String(error) }
  }
}

export function apply(ctx: ClientContext): void {
  injectStyles()
  const services = ctx as unknown as Services
  ctx.effect(() => services.locale.register(NS, { zh, en }), 'dsh-html: dictionaries')
  const t = services.locale.bind(NS)
  ctx.effect(() => services.documentPreviews.register({
    id: HTML_EDITOR_ID,
    extensions: HTML_EXTENSIONS,
    priority: 'extension',
    title: () => t('title'),
    loading: 'bytes-complete',
    wrap: false,
  }), 'dsh-html: preview definition')

  const store = new TabStore()
  const interactivePreview = services.configForms.developerTools.enabled
  const injected: HtmlEditorInjected = {
    tabStore: store,
    readRelated: (sessionId, relativePath, baseFile, signal, hostId) =>
      services.remote.workspaceFiles.readBytes(sessionId, hostId === undefined ? { path: relativePath } : { hostId, path: relativePath }, { baseFile }, signal),
    quote: (sessionId, text, summary) => {
      const scope = services.sessions.scope(sessionId)
      const conversation = scope?.get('conversation')
      if (scope === undefined || conversation === undefined) return false
      const input = conversation.input.for(scope)
      if (!input.insertQuote(text(nextQuoteIndex(input.state.getSnapshot().draft)), summary)) return false
      input.focus()
      return true
    },
    edit: request => post<Extract<HtmlEditResponse, { ok: true }>>(HTML_EDIT_API, request),
    upload: request => post<Extract<HtmlAssetResponse, { ok: true }>>(HTML_ASSET_API, request),
  }

  ctx.effect(() => services.slots.inject('sidebar.right.tab.document', () => services.slots.register({
    name: 'sidebar.right.tab.document',
    key: HTML_EDITOR_ID,
    locale: NS,
    inject: () => ({ ...injected, hooks: { interactivePreview } }),
  }, HtmlEditorBody as ComponentType<never>)), 'dsh-html: preview body')

  ctx.effect(() => services.slots.inject('sidebar.right.tab.document.action', () => services.slots.register({
    name: 'sidebar.right.tab.document.action',
    key: HTML_EDITOR_ID,
    locale: NS,
    inject: () => ({ tabStore: store, hooks: { interactivePreview } }),
  }, HtmlEditorAction as ComponentType<never>)), 'dsh-html: preview toolbar')

  ctx.inject(['betterSidebar'], (sidebarCtx) => {
    const sidebar = (sidebarCtx as unknown as { betterSidebar: BetterSidebarLike }).betterSidebar
    sidebarCtx.effect(() => sidebar.registerFileViewer({
      id: HTML_EDITOR_ID,
      title: () => t('title'),
      icon: size => <ViewerIcon size={size} />,
      exts: HTML_EXTENSIONS,
      priority: SIDEBAR_VIEWER_PRIORITY,
      fetchStrategy: 'fsRead',
      component: props => <SidebarViewer {...props} services={injected} t={t} interactivePreview={interactivePreview} resources={services.resources} />,
    }), 'dsh-html: better-sidebar viewer')
  })
}
