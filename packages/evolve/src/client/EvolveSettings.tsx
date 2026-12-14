/** Settings section of Evolve: the gate of each object kind, the scheduled review, personalized pages and the usage record. */
import { useEffect, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { SegmentedControl, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Config } from '../model.ts'
import type { EvolveApi, ReviewState } from './api.ts'
import type { Translate } from './locales.ts'

export interface EvolveSettingsProps {
  readonly t: Translate
  readonly api: Pick<EvolveApi, 'state' | 'config'>
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One setting: its name and note on the left, its control on the right. */
function Setting({ label, hint, disabled = false, children }: { label: string; hint?: string; disabled?: boolean; children: ReactNode }): ReactElement {
  return (
    <div className="dsh-evolve-setting" data-disabled={disabled}>
      <div className="dsh-evolve-setting-text">
        <span>{label}</span>
        {hint !== undefined && <span className="dsh-evolve-sub">{hint}</span>}
      </div>
      <div className="dsh-evolve-setting-controls">{children}</div>
    </div>
  )
}

function Group({ title, name, children }: { title: string; name: string; children: ReactNode }): ReactElement {
  return (
    <div className="dsh-evolve-group" data-group={name}>
      <h4>{title}</h4>
      <div className="dsh-evolve-group-card">{children}</div>
    </div>
  )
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
        <p className={note === undefined ? 'dsh-evolve-sub' : 'dsh-evolve-error'} role="status">{note ?? t('loading')}</p>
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
  /** A switch bound to one setting; `name` identifies it to automation. */
  const toggle = (name: string, label: string, checked: boolean, patch: (value: boolean) => unknown, disabled = false) => (
    <span data-check={name}>
      <Switch label={label} checked={checked} disabled={saving || disabled} onChange={(value) => { save(patch(value)) }} />
    </span>
  )
  const { skill, plugin } = config.gate
  const noReview = review?.available === false

  return (
    <section className="dsh-evolve-settings">
      <h3>{t('settings.title')}</h3>
      {note !== undefined && <p className="dsh-evolve-error" role="alert">{note}</p>}

      <Group title={t('settings.gate.skill')} name="skill">
        <Setting label={t('check.format')} hint={t('settings.format.skill.hint')}><Tag tone="neutral">{t('settings.always')}</Tag></Setting>
        <Setting label={t('check.cases')} hint={t('settings.cases.hint')}>
          {toggle('skill.cases', t('check.cases'), skill.cases, cases => ({ gate: { skill: { cases } } }))}
        </Setting>
        <Setting label={t('check.approval')} hint={t('settings.approval.hint')}>
          {toggle('skill.approval', t('check.approval'), skill.approval, approval => ({ gate: { skill: { approval } } }))}
        </Setting>
      </Group>

      <Group title={t('settings.gate.plugin')} name="plugin">
        <Setting label={t('check.format')} hint={t('settings.format.plugin.hint')}><Tag tone="neutral">{t('settings.always')}</Tag></Setting>
        <Setting label={t('check.packageCheck')} hint={t('settings.packageCheck.hint')}>
          {toggle('plugin.packageCheck', t('check.packageCheck'), plugin.packageCheck, packageCheck => ({ gate: { plugin: { packageCheck } } }))}
        </Setting>
        <Setting label={t('check.approval')} hint={t('settings.scripts.hint')}>
          {toggle('plugin.approval', t('check.approval'), plugin.approval, approval => ({ gate: { plugin: { approval } } }))}
        </Setting>
      </Group>

      <Group title={t('settings.review')} name="review">
        <Setting label={t('settings.review.enabled')} hint={t(noReview ? 'review.unavailable' : 'settings.review.hint')} disabled={noReview}>
          {toggle('review.enabled', t('settings.review.enabled'), config.review.enabled, enabled => ({ review: { enabled } }), noReview)}
        </Setting>
        <Setting label={t('settings.review.when')} disabled={noReview || !config.review.enabled}>
          <select value={config.review.weekday} aria-label={t('settings.review.weekday')} disabled={saving || noReview || !config.review.enabled}
            onChange={(event) => { save({ review: { weekday: Number(event.target.value) } }) }}>
            {WEEKDAYS.map(day => <option key={day} value={day}>{t(`weekday.${day}`)}</option>)}
          </select>
          <input type="time" value={config.review.time} aria-label={t('settings.review.time')} disabled={saving || noReview || !config.review.enabled}
            onChange={(event) => { if (event.target.value !== '') save({ review: { time: event.target.value } }) }} />
        </Setting>
        <Setting label={t('settings.scheduled')}>
          <SegmentedControl id="dsh-evolve-scheduled" label={t('settings.scheduled')} value={config.scheduledChanges} disabled={saving}
            onChange={(value) => { save({ scheduledChanges: value }) }} options={[
              { value: 'gate', label: t('settings.scheduled.gate') },
              { value: 'approval', label: t('settings.scheduled.approval') },
            ]} />
        </Setting>
      </Group>

      <Group title={t('settings.scope')} name="scope">
        <Setting label={t('settings.pages')} hint={t('settings.pages.hint')}>
          {toggle('pages', t('settings.pages'), config.pages, pages => ({ pages }))}
        </Setting>
        <Setting label={t('settings.signals')} hint={t('settings.signals.hint')}>
          {toggle('signals', t('settings.signals'), config.signals, signals => ({ signals }))}
        </Setting>
      </Group>
    </section>
  )
}
