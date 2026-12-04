/** Toolbar controls of the HTML editor: interaction modes, tweak panel, undo and redo, and the viewport, zoom, export and script menu. */
import { useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { Menu, Tooltip, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PreviewMode } from './bridge.ts'
import type { HtmlKey, Translate } from './locales.ts'
import { useTabState, ZOOM_LEVELS, type ExportKind, type TabStore, type Viewport, type Zoom } from './state.ts'
import type { TabInfoLike } from './HtmlEditorBody.tsx'

/** Toolbar props: tab reader, copy, the host setting hook and the shared store. */
export interface HtmlEditorActionProps {
  readonly useTabInfo: () => TabInfoLike
  readonly useInteractivePreview: <T>(selector: (enabled: boolean) => T) => T
  readonly t: Translate
  readonly tabStore: TabStore
}

function PickIcon(): ReactElement {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M2.5 10v2.5a1 1 0 0 0 1 1H6" />
      <path d="m8 8 6 2.2-2.6 1.2L10.2 14z" />
    </svg>
  )
}

function EditIcon(): ReactElement {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 4h6M6 4v8.5" />
      <path d="M9.5 13.5 13.8 9.2a1.1 1.1 0 0 0-1.5-1.5L8 12v1.5z" />
    </svg>
  )
}

const ICON = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

function StyleIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <path d="M8 2.5c2 2.4 3.5 4.3 3.5 6.2a3.5 3.5 0 0 1-7 0c0-1.9 1.5-3.8 3.5-6.2z" />
      <path d="M3 14h10" />
    </svg>
  )
}

function TweakIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <path d="M2.5 4.5h5M10.5 4.5h3M2.5 11.5h3M8.5 11.5h5" />
      <circle cx="9" cy="4.5" r="1.5" />
      <circle cx="7" cy="11.5" r="1.5" />
    </svg>
  )
}

function UndoIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <path d="M5.5 3 2.5 6l3 3" />
      <path d="M2.5 6h7a4 4 0 0 1 0 8H6" />
    </svg>
  )
}

function RedoIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <path d="m10.5 3 3 3-3 3" />
      <path d="M13.5 6h-7a4 4 0 0 0 0 8H10" />
    </svg>
  )
}

function MoreIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <rect x="2.5" y="3" width="11" height="8" rx="1" />
      <path d="M6 13.5h4" />
    </svg>
  )
}

/** Host-neutral toolbar input. */
export interface HtmlToolbarProps {
  /** Key of the preview state in `tabStore`. */
  readonly stateKey: string
  /** Whether page scripts run when the tab has no own setting. */
  readonly scriptsDefault: boolean
  readonly t: Translate
  readonly tabStore: TabStore
}

const VIEWPORTS: readonly Viewport[] = ['auto', 'desktop', 'tablet', 'mobile']
const EXPORTS: readonly ExportKind[] = ['standalone', 'archive', 'print']

/**
 * Render the toolbar of one preview.
 * @param props - state key, script default, copy and store.
 * @returns the mode toggles, undo and redo, and the menu.
 */
export function HtmlToolbar({ stateKey, scriptsDefault, t, tabStore: store }: HtmlToolbarProps): ReactNode {
  const state = useTabState(store, stateKey)
  const [menu, setMenu] = useState(false)
  const scripts = state.scripts ?? scriptsDefault
  const button = (key: HtmlKey, name: string, icon: ReactElement, pressed: boolean | undefined, enabled: boolean, run: () => void): ReactElement => (
    <Tooltip label={t(key)} side="bottom" delayMs={500}>
      <button type="button" className="dsh-html-tool" aria-label={t(key)} aria-pressed={pressed} data-dsh-html-tool={name} disabled={!enabled} onClick={run}>
        {icon}
      </button>
    </Tooltip>
  )
  const mode = (value: PreviewMode, key: HtmlKey, icon: ReactElement): ReactElement =>
    button(key, value, icon, state.mode === value, true, () => { store.update(stateKey, { mode: state.mode === value ? 'view' : value }) })
  const items: MenuEntry[] = [
    { type: 'label', id: 'viewport', text: t('viewport') },
    ...VIEWPORTS.map(viewport => ({ id: `viewport:${viewport}`, label: t(`viewport.${viewport}`) })),
    { type: 'separator', id: 'zoom-separator' },
    { type: 'label', id: 'zoom', text: t('zoom') },
    { id: 'zoom:fit', label: t('zoom.fit') },
    ...ZOOM_LEVELS.map(level => ({ id: `zoom:${String(level)}`, label: t('zoom.value', { percent: level * 100 }) })),
    { type: 'separator', id: 'export-separator' },
    { type: 'label', id: 'export', text: t('export') },
    ...EXPORTS.map(kind => ({ id: `export:${kind}`, label: t(`export.${kind}`) })),
    { type: 'separator', id: 'scripts-separator' },
    { id: 'scripts', label: t('scripts') },
  ]
  const select = (id: string): void => {
    setMenu(false)
    const [group, value] = id.split(':') as [string, string | undefined]
    if (group === 'viewport') store.update(stateKey, { viewport: value as Viewport })
    else if (group === 'zoom') store.update(stateKey, { zoom: value === 'fit' ? 'fit' : Number(value) as Zoom })
    else if (group === 'export') store.commands(stateKey)?.export(value as ExportKind)
    else if (group === 'scripts') store.update(stateKey, { scripts: !scripts })
  }
  return (
    <>
      {mode('pick', 'pick', <PickIcon />)}
      {mode('edit', 'edit', <EditIcon />)}
      {mode('style', 'style', <StyleIcon />)}
      {button('tweaks', 'tweaks', <TweakIcon />, state.tweaks, true, () => { store.update(stateKey, { tweaks: !state.tweaks }) })}
      {button('undo', 'undo', <UndoIcon />, undefined, (state.history?.undo.length ?? 0) > 0, () => { store.commands(stateKey)?.undo() })}
      {button('redo', 'redo', <RedoIcon />, undefined, (state.history?.redo.length ?? 0) > 0, () => { store.commands(stateKey)?.redo() })}
      <Menu
        open={menu}
        portal
        compact
        align="end"
        items={items}
        selectedIds={[`viewport:${state.viewport}`, `zoom:${String(state.zoom)}`, ...(scripts ? ['scripts'] : [])]}
        onSelect={select}
        onClose={() => { setMenu(false) }}
        anchor={(
          <button type="button" className="dsh-html-tool" aria-label={t('more')} title={t('more')} aria-expanded={menu} data-dsh-html-tool="more" onClick={() => { setMenu(open => !open) }}>
            <MoreIcon />
          </button>
        )}
      />
    </>
  )
}

/**
 * Kernel document tab toolbar: the controls for the enclosing tab.
 * @param props - tab reader, copy, setting hook and store.
 * @returns the toolbar controls.
 */
export function HtmlEditorAction({ useTabInfo, useInteractivePreview, t, tabStore }: HtmlEditorActionProps): ReactNode {
  const { tab } = useTabInfo()
  const scriptsDefault = useInteractivePreview(enabled => enabled)
  return <HtmlToolbar stateKey={tab.id} scriptsDefault={scriptsDefault} t={t} tabStore={tabStore} />
}
