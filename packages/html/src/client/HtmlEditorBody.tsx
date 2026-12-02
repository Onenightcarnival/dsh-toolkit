/**
 * HTML preview: renders the file in a sandboxed iframe, turns picked elements
 * into chat input quotes and writes in-place text edits. `HtmlPreview` is the
 * host-neutral core; `HtmlEditorBody` adapts it to the kernel's document tab.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { CHANNEL, type BridgeMessage } from './bridge.ts'
import { decodeText } from './bytes.ts'
import { createInteractiveDocument, createStaticDocument } from './document.ts'
import type { Translate } from './locales.ts'
import { packAssets } from './pack.ts'
import { formatQuote, quoteSummary, type QuoteSummaryLike } from './quote.ts'
import { createReadRelative, sessionFileOf, type ReadRelated } from './read-relative.ts'
import { annotate, type AnnotatedDocument } from './source-map.ts'
import { useTabState, type TabStore } from './state.ts'
import { textReplacement } from './text-edit.ts'
import type { HtmlEditRequest, HtmlEditResponse } from '../protocol.ts'

/** Content the document owner hands the body. */
export type BodyContent = { readonly kind: 'bytes'; readonly data: Uint8Array } | { readonly kind: 'text' | 'renderer' }

/** Tab facts the body reads. */
export interface TabInfoLike {
  readonly tab: { readonly id: string; readonly signal: AbortSignal }
}

/** Services the plugin injects. */
export interface HtmlEditorInjected {
  readonly tabStore: TabStore
  readonly readRelated: ReadRelated
  /**
   * Insert a quote into a Session's chat input.
   * @param sessionId - Session that owns the input.
   * @param text - quote text for its number in the draft.
   * @param summary - composer display.
   * @returns whether the input accepted it.
   */
  readonly quote: (sessionId: string, text: (index: number) => string, summary: QuoteSummaryLike) => boolean
  /** Write one text edit through the host. */
  readonly edit: (request: HtmlEditRequest) => Promise<HtmlEditResponse>
}

/** Host-neutral preview input. */
export interface HtmlPreviewProps {
  readonly services: HtmlEditorInjected
  readonly t: Translate
  /** Key of the preview state in `services.tabStore`. */
  readonly stateKey: string
  /** Decoded file text; undefined when the file could not be decoded. */
  readonly text: string | undefined
  readonly sessionId: string
  /** The file's path as the dependency reader resolves relative paths against it. */
  readonly baseFile: string
  /** The file's path in quotes. */
  readonly quotePath: string
  /** Absolute path for the edit endpoint; undefined refuses saving. */
  readonly absolutePath: string | undefined
  /** Whether page scripts run when the tab has no own setting. */
  readonly scriptsDefault: boolean
  /** Preview lifetime: aborts dependency reads. */
  readonly lifetime: AbortSignal
  /** Receives every dependency path read or attempted during one build. */
  readonly onDependency?: (absolutePath: string) => void
  /** Receives the full dependency list after each build. */
  readonly onDependencies?: (absolutePaths: readonly string[]) => void
  /** A change rebuilds the document from the current text and dependencies. */
  readonly revision?: number
  /** Called when a save finds the file changed since `text` was read. */
  readonly onStale?: () => void
}

interface Notice {
  readonly text: string
  readonly tone: 'info' | 'error'
  readonly seq: number
}

const NOTICE_MS = 3000

/**
 * Render one HTML text with pick and text edit modes.
 * @param props - text, file facts, services and copy.
 * @returns the preview.
 */
