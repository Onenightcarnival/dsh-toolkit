/** One change record: what changed, who submitted it, the gate results, the differences and the actions open to the user. */
import { useState } from 'react'
import type { ReactElement } from 'react'
import type { ChangeRecord } from '../model.ts'
import type { EvolveApi, EvolveStore } from './api.ts'
import { Diff } from './Diff.tsx'
import type { EvolveKey, Translate } from './locales.ts'

export interface RecordCardProps {
  readonly record: ChangeRecord
  /** Display name of the record's object. */
  readonly title: string
  /** Whether the differences start expanded. */
  readonly open?: boolean
  /** Version in effect for the record's object; marks the record that produced it. */
  readonly effective?: number | null
  readonly t: Translate
  readonly api: EvolveApi
  readonly store: EvolveStore
}

export function recordTime(time: string): string {
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * The state shown for a record.
 * @param effective - version in effect for the record's object; undefined while unknown.
 * @returns the copy key and the state it colours as.
 */
export function recordState(record: ChangeRecord, effective: number | null | undefined): { key: EvolveKey; tone: string } {
  if (record.status !== 'effective') return { key: `status.${record.status}`, tone: record.status }
  if (record.type === 'rollback') return { key: 'status.done', tone: 'done' }
  if (effective === undefined || record.version === effective) return { key: 'status.effective', tone: 'effective' }
  return { key: 'status.superseded', tone: 'superseded' }
}

/** The version step a record stands for. */
export function versionText(record: ChangeRecord, t: Translate): string {
  if (record.type === 'rollback') return t('record.rollback', { version: record.version ?? 0 })
  if (record.version === null) return record.base === null ? t('version.first') : t('version.based', { version: record.base })
  return record.base === null ? t('version', { version: record.version }) : t('version.next', { from: record.base, to: record.version })
}

export function RecordCard({ record, title, open = false, effective, t, api, store }: RecordCardProps): ReactElement {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [returning, setReturning] = useState(false)
  const [note, setNote] = useState('')
  const [expanded, setExpanded] = useState(open)

  const run = (action: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    action().then(
      () => { setReturning(false); setNote('') },
      (reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)) },
    ).finally(() => { setBusy(false); void store.refresh() })
  }
  const state = recordState(record, effective)
  const canRollback = record.status !== 'pending' && record.status !== 'scheduled' && record.version !== null
    && record.type === 'change' && effective !== undefined && effective !== null && record.version !== effective
  const { version } = record

  return (
    <article className="dsh-evolve-record" data-status={record.status} data-record={record.id}>
      <header>
        <span className="dsh-evolve-name">{title}</span>
        <span className="dsh-evolve-tag">{t(`kind.${record.kind}`)}</span>
        <span className="dsh-evolve-tag" data-status={state.tone}>{t(state.key)}</span>
      </header>
      <p className="dsh-evolve-meta">
        {versionText(record, t)}
        {record.packageVersion === undefined ? '' : ` · ${record.packageVersion}`}
        {` · ${t(record.source === 'host' ? 'actor.host' : `actor.${record.actor}`)} · ${recordTime(record.time)}`}
      </p>
      {record.reason !== '' && <p className="dsh-evolve-reason">{record.reason}</p>}
      {record.gate.length > 0 && (
        <ul className="dsh-evolve-gate">
          {record.gate.map(check => (
            <li key={check.check} data-outcome={check.outcome} title={check.detail}>
              {`${t(`check.${check.check}`)} · ${t(`outcome.${check.outcome}`)}`}
            </li>
          ))}
        </ul>
      )}
      {record.error !== undefined && record.error !== '' && <p className="dsh-evolve-error">{record.error}</p>}
      {record.gate.filter(check => check.outcome === 'failed' && check.detail && check.detail !== record.error).map(check => (
        <p key={check.check} className="dsh-evolve-error">{check.detail}</p>
      ))}
      {record.type === 'change' && (
        <details className="dsh-evolve-changes" open={expanded} onToggle={(event) => { setExpanded(event.currentTarget.open) }}>
          <summary>{t('action.view')}</summary>
          {expanded && <Diff record={record.id} t={t} api={api} />}
        </details>
      )}
      {record.status === 'pending' && !returning && (
        <div className="dsh-evolve-actions">
          <button type="button" data-kind="primary" disabled={busy} onClick={() => { run(() => api.approve(record.id)) }}>{t('action.approve')}</button>
          <button type="button" disabled={busy} onClick={() => { setReturning(true) }}>{t('action.return')}</button>
          <button type="button" disabled={busy} onClick={() => { run(() => api.reject(record.id, '')) }}>{t('action.reject')}</button>
        </div>
      )}
      {record.status === 'pending' && returning && (
        <div className="dsh-evolve-return">
          <textarea value={note} rows={3} placeholder={t('action.return.placeholder')} aria-label={t('action.return.placeholder')}
            onChange={(event) => { setNote(event.target.value) }} />
          <div className="dsh-evolve-actions">
            <button type="button" data-kind="primary" disabled={busy || note.trim() === ''} onClick={() => { run(() => api.reject(record.id, note.trim())) }}>
              {t('action.return.submit')}
            </button>
            <button type="button" disabled={busy} onClick={() => { setReturning(false) }}>{t('action.cancel')}</button>
          </div>
        </div>
      )}
      {canRollback && version !== null && (
        <div className="dsh-evolve-actions">
          <button type="button" disabled={busy} onClick={() => { run(() => api.rollback(record.kind, record.object, version)) }}>{t('action.rollback')}</button>
        </div>
      )}
      {error !== undefined && <p className="dsh-evolve-error" role="alert">{t('error.action', { detail: error })}</p>}
    </article>
  )
}
