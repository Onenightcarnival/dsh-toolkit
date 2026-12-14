/** One change record: what changed, who submitted it, the gate results, the differences and the actions open to the user. */
import { useState } from 'react'
import type { ReactElement } from 'react'
import { Button, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChangeRecord, CheckResult } from '../model.ts'
import type { EvolveApi, EvolveStore } from './api.ts'
import { Diff } from './Diff.tsx'
import { CheckIcon, ClockIcon, CrossIcon, PluginIcon, SkillIcon, SkipIcon } from './icons.tsx'
import type { EvolveKey, Translate } from './locales.ts'

export interface RecordCardProps {
  readonly record: ChangeRecord
  /** Display name of the record's object; shown by the card layout. */
  readonly title: string
  /** `card` stands on its own; `step` is one entry of an object's version history. */
  readonly layout?: 'card' | 'step'
  /** Whether the differences start expanded. */
  readonly open?: boolean
  /** Version in effect for the record's object; marks the record that produced it. */
  readonly effective?: number | null
  /** The host runs the version in effect only after it restarts. */
  readonly restart?: boolean
  readonly t: Translate
  readonly api: EvolveApi
  readonly store: EvolveStore
}

export function recordTime(time: string): string {
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

const TONES: Record<string, TagTone> = {
  'pending': 'warning', 'scheduled': 'info', 'effective': 'success', 'restart': 'warning',
  'superseded': 'outline', 'done': 'outline', 'rejected': 'neutral', 'rolled-back': 'neutral', 'failed': 'danger',
}

/** A record's state as the surfaces show it. */
export interface RecordState {
  key: EvolveKey
  /** State name the entry is marked with. */
  state: string
  tone: TagTone
}

/**
 * The state shown for a record.
 * @param effective - version in effect for the record's object; undefined while unknown.
 * @param restart - the host runs the version in effect only after it restarts.
 */
export function recordState(record: ChangeRecord, effective: number | null | undefined, restart = false): RecordState {
  const of = (state: string): RecordState => ({ key: `status.${state}` as EvolveKey, state, tone: TONES[state] ?? 'outline' })
  if (record.status !== 'effective') return of(record.status)
  if (record.type === 'rollback') return of('done')
  if (effective === undefined || record.version === effective) return of(restart ? 'restart' : 'effective')
  return of('superseded')
}

/** The version step a record stands for. */
export function versionText(record: ChangeRecord, t: Translate): string {
  if (record.type === 'rollback') return t('record.rollback', { version: record.version ?? 0 })
  if (record.version === null) return record.base === null ? t('version.first') : t('version.based', { version: record.base })
  return record.base === null ? t('version', { version: record.version }) : t('version.next', { from: record.base, to: record.version })
}

/** Who submitted a record and when. */
export function recordOrigin(record: ChangeRecord, t: Translate): string {
  return `${t(record.source === 'host' ? 'actor.host' : `actor.${record.actor}`)} · ${recordTime(record.time)}`
}

const OUTCOME_ICONS = { passed: CheckIcon, failed: CrossIcon, waiting: ClockIcon, skipped: SkipIcon }

function Gate({ checks, t }: { checks: CheckResult[]; t: Translate }): ReactElement {
  return (
    <ul className="dsh-evolve-gate">
      {checks.map((check) => {
        const Mark = OUTCOME_ICONS[check.outcome]
        return (
          <li key={check.check} data-outcome={check.outcome} title={check.detail ?? t(`outcome.${check.outcome}`)}>
            <Mark />
            <span>{t(`check.${check.check}`)}</span>
            <span className="dsh-evolve-sr">{t(`outcome.${check.outcome}`)}</span>
          </li>
        )
      })}
    </ul>
  )
}

export function RecordCard({ record, title, layout = 'card', open = false, effective, restart = false, t, api, store }: RecordCardProps): ReactElement {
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
  const state = recordState(record, effective, restart)
  const canRollback = record.status !== 'pending' && record.status !== 'scheduled' && record.version !== null
    && record.type === 'change' && effective !== undefined && effective !== null && record.version !== effective
  const { version } = record
  const failures = record.gate.filter(check => check.outcome === 'failed' && check.detail && check.detail !== record.error)

  // A pending change keeps its decision next to its summary; the differences open below it.
  const body = (
    <>
      {record.reason !== '' && <p className="dsh-evolve-reason">{record.reason}</p>}
      {record.gate.length > 0 && <Gate checks={record.gate} t={t} />}
      {record.error !== undefined && record.error !== '' && <p className="dsh-evolve-error">{record.error}</p>}
      {failures.map(check => <p key={check.check} className="dsh-evolve-error">{check.detail}</p>)}
      {record.status === 'pending' && !returning && (
        <div className="dsh-evolve-actions">
          <Button variant="primary" size="sm" disabled={busy} data-action="approve" onClick={() => { run(() => api.approve(record.id)) }}>{t('action.approve')}</Button>
          <Button variant="outline" size="sm" disabled={busy} data-action="return" onClick={() => { setReturning(true) }}>{t('action.return')}</Button>
          <Button variant="ghost" size="sm" disabled={busy} data-action="reject" onClick={() => { run(() => api.reject(record.id, '')) }}>{t('action.reject')}</Button>
        </div>
      )}
      {record.status === 'pending' && returning && (
        <div className="dsh-evolve-return">
          <textarea value={note} rows={3} placeholder={t('action.return.placeholder')} aria-label={t('action.return.placeholder')}
            onChange={(event) => { setNote(event.target.value) }} />
          <div className="dsh-evolve-actions">
            <Button variant="primary" size="sm" disabled={busy || note.trim() === ''} data-action="return-submit" onClick={() => { run(() => api.reject(record.id, note.trim())) }}>
              {t('action.return.submit')}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setReturning(false) }}>{t('action.cancel')}</Button>
          </div>
        </div>
      )}
      {record.type === 'change' && (
        <details className="dsh-evolve-changes" open={expanded} onToggle={(event) => { setExpanded(event.currentTarget.open) }}>
          <summary>{t('action.view')}</summary>
          {expanded && <Diff record={record.id} t={t} api={api} />}
        </details>
      )}
      {canRollback && version !== null && (
        <div className="dsh-evolve-actions">
          <Button variant="outline" size="sm" disabled={busy} data-action="rollback" onClick={() => { run(() => api.rollback(record.kind, record.object, version)) }}>{t('action.rollback')}</Button>
        </div>
      )}
      {error !== undefined && <p className="dsh-evolve-error" role="alert">{t('error.action', { detail: error })}</p>}
    </>
  )

  if (layout === 'step') {
    return (
      <li className="dsh-evolve-step" data-state={state.state} data-type={record.type} data-record={record.id}>
        <span className="dsh-evolve-dot" aria-hidden="true" />
        <div className="dsh-evolve-step-body">
          <div className="dsh-evolve-step-head">
            <span className="dsh-evolve-step-title">{versionText(record, t)}</span>
            {record.packageVersion !== undefined && record.type === 'change' && <span className="dsh-evolve-code">{record.packageVersion}</span>}
            <Tag tone={state.tone} className="dsh-evolve-state">{t(state.key)}</Tag>
          </div>
          <span className="dsh-evolve-sub">{recordOrigin(record, t)}</span>
          {body}
        </div>
      </li>
    )
  }
  return (
    <article className="dsh-evolve-record" data-state={state.state} data-record={record.id}>
      <header>
        <span className="dsh-evolve-glyph" data-kind={record.kind}>{record.kind === 'skill' ? <SkillIcon /> : <PluginIcon />}</span>
        <div className="dsh-evolve-headline">
          <span className="dsh-evolve-name">{title}</span>
          <span className="dsh-evolve-sub">
            {versionText(record, t)}
            {record.packageVersion === undefined ? '' : ` · ${record.packageVersion}`}
            {` · ${recordOrigin(record, t)}`}
          </span>
        </div>
        <Tag tone={state.tone} className="dsh-evolve-state">{t(state.key)}</Tag>
      </header>
      {body}
    </article>
  )
}
