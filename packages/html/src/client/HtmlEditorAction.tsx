/** Toolbar controls of the HTML editor: pick, text edit and page scripts. */
import type { ReactElement, ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PreviewMode } from './bridge.ts'
import type { HtmlKey, Translate } from './locales.ts'
import { useTabState, type TabStore } from './state.ts'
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

function ScriptIcon(): ReactElement {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />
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

/**
 * Render the mode and script toggles for one preview.
 * @param props - state key, script default, copy and store.
 * @returns three toggle buttons.
 */
export function HtmlToolbar({ stateKey, scriptsDefault, t, tabStore: store }: HtmlToolbarProps): ReactNode {
  const state = useTabState(store, stateKey)
  const scripts = state.scripts ?? scriptsDefault
  const modeButton = (mode: PreviewMode, key: HtmlKey, icon: ReactElement): ReactElement => (
    <Tooltip label={t(key)} side="bottom" delayMs={500}>
      <button
        type="button"
        className="dsh-html-tool"
        aria-label={t(key)}
        aria-pressed={state.mode === mode}
        data-dsh-html-tool={mode}
        onClick={() => { store.update(stateKey, { mode: state.mode === mode ? 'view' : mode }) }}
      >
        {icon}
      </button>
    </Tooltip>
  )
  return (
    <>
      {modeButton('pick', 'pick', <PickIcon />)}
      {modeButton('edit', 'edit', <EditIcon />)}
      <Tooltip label={t(scripts ? 'scripts.on' : 'scripts.off')} side="bottom" delayMs={500}>
        <button
          type="button"
          className="dsh-html-tool"
          aria-label={t('scripts')}
          aria-pressed={scripts}
          data-dsh-html-tool="scripts"
          onClick={() => { store.update(stateKey, { scripts: !scripts }) }}
        >
          <ScriptIcon />
        </button>
      </Tooltip>
    </>
  )
}

/**
 * Kernel document tab toolbar: the toggles for the enclosing tab.
 * @param props - tab reader, copy, setting hook and store.
 * @returns three toggle buttons.
 */
export function HtmlEditorAction({ useTabInfo, useInteractivePreview, t, tabStore }: HtmlEditorActionProps): ReactNode {
  const { tab } = useTabInfo()
  const scriptsDefault = useInteractivePreview(enabled => enabled)
  return <HtmlToolbar stateKey={tab.id} scriptsDefault={scriptsDefault} t={t} tabStore={tabStore} />
}
