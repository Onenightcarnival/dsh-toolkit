/**
 * Call and work controls in the session header, shown during the session's
 * call while its voice assistant page is not on screen.
 */
import { useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type { LiveController } from './controller.ts'
import type { Translate } from './locales.ts'

export interface LivePillProps {
  readonly sessionId: string
  readonly t: Translate
  readonly controller: LiveController
  /** Open the voice assistant page of a session. */
  readonly openPanel: (sessionId: string) => void
}

export function LivePill({ sessionId, t, controller, openPanel }: LivePillProps): ReactElement | null {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const calling = state.phase !== 'idle' && state.sessionId === sessionId
  if (!calling || state.panels.includes(sessionId)) return null
  const work = state.work[sessionId]
  const working = work !== undefined && work.phase !== 'idle'
  return (
    <span className="dsh-livechat-pill" role="status">
      <span className="dsh-livechat-pill-dot" />
      <button type="button" className="dsh-livechat-pill-open" onClick={() => { openPanel(sessionId) }}>{t('pill.call')}</button>
      {state.computer !== undefined && <button type="button" onClick={() => { controller.stopComputer() }}>{t('computer.stop')}</button>}
      {state.screen === 'choosing' && <button type="button" onClick={() => { controller.stopSharing() }}>{t('screen.cancel')}</button>}
      {state.screen === 'sharing' && <button type="button" onClick={() => { controller.stopSharing() }}>{t('screen.stop')}</button>}
      <button type="button" onClick={() => { controller.stop() }}>{t('stop')}</button>
      {working && <>
        <span>{t(work.phase === 'running' ? 'work.running.unnamed' : `work.${work.phase}`)}</span>
        <button type="button" disabled={work.phase === 'stopping' && work.next === undefined} onClick={() => { controller.stopWork(sessionId) }}>
          {t(work.phase === 'stuck' ? 'work.retry' : 'work.stop')}
        </button>
      </>}
    </span>
  )
}
