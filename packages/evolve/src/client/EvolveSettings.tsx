/** Settings section of Evolve: the gate of each object kind, the scheduled review, personalized pages and the usage record. */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { Config } from '../model.ts'
import type { EvolveApi, ReviewState } from './api.ts'
import type { EvolveKey, Translate } from './locales.ts'

export interface EvolveSettingsProps {
  readonly t: Translate
  readonly api: Pick<EvolveApi, 'state' | 'config'>
}

interface Row {
  check: EvolveKey
  checked: boolean
  /** Absent for a check that cannot be switched. */
  patch?: (value: boolean) => unknown
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function EvolveSettings({ t, api }: EvolveSettingsProps): ReactElement {
  const [config, setConfig] = useState<Config>()
  const [review, setReview] = useState<ReviewState>()
  const [note, setNote] = useState<string>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    api.state().then(
      (state) => { if (active) { setConfig(state.config); setReview(state.review) } },
      (error: unknown) => { if (active) setNote(t('load.failed', { detail: message(error) })) },
    )
    return () => { active = false }
  }, [api, t])

  if (config === undefined) {
    return (
      <section className="dsh-evolve-settings">
        <h3>{t('settings.title')}</h3>
        <p className="dsh-evolve-muted" role="status">{note ?? t('loading')}</p>
      </section>
    )
  }

  const save = (patch: unknown) => {
    setSaving(true)
    setNote(undefined)
    api.config(patch).then(
      (result) => { setConfig(result.config) },
      (error: unknown) => { setNote(t('settings.save.failed', { detail: message(error) })) },
    ).finally(() => { setSaving(false) })
  }
  const { skill, plugin } = config.gate
  const groups: Array<{ kind: 'skill' | 'plugin'; rows: Row[] }> = [
    { kind: 'skill', rows: [
      { check: 'check.format', checked: true },
      { check: 'check.cases', checked: skill.cases, patch: cases => ({ gate: { skill: { cases } } }) },
      { check: 'check.approval', checked: skill.approval, patch: approval => ({ gate: { skill: { approval } } }) },
    ] },
    { kind: 'plugin', rows: [
      { check: 'check.format', checked: true },
      { check: 'check.packageCheck', checked: plugin.packageCheck, patch: packageCheck => ({ gate: { plugin: { packageCheck } } }) },
      { check: 'check.cases', checked: false },
      { check: 'check.approval', checked: plugin.approval, patch: approval => ({ gate: { plugin: { approval } } }) },
    ] },
  ]

  return (
    <section className="dsh-evolve-settings">
      <h3>{t('settings.title')}</h3>
      <h4>{t('settings.gate')}</h4>
      <p className="dsh-evolve-muted">{t('settings.gate.hint')}</p>
      {groups.map(group => (
        <fieldset key={group.kind} disabled={saving} data-kind={group.kind}>
          <legend>{t(`kind.${group.kind}`)}</legend>
          {group.rows.map(({ check, checked, patch }) => (
            <label key={check}>
              <input type="checkbox" checked={checked} disabled={patch === undefined} data-check={`${group.kind}.${check.slice('check.'.length)}`}
                onChange={(event) => { if (patch !== undefined) save(patch(event.target.checked)) }} />
              <span>{t(check)}</span>
            </label>
          ))}
        </fieldset>
      ))}
      <p className="dsh-evolve-muted">{`${t('settings.cases.hint')} ${t('settings.scripts.hint')}`}</p>
      <h4>{t('settings.review')}</h4>
      <fieldset disabled={saving || review?.available === false} data-kind="review">
        <label>
          <input type="checkbox" checked={config.review.enabled} data-check="review.enabled" onChange={(event) => { save({ review: { enabled: event.target.checked } }) }} />
          <span>{t('settings.review.enabled')}</span>
        </label>
        <label>
          <span>{t('settings.review.weekday')}</span>
          <select value={config.review.weekday} disabled={!config.review.enabled} onChange={(event) => { save({ review: { weekday: Number(event.target.value) } }) }}>
            {WEEKDAYS.map(day => <option key={day} value={day}>{t(`weekday.${day}`)}</option>)}
          </select>
        </label>
        <label>
          <span>{t('settings.review.time')}</span>
          <input type="time" value={config.review.time} disabled={!config.review.enabled}
            onChange={(event) => { if (event.target.value !== '') save({ review: { time: event.target.value } }) }} />
        </label>
      </fieldset>
      <p className="dsh-evolve-muted">{t(review?.available === false ? 'review.unavailable' : 'settings.review.hint')}</p>
      <h4>{t('settings.scheduled')}</h4>
      <fieldset disabled={saving} data-kind="scheduled">
        {(['gate', 'approval'] as const).map(value => (
          <label key={value}>
            <input type="radio" name="dsh-evolve-scheduled" checked={config.scheduledChanges === value} onChange={() => { save({ scheduledChanges: value }) }} />
            <span>{t(`settings.scheduled.${value}`)}</span>
          </label>
        ))}
      </fieldset>
      <h4>{t('settings.pages')}</h4>
      <fieldset disabled={saving} data-kind="pages">
        <label>
          <input type="checkbox" checked={config.pages} data-check="pages" onChange={(event) => { save({ pages: event.target.checked }) }} />
          <span>{t('settings.pages.enabled')}</span>
        </label>
      </fieldset>
      <p className="dsh-evolve-muted">{t('settings.pages.hint')}</p>
      <h4>{t('settings.signals')}</h4>
      <fieldset disabled={saving} data-kind="signals">
        <label>
          <input type="checkbox" checked={config.signals} data-check="signals" onChange={(event) => { save({ signals: event.target.checked }) }} />
          <span>{t('settings.signals.enabled')}</span>
        </label>
      </fieldset>
      <p className="dsh-evolve-muted">{t('settings.signals.hint')}</p>
      {note !== undefined && <p className="dsh-evolve-error" role="alert">{note}</p>}
    </section>
  )
}