export function HtmlPreview(props: HtmlPreviewProps): ReactNode {
  const { services, t, stateKey, sessionId, baseFile, quotePath, absolutePath, lifetime, onDependency, onDependencies, onStale } = props
  const { tabStore: store, readRelated, quote, edit } = services
  const state = useTabState(store, stateKey)
  const scripts = state.scripts ?? props.scriptsDefault
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [frame, setFrame] = useState<{ readonly url: string | undefined; readonly source: string }>()
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState<Notice>()
  // A saved edit applies to the shown text at once; a new text from the owner replaces it.
  const [saved, setSaved] = useState<{ readonly base: string; readonly text: string }>()
  const text = saved !== undefined && saved.base === props.text ? saved.text : props.text

  const decoded = useMemo((): { text: string; annotated: AnnotatedDocument } | undefined => {
    if (text === undefined) return undefined
    try {
      return { text, annotated: annotate(text) }
    } catch (error) {
      console.warn('[dsh-html] preview failed:', error)
      return undefined
    }
  }, [text])
  const editable = useMemo(() => decoded?.annotated.nodes.flatMap((node, index) => node.text === undefined ? [] : [index]) ?? [], [decoded])

  const report = useCallback((message: string, tone: Notice['tone'] = 'info'): void => {
    setNotice(previous => ({ text: message, tone, seq: (previous?.seq ?? 0) + 1 }))
  }, [])
  useEffect(() => {
    if (notice === undefined) return
    const timer = setTimeout(() => { setNotice(current => current?.seq === notice.seq ? undefined : current) }, NOTICE_MS)
    return () => { clearTimeout(timer) }
  }, [notice])

  // Build the iframe document; each text revision, script setting or forced rebuild replaces the browsing context.
  useEffect(() => {
    if (decoded === undefined) return
    const controller = new AbortController()
    const dependencies = new Set<string>()
    let url: string | undefined
    const readRelative = createReadRelative(readRelated, sessionId, baseFile, lifetime, (path) => {
      dependencies.add(path)
      onDependency?.(path)
    })
    void (async () => {
      try {
        const assets = await packAssets(decoded.annotated.html, readRelative, controller.signal)
        controller.signal.throwIfAborted()
        const html = scripts
          ? createInteractiveDocument(decoded.annotated.html, assets)
          : createStaticDocument(decoded.annotated.html, assets)
        url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
        setFrame({ url, source: decoded.text })
      } catch (error) {
        if (controller.signal.aborted) return
        console.warn('[dsh-html] preview failed:', error)
        setFrame({ url: undefined, source: decoded.text })
      } finally {
        if (!controller.signal.aborted && !lifetime.aborted) onDependencies?.([...dependencies])
      }
    })()
    return () => {
      controller.abort()
      if (url !== undefined) URL.revokeObjectURL(url)
    }
  }, [decoded, scripts, revision, props.revision, readRelated, sessionId, baseFile, lifetime, onDependency, onDependencies])

  const send = useCallback((message: Record<string, unknown>): void => {
    frameRef.current?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, '*')
  }, [])

  // Mode follows the toolbar; a new document receives it on `ready`.
  useEffect(() => {
    send({ type: 'mode', mode: state.mode, editable: state.mode === 'edit' ? editable : [] })
  }, [send, state.mode, editable])
  useEffect(() => {
    if (state.mode === 'edit' && decoded !== undefined && editable.length === 0) report(t('edit.none'))
  }, [state.mode, editable.length, decoded, report, t])

  const onPick = useCallback((message: Extract<BridgeMessage, { type: 'pick' }>): void => {
    if (decoded === undefined) return
    const node = message.node === null ? undefined : decoded.annotated.nodes[message.node]
    const picked = {
      path: quotePath,
      element: {
        selector: message.selector,
        label: message.label,
        text: message.text,
        ...(message.generated && message.rendered !== '' ? { rendered: message.rendered } : {}),
      },
      ...(node === undefined ? {} : { node }),
      source: decoded.text,
    }
    const accepted = quote(sessionId, index => formatQuote(picked, index), quoteSummary(picked))
    report(accepted ? t('quoted', { label: message.label }) : t('quote.failed'), accepted ? 'info' : 'error')
  }, [decoded, quotePath, sessionId, quote, report, t])

  const onEdit = useCallback((message: Extract<BridgeMessage, { type: 'edit' }>): void => {
    const nodeText = decoded?.annotated.nodes[message.node]?.text
    if (decoded === undefined || nodeText === undefined || text === undefined) return
    const change = textReplacement(decoded.text, nodeText, message.before, message.after)
    if (change === 'unchanged') return
    const rebuild = (): void => { setRevision(value => value + 1) }
    if (change === 'stale') {
      report(t('save.stale'), 'error')
      rebuild()
      return
    }
    if (absolutePath === undefined) {
      report(t('save.noPath'), 'error')
      rebuild()
      return
    }
    const base = props.text
    void edit({ path: absolutePath, ...change }).then((response) => {
      if (response.ok) {
        if (base !== undefined) {
          setSaved({ base, text: decoded.text.slice(0, change.start) + change.replacement + decoded.text.slice(change.end) })
        }
        report(t('saved'))
        return
      }
      report(response.code === 'conflict' ? t('save.conflict') : t('save.failed', { error: response.error }), 'error')
      rebuild()
      if (response.code === 'conflict') onStale?.()
    })
  }, [decoded, text, props.text, absolutePath, edit, report, t, onStale])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source === null || event.source !== frameRef.current?.contentWindow) return
      const message = event.data as BridgeMessage | null
      if (message === null || typeof message !== 'object' || message.channel !== CHANNEL) return
      switch (message.type) {
        case 'ready': {
          const current = store.get(stateKey)
          send({ type: 'mode', mode: current.mode, editable: current.mode === 'edit' ? editable : [] })
          if (current.scroll !== undefined) send({ type: 'scroll', ...current.scroll })
          break
        }
        case 'pick':
          if (store.get(stateKey).mode === 'pick') onPick(message)
          break
        case 'edit':
          if (store.get(stateKey).mode === 'edit') onEdit(message)
          break
        case 'escape':
          store.update(stateKey, { mode: 'view' })
          break
        case 'scroll':
          if (Number.isFinite(message.x) && Number.isFinite(message.y)) store.update(stateKey, { scroll: { x: message.x, y: message.y } })
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [store, stateKey, send, editable, onPick, onEdit])

  if (decoded === undefined || (frame !== undefined && frame.url === undefined)) {
    return <p className="dsh-html-status" role="alert">{t('failed')}</p>
  }
  if (frame?.source !== decoded.text || frame.url === undefined) {
    return <p className="dsh-html-status">{t('loading')}</p>
  }
  return (
    <div className="dsh-html-body" data-dsh-html-mode={state.mode}>
      <iframe
        ref={frameRef}
        key={frame.url}
        name={`dsh-html-${stateKey}`}
        className="dsh-html-frame"
        src={frame.url}
        sandbox="allow-scripts"
        title={t('frame')}
      />
      {state.mode !== 'view' && <div className="dsh-html-hint">{t(state.mode === 'pick' ? 'pick.hint' : 'edit.hint')}</div>}
      {notice !== undefined && <div key={notice.seq} className="dsh-html-notice" data-tone={notice.tone} role="status">{notice.text}</div>}
    </div>
  )
}

