/** One managed object: the version in effect, how the host carries it, its version history and its signals. */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChangeRecord } from '../model.ts'
import type { EvolveApi, EvolveStore, ObjectSummary, PageModules, Signal } from './api.ts'
import { BackIcon, MoreIcon, PluginIcon, SkillIcon } from './icons.tsx'
import type { Translate } from './locales.ts'
import { RecordCard, recordTime } from './RecordCard.tsx'

export interface ObjectViewProps {
  readonly object: ObjectSummary
  /** Record to scroll to and open. */
  readonly focus: string | undefined
  /** This page runs an earlier client half of the plugin than the host publishes. */
  readonly behind: boolean
  readonly page?: PageModules | undefined
  readonly back: () => void
  readonly t: Translate
  readonly api: EvolveApi
  readonly store: EvolveStore
}

interface MenuItem {
  id: string
  label: string
  danger?: boolean
  run: () => void
}

/** A button that opens a short list of actions below it. */
function MoreMenu({ label, items }: { label: string; items: MenuItem[] }): ReactElement {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return (
    <div className="dsh-evolve-menu" ref={root}>
      <Button variant="ghost" size="sm" className="dsh-evolve-icon-button" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => { setOpen(!open) }}>
        <MoreIcon />
      </Button>
      {open && (
        <div className="dsh-evolve-menu-list" role="menu">
          {items.map(item => (
            <button key={item.id} type="button" role="menuitem" data-menu={item.id} data-danger={item.danger === true} onClick={() => { setOpen(false); item.run() }}>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Signals({ object, signals, t, api, act, busy }: {
  object: ObjectSummary
  signals: Signal[]
  t: Translate
  busy: boolean
  act: (action: () => Promise<unknown>, done?: () => void) => void
  api: EvolveApi
}): ReactElement {
  const [problem, setProblem] = useState('')
  return (
    <div className="dsh-evolve-pane" data-evolve-signals>
      {object.effective !== null && (
        <form className="dsh-evolve-problem" onSubmit={(event) => { event.preventDefault(); if (problem.trim() !== '') act(() => api.problem(object.kind, object.id, problem.trim()), () => { setProblem('') }) }}>
          <input type="text" value={problem} maxLength={300} placeholder={t('problem.placeholder')} aria-label={t('problem.placeholder')}
            onChange={(event) => { setProblem(event.target.value) }} />
          <Button type="submit" variant="outline" size="sm" disabled={busy || problem.trim() === ''}>{t('problem.submit')}</Button>
        </form>
      )}
      {signals.length === 0 && <p className="dsh-evolve-empty">{t('signals.none')}</p>}
      {signals.length > 0 && (
        <ul className="dsh-evolve-list dsh-evolve-signals">
          {signals.map((signal, index) => (
            <li key={`${signal.time}/${String(index)}`}>
              <span className="dsh-evolve-signal-head">
                <Tag tone={signal.type === 'problem' ? 'warning' : 'danger'}>{t(`signals.type.${signal.type}`)}</Tag>
                <span className="dsh-evolve-sub">{`${t('version', { version: signal.version })} · ${recordTime(signal.time)}`}</span>
              </span>
              {signal.detail !== undefined && <span className="dsh-evolve-reason">{signal.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ObjectView({ object, focus, behind, page, back, t, api, store }: ObjectViewProps): ReactElement {
  const [records, setRecords] = useState<ChangeRecord[]>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'versions' | 'signals'>('versions')
  const [removing, setRemoving] = useState<'release' | 'delete'>()
  // The summary changes whenever a record of the object does, so it is the signal to read the history again.
  const stamp = `${String(object.effective)}/${String(object.versions)}/${String(object.pending)}/${String(object.paused)}`
  useEffect(() => {
    let active = true
    api.history(object.kind, object.id).then(
      (result) => { if (active) { setRecords(result.records); setError(undefined) } },
      (reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)) },
    )
    return () => { active = false }
  }, [api, object.kind, object.id, stamp])

  const [signals, setSignals] = useState<Signal[]>([])
  const strong = object.signals?.strong ?? 0
  useEffect(() => {
    let active = true
    api.signals(object.kind, object.id).then((result) => { if (active) setSignals(result.signals) }, () => undefined)
    return () => { active = false }
  }, [api, object.kind, object.id, strong])

  const act = (action: () => Promise<unknown>, done?: () => void) => {
    setBusy(true)
    setError(undefined)
    action().then(done, (reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)) })
      .finally(() => { setBusy(false); void store.refresh() })
  }
  const summary = object.signals
  const failure = object.package === undefined ? undefined : page?.failure(object.package)
  const own = object.package !== undefined && !object.package.startsWith('@dsh-evolve/')
  const state = object.effective === null ? { key: 'object.none', tone: 'outline' } as const
    : object.restart ? { key: 'status.restart', tone: 'warning' } as const
      : object.paused ? { key: 'object.paused', tone: 'neutral' } as const : { key: 'status.effective', tone: 'success' } as const

  return (
    <>
      <header className="dsh-evolve-top">
        <Button variant="ghost" size="sm" className="dsh-evolve-icon-button" aria-label={t('action.back')} title={t('action.back')} data-action="back" onClick={back}>
          <BackIcon />
        </Button>
        <span className="dsh-evolve-top-title">{object.title || object.id}</span>
        <MoreMenu label={t('action.more')} items={[
          { id: 'pause', label: t(object.paused ? 'action.resume' : 'action.pause'), run: () => { act(() => api.pause(object.kind, object.id, !object.paused)) } },
          { id: 'release', label: t('remove.release'), run: () => { setRemoving('release') } },
          { id: 'delete', label: t('remove.delete'), danger: true, run: () => { setRemoving('delete') } },
        ]} />
      </header>

      <section className="dsh-evolve-hero" data-kind={object.kind}>
        <div className="dsh-evolve-hero-main">
          <span className="dsh-evolve-glyph" data-kind={object.kind} data-size="lg">{object.kind === 'skill' ? <SkillIcon /> : <PluginIcon />}</span>
          <div className="dsh-evolve-headline">
            <span className="dsh-evolve-hero-version">
              {object.effective === null ? t('object.none') : t('version', { version: object.effective })}
              {object.packageVersion !== undefined && <span className="dsh-evolve-code">{object.packageVersion}</span>}
            </span>
            <span className="dsh-evolve-sub">{`${t(`kind.${object.kind}`)}${own ? ` · ${String(object.package)}` : ` · ${object.id}`}`}</span>
          </div>
          <Tag tone={state.tone} className="dsh-evolve-state">{t(state.key)}</Tag>
        </div>
        {summary !== undefined && (
          <dl className="dsh-evolve-stats">
            <div><dt>{t('stat.uses')}</dt><dd>{summary.uses}</dd></div>
            <div><dt>{t('stat.stopped')}</dt><dd>{summary.stopped}</dd></div>
            <div data-alert={summary.strong > 0}><dt>{t('stat.strong')}</dt><dd>{summary.strong}</dd></div>
          </dl>
        )}
      </section>

      {object.restart === true && <p className="dsh-evolve-callout" data-tone="warning" data-evolve-restart>{t('restart.hint')}</p>}
      {(behind || failure !== undefined) && (
        <div className="dsh-evolve-callout" data-tone="warning" data-evolve-behind>
          <p>{failure === undefined ? t('behind.hint') : t('behind.failed', { detail: failure })}</p>
          <Button variant="outline" size="sm" onClick={() => { page?.reload() }}>{t('behind.reload')}</Button>
        </div>
      )}
      {object.health !== undefined && object.health.state !== 'ok' && (
        <div className="dsh-evolve-callout" data-tone="danger" data-health={object.health.state}>
          <p><strong>{t(`health.${object.health.state}`)}</strong>{` · ${t(`health.${object.health.state}.hint`)}`}</p>
          {object.health.detail !== undefined && <p className="dsh-evolve-error">{object.health.detail}</p>}
        </div>
      )}
      {summary?.needsImprovement === true && (
        <p className="dsh-evolve-callout" data-tone="warning"><strong>{t('signals.needs')}</strong>{` · ${t('signals.needs.hint', { count: summary.recentStrong })}`}</p>
      )}
      {summary?.observation?.worse === true && (
        <p className="dsh-evolve-callout" data-tone="danger">
          <strong>{t('signals.worse')}</strong>
          {` · ${t('signals.worse.hint', {
            version: summary.version, uses: summary.observation.uses, signals: summary.observation.signals,
            previous: summary.observation.previous, before: summary.observation.previousSignals,
          })}`}
        </p>
      )}
      {removing !== undefined && (
        <div className="dsh-evolve-callout" data-tone={removing === 'delete' ? 'danger' : 'neutral'} data-evolve-remove>
          <p>{t(`remove.${removing}.confirm`)}</p>
          <div className="dsh-evolve-actions">
            <Button variant="primary" size="sm" disabled={busy} data-action="confirm" onClick={() => { act(() => api.remove(object.kind, object.id, removing), back) }}>
              {t(`remove.${removing}`)}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setRemoving(undefined) }}>{t('action.cancel')}</Button>
          </div>
        </div>
      )}
      {error !== undefined && <p className="dsh-evolve-error" role="alert">{t('error.action', { detail: error })}</p>}

      <SegmentedControl id={`dsh-evolve-tabs-${object.kind}-${object.id}`} className="dsh-evolve-tabs" label={object.title || object.id} value={tab} onChange={setTab} options={[
        { value: 'versions', label: `${t('tab.versions')} · ${String(object.versions)}` },
        { value: 'signals', label: strong > 0 ? `${t('tab.signals')} · ${String(strong)}` : t('tab.signals') },
      ]} />
      {tab === 'versions' && (
        <div className="dsh-evolve-pane">
          {records === undefined && error === undefined && <p className="dsh-evolve-empty">{t('loading')}</p>}
          <ol className="dsh-evolve-timeline">
            {(records ?? []).map(record => (
              <RecordCard key={record.id} layout="step" record={record} title={object.title || object.id} open={record.id === focus}
                effective={object.effective} restart={object.restart === true} t={t} api={api} store={store} />
            ))}
          </ol>
        </div>
      )}
      {tab === 'signals' && <Signals object={object} signals={signals} t={t} api={api} act={act} busy={busy} />}
    </>
  )
}
