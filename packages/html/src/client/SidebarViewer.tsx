/**
 * HTML editor as a dsh-better-sidebar file viewer. better-sidebar opens files
 * in its own editor tabs, so the kernel document preview never mounts there;
 * this viewer renders the same preview with its own toolbar row and follows
 * changes of the file and its local dependencies through the kernel's file resources.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { decodeText } from './bytes.ts'
import { watchFiles, type ResourcesLike } from './file-watch.ts'
import { HtmlToolbar } from './HtmlEditorAction.tsx'
import { HtmlPreview, type HtmlEditorInjected } from './HtmlEditorBody.tsx'
import type { Translate } from './locales.ts'
import { absoluteOf, quotePathOf } from './viewer-path.ts'

/** Observable host value. */
export interface ObservableLike<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** The FileViewerProps fields this viewer reads. */
export interface SidebarViewerProps {
  readonly scope: { readonly sessionId: string; readonly cwd?: string }
  readonly path: string
  /** Decoded text; absent above better-sidebar's editable size. */
  readonly content?: string
  readonly line?: number
  readonly onLineConsumed?: () => void
  readonly onToolbarState?: (state: {
    modes: boolean
    mode: 'preview' | 'edit'
    dirty: boolean
    editable: boolean
    saveState: 'idle' | 'saving' | 'saved' | 'failed'
  }) => void
  readonly onToolbarControls?: (controls: { setMode(mode: 'preview' | 'edit'): void; save(): void } | null) => void
}

/** Services bound at registration. */
export interface SidebarViewerInjected {
  readonly services: HtmlEditorInjected
  readonly t: Translate
  readonly interactivePreview: ObservableLike<boolean>
  readonly resources: ResourcesLike
}

/**
 * Render one HTML file inside a better-sidebar editor tab.
 * @param props - viewer props and bound services.
 * @returns the toolbar row and preview.
 */
export function SidebarViewer(props: SidebarViewerProps & SidebarViewerInjected): ReactNode {
  const { scope, path, content, line, onLineConsumed, onToolbarState, onToolbarControls, services, t, interactivePreview, resources } = props
  const { sessionId, cwd } = scope
  const subscribe = useCallback((listener: () => void) => interactivePreview.subscribe(listener), [interactivePreview])
  const scriptsDefault = useSyncExternalStore(subscribe, () => interactivePreview.getSnapshot())
  const [lifetime, setLifetime] = useState<AbortSignal>()
  const absolutePath = absoluteOf(path, cwd)
  const quotePath = useMemo(() => quotePathOf(absolutePath ?? path, cwd), [absolutePath, path, cwd])
  // State survives the remount better-sidebar performs on every reload.
  const stateKey = `better-sidebar\u0000${sessionId}\u0000${path}`
  const initial = content?.replace(/^﻿/u, '')
  // Text read after a change of the file; a new `content` from better-sidebar replaces it.
  const [reread, setReread] = useState<{ readonly base: string | undefined; readonly text: string | undefined }>()
  const text = reread !== undefined && reread.base === initial ? reread.text : initial
  const [dependencies, setDependencies] = useState<readonly string[]>([])
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLifetime(controller.signal)
    return () => { controller.abort() }
  }, [])

  // The host header shows its refresh button once a viewer reports a state; this viewer has no source mode or save.
  useEffect(() => {
    onToolbarState?.({ modes: false, mode: 'preview', dirty: false, editable: false, saveState: 'idle' })
    onToolbarControls?.({ setMode: () => undefined, save: () => undefined })
    return () => { onToolbarControls?.(null) }
  }, [onToolbarState, onToolbarControls])

  useEffect(() => {
    if (line !== undefined) onLineConsumed?.()
  }, [line, onLineConsumed])

  const readFile = useCallback((): void => {
    if (absolutePath === undefined || lifetime === undefined) return
    const name = absolutePath.slice(Math.max(absolutePath.lastIndexOf('/'), absolutePath.lastIndexOf('\\')) + 1)
    void services.readRelated(sessionId, name, absolutePath, lifetime).then((result) => {
      if (lifetime.aborted) return
      let next: string | undefined
      try {
        next = result.ok ? decodeText(result.value.data) : undefined
      } catch (error) {
        console.warn('[dsh-html] preview failed:', error)
      }
      setReread({ base: initial, text: next })
    }, (error: unknown) => {
      if (!lifetime.aborted) console.warn('[dsh-html] preview failed:', error)
    })
  }, [absolutePath, lifetime, services, sessionId, initial])

  useEffect(() => {
    if (absolutePath === undefined || lifetime === undefined) return
    const controller = new AbortController()
    const signal = AbortSignal.any([lifetime, controller.signal])
    watchFiles(resources, sessionId, [absolutePath], signal, readFile)
    watchFiles(resources, sessionId, dependencies, signal, () => { setRevision(value => value + 1) })
    return () => { controller.abort() }
  }, [resources, sessionId, absolutePath, lifetime, dependencies, readFile])

  const onDependencies = useCallback((paths: readonly string[]): void => {
    setDependencies(current => current.length === paths.length && current.every((item, index) => item === paths[index]) ? current : paths)
  }, [])

  return (
    <div className="dsh-html-viewer">
      <div className="dsh-html-bar">
        <HtmlToolbar stateKey={stateKey} scriptsDefault={scriptsDefault} t={t} tabStore={services.tabStore} />
      </div>
      {content === undefined
        ? <p className="dsh-html-status" role="alert">{t('large')}</p>
        : lifetime !== undefined && (
          <HtmlPreview
            services={services}
            t={t}
            stateKey={stateKey}
            text={text}
            sessionId={sessionId}
            baseFile={absolutePath ?? path}
            quotePath={quotePath}
            absolutePath={absolutePath}
            scriptsDefault={scriptsDefault}
            lifetime={lifetime}
            onDependencies={onDependencies}
            revision={revision}
            onStale={readFile}
          />
        )}
    </div>
  )
}
