/** Call controls and transcript of a live chat session; replaces the session's composer. */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type { LiveCallState, LiveController, LiveEntry } from './controller.ts'
import type { LiveKey, Translate } from './locales.ts'

export interface LiveComposerProps {
  /** Value the composer chain matched: the live chat session. */
  readonly matched: { readonly sessionId: string }
  readonly t: Translate
  readonly controller: LiveController
}

const NO_ENTRIES: readonly LiveEntry[] = []

function statusKey(state: LiveCallState): LiveKey {
  if (state.phase !== 'live') return `phase.${state.phase}`
  if (state.muted) return 'phase.live.muted'
  return state.speaking ? 'phase.live.speaking' : 'phase.live'
}

export function LiveComposer({ matched, t, controller }: LiveComposerProps): ReactElement {
  const { sessionId } = matched
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const active = state.phase !== 'idle' && state.sessionId === sessionId
  const entries = state.transcripts[sessionId] ?? NO_ENTRIES
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => controller.attach(sessionId), [controller, sessionId])

  useEffect(() => {
    const element = scroller.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [entries])

  const shown: LiveCallState = active ? state : { ...state, phase: 'idle', muted: false, speaking: false }
  const status = state.error === undefined || active
    ? t(statusKey(shown))
    : t(`error.${state.error.code}` satisfies LiveKey, { detail: state.error.detail })

  return (
    <div className="dsh-livechat" data-phase={shown.phase} data-speaking={shown.speaking}>
      {entries.length > 0 && (
        <div className="dsh-livechat-transcript" ref={scroller} role="log" aria-live="polite">
          {entries.map((entry, index) => (
            <p key={String(index)} className="dsh-livechat-entry" data-role={entry.role} data-open={entry.open === true}>
              <span className="dsh-livechat-role">{t(`role.${entry.role}`)}</span>
              {entry.text}
              {entry.interrupted === true && <span className="dsh-livechat-mark">{t('interrupted')}</span>}
            </p>
          ))}
        </div>
      )}
      {active && state.task !== undefined && (
        <div className="dsh-livechat-task" role="status">
          <span className="dsh-livechat-task-text" title={state.task.instruction}>{t('task.running', { instruction: state.task.instruction })}</span>
          <button type="button" onClick={() => { controller.cancelTask() }}>{t('task.cancel')}</button>
        </div>
      )}
      <div className="dsh-livechat-bar">
        <span className="dsh-livechat-status" role="status" data-error={!active && state.error !== undefined}>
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
      {!active && <p className="dsh-livechat-notice">{t('notice')} {t('leave.hint')}</p>}
    </div>
  )
}
