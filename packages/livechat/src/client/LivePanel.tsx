/** The voice assistant page of the right sidebar: the session's voice record, its task state and the call controls. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type { LiveCallState, LiveController, LiveEntry } from './controller.ts'
import type { LiveKey, Translate } from './locales.ts'
import { WorkStrip } from './WorkStrip.tsx'

export interface LivePanelProps {
  /** Session the page belongs to. */
  readonly sessionId: string
  /** Live information of the page's tab. */
  readonly useTabInfo: () => { readonly tab: { readonly visible: boolean } }
  readonly t: Translate
  readonly controller: LiveController
  /** Bring the conversation message of a request id into view; false when it is not rendered. */
  readonly jump: (request: string) => boolean
}

const NO_ENTRIES: readonly LiveEntry[] = []
/** Time a focused entry stays highlighted. */
const FLASH_MS = 1600

function statusKey(state: LiveCallState): LiveKey {
  if (state.phase !== 'live') return `phase.${state.phase}`
  if (state.muted) return 'phase.live.muted'
  return state.speaking ? 'phase.live.speaking' : 'phase.live'
}

function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

function Row({ entry, t, flash, jump }: { entry: LiveEntry; t: Translate; flash: string | undefined; jump: (request: string) => boolean }): ReactElement {
  if (!('kind' in entry)) {
    return (
      <p className="dsh-livechat-entry" data-role={entry.role} data-open={'open' in entry}>
        <span className="dsh-livechat-role">{t(`role.${entry.role}`)}</span>
        {entry.text}
        {entry.interrupted === true && <span className="dsh-livechat-mark">{t('interrupted')}</span>}
      </p>
    )
  }
  if (entry.kind === 'call') {
    const time = clock(entry.time)
    return (
      <p className="dsh-livechat-entry" data-kind="call">
        {entry.event === 'end'
          ? t('call.end', { time })
          : entry.restored === undefined ? t('call.start', { time }) : t('call.start.restored', { time, count: entry.restored })}
      </p>
    )
  }
  const label = entry.kind === 'action' ? t(`action.${entry.action}`) : t(`notice.${entry.event}`)
  const { request } = entry
  return (
    <p
      className="dsh-livechat-entry"
      data-kind={entry.kind}
      data-origin={entry.kind === 'action' && entry.action === 'start' ? request : undefined}
      data-flash={entry.id === flash}
    >
      <span className="dsh-livechat-label">{label}</span>
      <span className="dsh-livechat-text">{entry.text}</span>
      {request !== undefined && (
        <button type="button" className="dsh-livechat-jump" aria-label={t('jump')} title={t('jump')} onClick={() => { jump(request) }}>↗</button>
      )}
    </p>
  )
}

export function LivePanel({ sessionId, useTabInfo, t, controller, jump }: LivePanelProps): ReactElement {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const { visible } = useTabInfo().tab
  const active = state.phase !== 'idle' && state.sessionId === sessionId
  const entries = state.transcripts[sessionId] ?? NO_ENTRIES
  const scroller = useRef<HTMLDivElement>(null)
  const [flash, setFlash] = useState<string>()
  const focus = state.focus?.sessionId === sessionId ? state.focus : undefined

  useEffect(() => visible ? controller.attach(sessionId) : undefined, [controller, sessionId, visible])

  useEffect(() => {
    const element = scroller.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [entries])

  // A conversation message asked for its command: bring that entry into view and mark it for a moment.
  useEffect(() => {
    if (focus === undefined) return undefined
    const target = entries.find(entry => 'kind' in entry && entry.kind === 'action' && entry.action === 'start' && entry.request === focus.request)
    const row = [...scroller.current?.querySelectorAll<HTMLElement>('[data-origin]') ?? []].find(item => item.dataset.origin === focus.request)
    if (target === undefined || !('id' in target) || row === undefined) return undefined
    row.scrollIntoView({ block: 'center' })
    setFlash(target.id)
    const timer = setTimeout(() => { setFlash(undefined) }, FLASH_MS)
    return () => { clearTimeout(timer) }
  }, [focus?.request, focus?.serial, entries.length])

  const shown: LiveCallState = active ? state : { ...state, phase: 'idle', muted: false, speaking: false }
  const failure = state.error === undefined || active || state.error.code === 'work' ? undefined : state.error
  const status = failure === undefined ? t(statusKey(shown)) : t(`error.${failure.code}` satisfies LiveKey, { detail: failure.detail })

  return (
    <div className="dsh-livechat" data-phase={shown.phase} data-speaking={shown.speaking}>
      <div className="dsh-livechat-record" ref={scroller} role="log" aria-live="polite">
        {entries.length === 0 && <p className="dsh-livechat-empty">{t('record.empty')}</p>}
        {entries.map((entry, index) => <Row key={'id' in entry ? entry.id : String(index)} entry={entry} t={t} flash={flash} jump={jump} />)}
      </div>
      <WorkStrip sessionId={sessionId} t={t} controller={controller} state={state} />
      <div className="dsh-livechat-bar">
        <span className="dsh-livechat-status" role="status" data-error={failure !== undefined}>
          {active && <span className="dsh-livechat-dot" />}
          {status}
        </span>
        {active && (
          <button type="button" aria-pressed={state.muted} onClick={() => { controller.setMuted(!state.muted) }}>
            {t(state.muted ? 'unmute' : 'mute')}
          </button>
        )}
        {!active && entries.length > 0 && (
          <button type="button" onClick={() => { void controller.clear(sessionId) }}>{t('clear')}</button>
        )}
        <button
          type="button"
          data-kind={active ? 'stop' : 'start'}
          onClick={() => {
            if (active) controller.stop()
            else void controller.start(sessionId)
          }}
        >
          {t(active ? 'stop' : 'start')}
        </button>
      </div>
      {!active && <p className="dsh-livechat-notice">{t('notice')}</p>}
    </div>
  )
}