/** Kernel document body props: owner fields, standard hooks, copy and injected services. */
export interface HtmlEditorBodyProps extends HtmlEditorInjected {
  readonly content: BodyContent
  readonly resourceAddress: string
  readonly addResource: (address: string) => void
  readonly setResources: (addresses: readonly string[]) => void
  readonly sessionId: string
  readonly useTabInfo: () => TabInfoLike
  readonly useResource: (address: string) => { readonly value?: { readonly absolutePath?: string } | undefined }
  readonly useInteractivePreview: <T>(selector: (enabled: boolean) => T) => T
  readonly t: Translate
}

/**
 * Kernel document tab body: decodes the owner's bytes and keeps dependency
 * subscriptions on the tab.
 * @param props - document content, hooks, copy and services.
 * @returns the preview.
 */
export function HtmlEditorBody(props: HtmlEditorBodyProps): ReactNode {
  const { content, resourceAddress, addResource, setResources, sessionId, useTabInfo, useResource, useInteractivePreview, t, tabStore } = props
  const { tab } = useTabInfo()
  const scriptsDefault = useInteractivePreview(enabled => enabled)
  const absolutePath = useResource(resourceAddress).value?.absolutePath
  const services = useMemo<HtmlEditorInjected>(
    () => ({ tabStore, readRelated: props.readRelated, quote: props.quote, edit: props.edit }),
    [tabStore, props.readRelated, props.quote, props.edit],
  )
  const file = useMemo(() => sessionFileOf(resourceAddress), [resourceAddress])

  useEffect(() => {
    const signal = tab.signal
    const forget = (): void => { tabStore.forget(tab.id) }
    signal.addEventListener('abort', forget, { once: true })
    return () => { signal.removeEventListener('abort', forget) }
  }, [tabStore, tab.id, tab.signal])

  const data = content.kind === 'bytes' ? content.data : undefined
  const text = useMemo(() => {
    if (data === undefined) return undefined
    try {
      return decodeText(data)
    } catch (error) {
      console.warn('[dsh-html] preview failed:', error)
      return undefined
    }
  }, [data])
  const onDependency = useCallback((path: string): void => { addResource(sessionFileAddress(file.sessionId, path)) }, [addResource, file.sessionId])
  const onDependencies = useCallback((paths: readonly string[]): void => {
    setResources(paths.map(path => sessionFileAddress(file.sessionId, path)))
  }, [setResources, file.sessionId])

  if (content.kind !== 'bytes') return null
  return (
    <HtmlPreview
      services={services}
      t={t}
      stateKey={tab.id}
      text={text}
      sessionId={sessionId}
      baseFile={file.path}
      quotePath={file.path}
      absolutePath={absolutePath}
      scriptsDefault={scriptsDefault}
      lifetime={tab.signal}
      onDependency={onDependency}
      onDependencies={onDependencies}
    />
  )
}
