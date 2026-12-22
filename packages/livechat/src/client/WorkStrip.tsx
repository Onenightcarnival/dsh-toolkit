/** State of the session's work with its stop control; shown with or without a call. */
import { useState } from 'react'
import type { ReactElement } from 'react'
import type { LiveCallState, LiveController } from './controller.ts'
import { plainText } from '../text.ts'
import type { Translate } from './locales.ts'

export interface WorkStripProps {
  readonly sessionId: string
  readonly t: Translate
  readonly controller: LiveController
  readonly state: LiveCallState
}

/** First line of a text, without Markdown marks. */
function headline(text: string): string {
  return plainText(text).split('\n', 1)[0]?.trim() ?? ''
}

export function WorkStrip({ sessionId, t, controller, state }: WorkStripProps): ReactElement | null {
  const work = state.work[sessionId]
  const [dismissed, setDismissed] = useState(0)
  const failure = state.error?.code === 'work' ? t('error.work', { detail: state.error.detail }) : undefined
  if (work === undefined) return null

  if (work.phase === 'idle' && work.jobs > 0) {
    return (
      <div className="dsh-livechat-work" data-phase="jobs" role="status">
        <span className="dsh-livechat-work-mark" />
        <span className="dsh-livechat-work-text">
          {t('work.jobs', { count: work.jobs })}
          {failure !== undefined && <span className="dsh-livechat-work-detail" data-error="true">{failure}</span>}
        </span>
        <button type="button" data-kind="stop" onClick={() => { controller.stopWork(sessionId) }}>{t('work.stop')}</button>
      </div>
    )
  }

  if (work.phase === 'idle') {
    const { result } = work
    if (result === undefined || result.time === dismissed) return null
    const detail = headline(result.text)
    const text = result.kind === 'failed' ? t('work.failed', { detail }) : t(result.kind === 'done' ? 'work.done' : 'work.stopped')
    return (
      <div className="dsh-livechat-work" data-phase="idle" data-result={result.kind} role="status">
        <span className="dsh-livechat-work-text">
          {text}
          {result.kind === 'done' && detail !== '' && <span className="dsh-livechat-work-detail">{detail}</span>}
        </span>
        <button type="button" onClick={() => { setDismissed(result.time) }}>{t('work.dismiss')}</button>
      </div>
    )
  }

  const instruction = headline(work.instruction)
  const next = work.next?.map(headline).join(' · ')
  const text = work.phase === 'running'
    ? instruction === '' ? t('work.running.unnamed') : t('work.running', { instruction })
    : t(`work.${work.phase}`)
  return (
    <div className="dsh-livechat-work" data-phase={work.phase} role="status">
      <span className="dsh-livechat-work-mark" />
      <span className="dsh-livechat-work-text" title={next === undefined ? work.instruction : `${work.instruction}\n${t('work.next', { instruction: next })}`}>
        {text}
        {failure !== undefined
          ? <span className="dsh-livechat-work-detail" data-error="true">{failure}</span>
          : work.phase === 'running' && work.progress !== '' && <span className="dsh-livechat-work-detail">{headline(work.progress)}</span>}
        {next !== undefined && <span className="dsh-livechat-work-detail">{t('work.next', { instruction: next })}</span>}
      </span>
      <button type="button" data-kind="stop" disabled={work.phase === 'stopping' && next === undefined} onClick={() => { controller.stopWork(sessionId) }}>
        {t(work.phase === 'stuck' ? 'work.retry' : 'work.stop')}
      </button>
    </div>
  )
}
