/**
 * Call and work controls in the session header, shown while the composer's
 * own controls are displaced, as by an approval request.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type { LiveController } from './controller.ts'
import type { Translate } from './locales.ts'

export interface LivePillProps {
  readonly sessionId: string
  readonly t: Translate
  readonly controller: LiveController
  /** Ids of the live chat sessions, as an observable. */
  readonly liveSessions: { subscribe(this: void, listener: () => void): () => void; getSnapshot(this: void): readonly string[] }
}

export function LivePill({ sessionId, t, controller, liveSessions }: LivePillProps): ReactElement | null {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const live = useSyncExternalStore(liveSessions.subscribe, liveSessions.getSnapshot).includes(sessionId)

  useEffect(() => live ? controller.attach(sessionId, false) : undefined, [controller, live, sessionId])

  if (!live || state.composers.includes(sessionId)) return null
  const calling = state.phase !== 'idle' && state.sessionId === sessionId
  const work = state.work[sessionId]
  const working = work !== undefined && work.phase !== 'idle'
  if (!calling && !working) return null
  return (
    <span className="dsh-livechat-pill" role="status">
      {calling && <>
        <span className="dsh-livechat-pill-dot" />
        {t('pill.call')}
        <button type="button" onClick={() => { controller.stop() }}>{t('stop')}</button>
      </>}
      {working && <>
        <span>{t(work.phase === 'running' ? 'work.running.unnamed' : `work.${work.phase}`)}</span>
        <button type="button" disabled={work.phase === 'stopping'} onClick={() => { controller.stopWork(sessionId) }}>
          {t(work.phase === 'stuck' ? 'work.retry' : 'work.stop')}
        </button>
      </>}
    </span>
  )
}
