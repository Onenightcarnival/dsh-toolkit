/**
 * HTML preview: renders the file in a sandboxed iframe, turns picked elements
 * into chat input quotes, writes in-place edits and exports the document.
 * `HtmlPreview` is the host-neutral core; `HtmlEditorBody` adapts it to the
 * kernel's document tab.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { CHANNEL, type BridgeMessage } from './bridge.ts'
import { decodeText, encodeBase64 } from './bytes.ts'
import { tweakVariables, type TweakVariable } from './css-vars.ts'
import { createInteractiveDocument, createStaticDocument, previewScript } from './document.ts'
import { archiveFile, download, print, standaloneFile, stemOf } from './export.ts'
import { HtmlPanel, type InspectedElement } from './HtmlPanel.tsx'
import type { Translate } from './locales.ts'
import { attributeOperation, attributeValue, blockOperation, duplicateOperation, moveOperation, removeOperation, splice } from './operations.ts'
import { archivePath, isRelativeReference, packAssets } from './pack.ts'
import { formatQuote, quoteSummary, type QuoteSummaryLike } from './quote.ts'
import { createReadRelative, sessionFileOf, type ReadRelated } from './read-relative.ts'
import { annotate, type AnnotatedDocument } from './source-map.ts'
import { useTabState, VIEWPORT_WIDTH, type EditHistory, type ExportKind, type TabStore } from './state.ts'
import {
  IMAGE_EXTENSIONS, MAX_ASSET_BYTES,
  type HtmlAssetRequest, type HtmlAssetResponse, type HtmlEditOperation, type HtmlEditRequest, type HtmlEditResponse,
} from '../protocol.ts'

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
  /** Apply one edit through the host. */
  readonly edit: (request: HtmlEditRequest) => Promise<HtmlEditResponse>
  /** Store one image next to the HTML file through the host. */
  readonly upload: (request: HtmlAssetRequest) => Promise<HtmlAssetResponse>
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
  /** Absolute path for the host routes; undefined refuses saving. */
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

interface ApplyOptions {
  /** Whether the frame already shows the result, so it is not rebuilt. */
  readonly synced: boolean
  /** Notice after success. */
  readonly done: string
  /** Start offset, in the new text, of the element to select after a rebuild. */
  readonly target?: number
}

interface Selected {
  readonly node: number
  readonly label: string
  readonly style: string
  readonly computed: Readonly<Record<string, string>>
}

const NOTICE_MS = 3000
const HISTORY_LIMIT = 100
const OWN_TEXTS = 8
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
}

function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/**
 * Render one HTML text with pick, text edit and style modes.
 * @param props - text, file facts, services and copy.
 * @returns the preview.
 */
export function HtmlPreview(props: HtmlPreviewProps): ReactNode {
  const { services, t, stateKey, sessionId, baseFile, quotePath, absolutePath, lifetime, onDependency, onDependencies, onStale } = props
  const { tabStore: store, readRelated, quote, edit, upload } = services
  const state = useTabState(store, stateKey)
  const scripts = state.scripts ?? props.scriptsDefault
  const frameRef = useRef<HTMLIFrameElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  /** Text the mounted frame's DOM reflects, and the build inputs it was built with. */
  const shown = useRef<{ text: string; key: string; url: string }>(undefined)
  const busy = useRef(false)
  const [frame, setFrame] = useState<{ readonly url: string | undefined; readonly source: string }>()
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState<Notice>()
  // Texts this preview wrote: the newest stands until the owner hands a text outside the list.
  const [own, setOwn] = useState<{ readonly text: string; readonly known: readonly string[] }>()
  const [selected, setSelected] = useState<Selected>()
  const [stage, setStage] = useState({ width: 0, height: 0 })
  const text = own !== undefined && props.text !== undefined && (props.text === own.text || own.known.includes(props.text)) ? own.text : props.text

  const decoded = useMemo((): { text: string; annotated: AnnotatedDocument } | undefined => {
    if (text === undefined) return undefined
    try {
      return { text, annotated: annotate(text) }
    } catch (error) {
      console.warn('[dsh-html] preview failed:', error)
      return undefined
    }
  }, [text])
  const nodes = decoded?.annotated.nodes
  const editable = useMemo(() => nodes?.flatMap((node, index) => node.block === undefined ? [] : [index]) ?? [], [nodes])
  const variables = useMemo(
    () => state.tweaks && decoded !== undefined ? tweakVariables(decoded.text, decoded.annotated.nodes) : undefined,
    [state.tweaks, decoded],
  )
  const current = decoded !== undefined && frame?.source === decoded.text && frame.url !== undefined

  const report = useCallback((message: string, tone: Notice['tone'] = 'info'): void => {
    setNotice(previous => ({ text: message, tone, seq: (previous?.seq ?? 0) + 1 }))
  }, [])
  useEffect(() => {
    if (notice === undefined) return
    const timer = setTimeout(() => { setNotice(value => value?.seq === notice.seq ? undefined : value) }, NOTICE_MS)
    return () => { clearTimeout(timer) }
  }, [notice])

  // Build the iframe document. A text the frame already reflects after an in-place edit keeps the browsing context.
  const buildKey = `${String(scripts)}:${String(revision)}:${String(props.revision ?? 0)}`
  useEffect(() => {
    if (decoded === undefined) return
    if (shown.current?.text === decoded.text && shown.current.key === buildKey) return
    const controller = new AbortController()
    const dependencies = new Set<string>()
    const readRelative = createReadRelative(readRelated, sessionId, baseFile, lifetime, (path) => {
      dependencies.add(path)
      onDependency?.(path)
    })
    void (async () => {
      try {
        const assets = await packAssets(decoded.annotated.html, readRelative, controller.signal)
        controller.signal.throwIfAborted()
        const first = previewScript()
        const html = scripts
          ? createInteractiveDocument(decoded.annotated.html, assets, first)
          : createStaticDocument(decoded.annotated.html, assets, first)
        const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
        const previous = shown.current?.url
        shown.current = { text: decoded.text, key: buildKey, url }
        setFrame({ url, source: decoded.text })
        if (previous !== undefined) URL.revokeObjectURL(previous)
      } catch (error) {
        if (controller.signal.aborted) return
        console.warn('[dsh-html] preview failed:', error)
        if (shown.current !== undefined) URL.revokeObjectURL(shown.current.url)
        shown.current = undefined
        setFrame({ url: undefined, source: decoded.text })
      } finally {
        if (!controller.signal.aborted && !lifetime.aborted) onDependencies?.([...dependencies])
      }
    })()
    return () => { controller.abort() }
  }, [decoded, scripts, buildKey, readRelated, sessionId, baseFile, lifetime, onDependency, onDependencies])
  useEffect(() => () => {
    if (shown.current !== undefined) URL.revokeObjectURL(shown.current.url)
  }, [])

  useEffect(() => {
    const element = stageRef.current
    if (element === null) return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect !== undefined) setStage({ width: rect.width, height: rect.height })
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])

  const send = useCallback((message: Record<string, unknown>): void => {
    frameRef.current?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, '*')
  }, [])

  // Mode and selection follow the toolbar; a new document receives them on `ready`.
  useEffect(() => {
    send({ type: 'mode', mode: state.mode, editable: state.mode === 'edit' ? editable : [] })
  }, [send, state.mode, editable])
  useEffect(() => {
    if (state.mode === 'style') send({ type: 'select', node: state.selection ?? null })
  }, [send, state.mode, state.selection])
  useEffect(() => {
    if (state.mode === 'edit' && decoded !== undefined && editable.length === 0) report(t('edit.none'))
  }, [state.mode, editable.length, decoded, report, t])

  const rebuild = useCallback((): void => { setRevision(value => value + 1) }, [])

  const apply = useCallback(async (operation: HtmlEditOperation, options: ApplyOptions): Promise<boolean> => {
    if (decoded === undefined || busy.current) return false
    if (absolutePath === undefined) {
      report(t('save.noPath'), 'error')
      rebuild()
      return false
    }
    busy.current = true
    const base = decoded.text
    const history = store.get(stateKey).history
    const journal = operation.kind === 'undo' || operation.kind === 'redo'
    try {
      const response = await edit({ path: absolutePath, ...operation })
      if (!response.ok) {
        if (journal) {
          store.update(stateKey, { history: undefined })
          report(t('history.lost'), 'error')
        } else report(response.code === 'conflict' ? t('save.conflict') : t('save.failed', { error: response.error }), 'error')
        rebuild()
        if (response.code === 'conflict') onStale?.()
        return false
      }
      const next = splice(base, response)
      const valid: Pick<EditHistory, 'undo' | 'redo'> = history?.text === base ? history : { undo: [], redo: [] }
      const nextHistory: EditHistory = operation.kind === 'undo'
        ? { text: next, undo: valid.undo.slice(0, -1), redo: [...valid.redo, response.id] }
        : operation.kind === 'redo'
          ? { text: next, undo: [...valid.undo, response.id], redo: valid.redo.slice(0, -1) }
          : { text: next, undo: [...valid.undo, response.id].slice(-HISTORY_LIMIT), redo: [] }
      let selection = store.get(stateKey).selection
      if (options.synced && shown.current !== undefined) {
        shown.current = { ...shown.current, text: next }
        setFrame(value => value === undefined ? value : { ...value, source: next })
      } else {
        const target = options.target === undefined ? -1 : annotate(next).nodes.findIndex(node => node.start === options.target)
        selection = target === -1 ? undefined : target
        setSelected(undefined)
      }
      setOwn(previous => ({ text: next, known: [...(previous?.known ?? []), base].slice(-OWN_TEXTS) }))
      store.update(stateKey, { history: nextHistory, selection })
      report(options.done)
      return true
    } finally {
      busy.current = false
    }
  }, [decoded, absolutePath, store, stateKey, edit, report, rebuild, onStale, t])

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
    const block = decoded?.annotated.nodes[message.node]?.block
    if (decoded === undefined || block === undefined) return
    const operation = blockOperation(decoded.text, block, message.before, message.after)
    if (operation === 'unchanged') return
    if (operation === 'stale' || operation === 'restructured') {
      report(t(operation === 'stale' ? 'save.stale' : 'save.restructured'), 'error')
      rebuild()
      return
    }
    void apply(operation, { synced: true, done: t('saved') })
  }, [decoded, apply, report, rebuild, t])

  const undo = useCallback((): void => {
    const id = store.get(stateKey).history?.undo.at(-1)
    if (id !== undefined) void apply({ kind: 'undo', id }, { synced: false, done: t('undone') })
  }, [store, stateKey, apply, t])
  const redo = useCallback((): void => {
    const id = store.get(stateKey).history?.redo.at(-1)
    if (id !== undefined) void apply({ kind: 'redo', id }, { synced: false, done: t('redone') })
  }, [store, stateKey, apply, t])

  const exportAs = useCallback((kind: ExportKind): void => {
    if (text === undefined) return
    const name = baseName(baseFile)
    const stem = stemOf(baseFile)
    void (async () => {
      try {
        const assets = await packAssets(text, createReadRelative(readRelated, sessionId, baseFile, lifetime, () => {}), lifetime)
        if (kind === 'print') {
          print(text, assets, scripts)
          report(t('export.printing'))
        } else if (kind === 'standalone') {
          const file = `${stem}.standalone.html`
          download(file, standaloneFile(text, assets), 'text/html;charset=utf-8')
          report(t('export.done', { name: file }))
        } else {
          const file = `${stem}.zip`
          const archive = archiveFile(name === '' ? 'index.html' : name, text, assets)
          download(file, archive.data, 'application/zip')
          report(archive.skipped === 0 ? t('export.done', { name: file }) : t('export.skipped', { name: file, count: archive.skipped }))
        }
      } catch (error) {
        if (!lifetime.aborted) report(t('export.failed', { error: error instanceof Error ? error.message : String(error) }), 'error')
      }
    })()
  }, [text, baseFile, readRelated, sessionId, lifetime, scripts, report, t])

  useEffect(() => store.provide(stateKey, { undo, redo, export: exportAs }), [store, stateKey, undo, redo, exportAs])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source === null || event.source !== frameRef.current?.contentWindow) return
      const message = event.data as BridgeMessage | null
      if (message === null || typeof message !== 'object' || message.channel !== CHANNEL) return
      const tab = store.get(stateKey)
      switch (message.type) {
        case 'ready':
          send({ type: 'mode', mode: tab.mode, editable: tab.mode === 'edit' ? editable : [] })
          if (tab.scroll !== undefined) send({ type: 'scroll', ...tab.scroll })
          if (tab.mode === 'style') send({ type: 'select', node: tab.selection ?? null })
          break
        case 'pick':
          if (tab.mode === 'pick' && current) onPick(message)
          break
        case 'edit':
          if (tab.mode === 'edit' && current) onEdit(message)
          break
        case 'select':
          if (tab.mode !== 'style' || !current) break
          setSelected(message.node === null ? undefined : { node: message.node, label: message.label, style: message.style, computed: message.computed })
          if (tab.selection !== (message.node ?? undefined)) store.update(stateKey, { selection: message.node ?? undefined })
          break
        case 'history':
          if (message.direction === 'undo') undo()
          else redo()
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
  }, [store, stateKey, send, editable, current, onPick, onEdit, undo, redo])

  const selection = state.mode === 'style' && current && selected !== undefined && selected.node === state.selection ? selected : undefined
  const selectedNode = selection === undefined ? undefined : nodes?.[selection.node]
  const inspected = useMemo((): InspectedElement | undefined => {
    if (decoded === undefined || selection === undefined || selectedNode === undefined) return undefined
    return {
      node: selection.node,
      label: selection.label,
      tag: selectedNode.tag,
      style: selection.style,
      computed: selection.computed,
      canMoveUp: moveOperation(decoded.text, decoded.annotated.nodes, selection.node, -1) !== undefined,
      canMoveDown: moveOperation(decoded.text, decoded.annotated.nodes, selection.node, 1) !== undefined,
      movable: selectedNode.movable,
      ...(selectedNode.tag === 'img' ? { alt: attributeValue(decoded.text, selectedNode, 'alt') ?? '' } : {}),
    }
  }, [decoded, selection, selectedNode])

  const previewStyle = useCallback((node: number, style: string): void => { send({ type: 'style', node, value: style }) }, [send])
  const commitStyle = useCallback((node: number, style: string): void => {
    const target = decoded?.annotated.nodes[node]
    const operation = decoded === undefined || target === undefined ? undefined : attributeOperation(decoded.text, target, 'style', style === '' ? null : style)
    if (operation === undefined) return
    void apply(operation, { synced: true, done: t('saved') }).then((saved) => {
      if (!saved) return
      setSelected(value => value?.node === node ? { ...value, style } : value)
      send({ type: 'select', node })
    })
  }, [decoded, apply, send, t])
  const structural = useCallback((kind: 'up' | 'down' | 'duplicate' | 'remove'): void => {
    if (decoded === undefined || selection === undefined || selectedNode === undefined) return
    const source = decoded.text
    const planned: { operation: HtmlEditOperation; target?: number } | undefined = kind === 'remove'
      ? { operation: removeOperation(source, selectedNode) }
      : kind === 'duplicate'
        ? duplicateOperation(source, selectedNode)
        : moveOperation(source, decoded.annotated.nodes, selection.node, kind === 'up' ? -1 : 1)
    if (planned === undefined || !selectedNode.movable) return
    const done = t(kind === 'remove' ? 'removed' : kind === 'duplicate' ? 'duplicated' : 'moved', { label: selection.label })
    void apply(planned.operation, { synced: false, done, ...(planned.target === undefined ? {} : { target: planned.target }) })
  }, [decoded, selection, selectedNode, apply, t])
  const replaceImage = useCallback((file: File): void => {
    if (decoded === undefined || selection === undefined || selectedNode === undefined) return
    const extension = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
    const type = IMAGE_TYPES[extension]
    if (type === undefined || !(IMAGE_EXTENSIONS as readonly string[]).includes(extension)) {
      report(t('image.type'), 'error')
      return
    }
    if (file.size > MAX_ASSET_BYTES) {
      report(t('image.large'), 'error')
      return
    }
    if (absolutePath === undefined) {
      report(t('save.noPath'), 'error')
      return
    }
    const reference = attributeValue(decoded.text, selectedNode, 'src') ?? ''
    const path = isRelativeReference(reference) ? archivePath(reference) : undefined
    const directory = path === undefined ? '' : path.split('/').slice(0, -1).join('/')
    void (async () => {
      const data = encodeBase64(new Uint8Array(await file.arrayBuffer()))
      const stored = await upload({ path: absolutePath, directory, name: file.name, data })
      if (!stored.ok) {
        report(t('image.failed', { error: stored.error }), 'error')
        return
      }
      const operation = attributeOperation(decoded.text, selectedNode, 'src', stored.reference.replace(/[%#? ]/gu, character => encodeURIComponent(character)))
      if (operation === undefined) return
      send({ type: 'attribute', node: selection.node, name: 'src', value: `data:${type};base64,${data}` })
      await apply(operation, { synced: true, done: t('image.replaced', { name: stored.reference }) })
    })()
  }, [decoded, selection, selectedNode, absolutePath, upload, apply, send, report, t])
  const commitAlt = useCallback((value: string): void => {
    if (decoded === undefined || selection === undefined || selectedNode === undefined) return
    if (value === (attributeValue(decoded.text, selectedNode, 'alt') ?? '')) return
    const operation = attributeOperation(decoded.text, selectedNode, 'alt', value)
    if (operation === undefined) return
    send({ type: 'attribute', node: selection.node, name: 'alt', value })
    void apply(operation, { synced: true, done: t('saved') })
  }, [decoded, selection, selectedNode, apply, send, t])
  const previewVariable = useCallback((name: string, value: string): void => { send({ type: 'variable', name, value }) }, [send])
  const commitVariable = useCallback((variable: TweakVariable, value: string): void => {
    void apply(
      { kind: 'text', changes: [{ start: variable.start, end: variable.end, expected: variable.value, replacement: value }] },
      { synced: true, done: t('saved') },
    )
  }, [apply, t])

  // Frame geometry: a device viewport keeps its CSS width and scales down to the stage.
  const preset = state.viewport === 'auto' ? undefined : VIEWPORT_WIDTH[state.viewport]
  const measured = stage.width > 0 && stage.height > 0
  const scale = state.zoom === 'fit' ? (preset === undefined || !measured ? 1 : Math.min(1, stage.width / preset)) : state.zoom
  const plain = preset === undefined && scale === 1
  const width = preset ?? stage.width / scale
  const height = stage.height / scale
  const canvasStyle: CSSProperties | undefined = plain || !measured ? undefined : { width: width * scale, height: height * scale }
  const frameStyle: CSSProperties | undefined = plain || !measured ? undefined : { width, height, transform: `scale(${String(scale)})` }

  const failed = decoded === undefined || (frame !== undefined && frame.url === undefined && frame.source === decoded.text)
  const panel = (variables !== undefined || state.mode === 'style') && !failed
  return (
    <div className="dsh-html-body" data-dsh-html-mode={state.mode}>
      <div className="dsh-html-main">
        <div className="dsh-html-view">
          <div ref={stageRef} className="dsh-html-stage" data-device={preset === undefined ? undefined : state.viewport}>
            {failed
              ? <p className="dsh-html-status" role="alert">{t('failed')}</p>
              : frame?.url === undefined
                ? <p className="dsh-html-status">{t('loading')}</p>
                : (
                  <div className="dsh-html-canvas" style={canvasStyle}>
                    <iframe
                      ref={frameRef}
                      key={frame.url}
                      name={`dsh-html-${stateKey}`}
                      className="dsh-html-frame"
                      style={frameStyle}
                      src={frame.url}
                      sandbox="allow-scripts"
                      title={t('frame')}
                    />
                  </div>
                )}
          </div>
          {state.mode !== 'view' && !failed && <div className="dsh-html-hint">{t(state.mode === 'pick' ? 'pick.hint' : state.mode === 'edit' ? 'edit.hint' : 'style.hint')}</div>}
          {notice !== undefined && <div key={notice.seq} className="dsh-html-notice" data-tone={notice.tone} role="status">{notice.text}</div>}
        </div>
        {panel && (
          <HtmlPanel
            t={t}
            variables={variables}
            previewVariable={previewVariable}
            commitVariable={commitVariable}
            inspector={state.mode !== 'style'
              ? undefined
              : {
                element: inspected,
                previewStyle,
                commitStyle,
                move: (direction) => { structural(direction === -1 ? 'up' : 'down') },
                duplicate: () => { structural('duplicate') },
                remove: () => { structural('remove') },
                replaceImage,
                commitAlt,
              }}
          />
        )}
      </div>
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
  const file = useMemo(() => sessionFileOf(resourceAddress), [resourceAddress])
  // The edit route writes files of this machine: a file on an execution host is read there and not edited.
  const resolvedPath = useResource(resourceAddress).value?.absolutePath
  const absolutePath = file.hostId === undefined ? resolvedPath : undefined
  const readFrom = props.readRelated
  const readRelated = useCallback<HtmlEditorInjected['readRelated']>(
    (session, relativePath, baseFile, signal) => readFrom(session, relativePath, baseFile, signal, file.hostId),
    [readFrom, file.hostId],
  )
  const services = useMemo<HtmlEditorInjected>(
    () => ({ tabStore, readRelated, quote: props.quote, edit: props.edit, upload: props.upload }),
    [tabStore, readRelated, props.quote, props.edit, props.upload],
  )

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
  const onDependency = useCallback((path: string): void => { addResource(sessionFileAddress(file.sessionId, path, file.hostId)) }, [addResource, file.sessionId, file.hostId])
  const onDependencies = useCallback((paths: readonly string[]): void => {
    setResources(paths.map(path => sessionFileAddress(file.sessionId, path, file.hostId)))
  }, [setResources, file.sessionId, file.hostId])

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
