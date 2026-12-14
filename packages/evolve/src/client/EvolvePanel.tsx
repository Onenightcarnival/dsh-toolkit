/** The Evolve page of the right sidebar: pending changes, managed objects, each object's history, and review runs. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type { ChangeRecord, Kind } from '../model.ts'
import type { Adoptable, EvolveApi, EvolveStore, ObjectSummary, ReviewState, Signal } from './api.ts'
import type { Translate } from './locales.ts'
import { RecordCard, recordState, recordTime } from './RecordCard.tsx'

export interface EvolvePanelProps {
  readonly t: Translate
  readonly api: EvolveApi
  readonly store: EvolveStore
}

interface Selection {
  kind: Kind
  id: string
}

const titleOf = (objects: ObjectSummary[], kind: Kind, id: string) => objects.find(object => object.kind === kind && object.id === id)?.title || id

function ObjectHistory({ object, focus, t, api, store, back }: {
  object: ObjectSummary
  focus: string | undefined
  back: () => void
} & EvolvePanelProps): ReactElement {
  const [records, setRecords] = useState<ChangeRecord[]>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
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
  const [problem, setProblem] = useState('')
  const [removing, setRemoving] = useState<'release' | 'delete'>()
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
  const togglePause = () => { act(() => api.pause(object.kind, object.id, !object.paused)) }
  const summary = object.signals
  return (
    <>
      <div className="dsh-evolve-bar">
        <button type="button" onClick={back}>{`‹ ${t('action.back')}`}</button>
        <span className="dsh-evolve-name">{object.title || object.id}</span>
        <button type="button" disabled={busy} aria-pressed={object.paused} onClick={togglePause}>{t(object.paused ? 'action.resume' : 'action.pause')}</button>
      </div>
      <p className="dsh-evolve-meta">
        {`${t(`kind.${object.kind}`)} · ${object.effective === null ? t('object.none') : t('version', { version: object.effective })}`}
        {object.packageVersion === undefined ? '' : ` · ${object.packageVersion}`}
        {object.paused ? ` · ${t('object.paused')}` : ''}
      </p>
      {object.package !== undefined && !object.package.startsWith('@dsh-evolve/') && <p className="dsh-evolve-meta">{t('object.package', { name: object.package })}</p>}
      {object.health !== undefined && object.health.state !== 'ok' && (
        <p className="dsh-evolve-hint" data-health={object.health.state}>
          {`${t(`health.${object.health.state}`)} · ${t(`health.${object.health.state}.hint`)}`}
          {object.health.detail !== undefined && <span className="dsh-evolve-error">{` ${object.health.detail}`}</span>}
        </p>
      )}
      {summary !== undefined && (
        <section data-evolve-signals>
          <p className="dsh-evolve-meta">{t('signals.line', { version: summary.version, uses: summary.uses, stopped: summary.stopped, strong: summary.strong })}</p>
          {summary.needsImprovement && <p className="dsh-evolve-hint">{`${t('signals.needs')} · ${t('signals.needs.hint', { count: summary.recentStrong })}`}</p>}
          {summary.observation?.worse === true && (
            <p className="dsh-evolve-hint">
              {`${t('signals.worse')} · ${t('signals.worse.hint', {
                version: summary.version, uses: summary.observation.uses, signals: summary.observation.signals,
                previous: summary.observation.previous, before: summary.observation.previousSignals,
              })}`}
            </p>
          )}
          {signals.length > 0 && (
            <details className="dsh-evolve-changes">
              <summary>{`${t('signals.recent')} · ${String(signals.length)}`}</summary>
              <ul className="dsh-evolve-signals">
                {signals.map((signal, index) => (
                  <li key={`${signal.time}/${String(index)}`}>
                    <span className="dsh-evolve-meta">{`${t(`signals.type.${signal.type}`)} · ${t('version', { version: signal.version })} · ${recordTime(signal.time)}`}</span>
                    {signal.detail !== undefined && <span>{signal.detail}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {object.effective !== null && (
            <div className="dsh-evolve-problem">
              <input type="text" value={problem} maxLength={300} placeholder={t('problem.placeholder')} aria-label={t('problem.placeholder')}
                onChange={(event) => { setProblem(event.target.value) }} />
              <button type="button" disabled={busy || problem.trim() === ''} onClick={() => { act(() => api.problem(object.kind, object.id, problem.trim()), () => { setProblem('') }) }}>
                {t('problem.submit')}
              </button>
            </div>
          )}
        </section>
      )}
      <h3>{t('section.history')}</h3>
      {error !== undefined && <p className="dsh-evolve-error">{t('error.action', { detail: error })}</p>}
      {records === undefined && error === undefined && <p className="dsh-evolve-muted">{t('loading')}</p>}
      {(records ?? []).map(record => (
        <RecordCard key={record.id} record={record} title={object.title || object.id} open={record.id === focus}
          effective={object.effective} t={t} api={api} store={store} />
      ))}
      <div className="dsh-evolve-actions" data-evolve-remove>
        <button type="button" disabled={busy} aria-pressed={removing === 'release'} onClick={() => { setRemoving(removing === 'release' ? undefined : 'release') }}>{t('remove.release')}</button>
        <button type="button" disabled={busy} aria-pressed={removing === 'delete'} onClick={() => { setRemoving(removing === 'delete' ? undefined : 'delete') }}>{t('remove.delete')}</button>
      </div>
      {removing !== undefined && (
        <div className="dsh-evolve-return">
          <p className="dsh-evolve-muted">{t(`remove.${removing}.confirm`)}</p>
          <div className="dsh-evolve-actions">
            <button type="button" data-kind="primary" disabled={busy} onClick={() => { act(() => api.remove(object.kind, object.id, removing), back) }}>{t('remove.confirm')}</button>
            <button type="button" disabled={busy} onClick={() => { setRemoving(undefined) }}>{t('action.cancel')}</button>
          </div>
        </div>
      )}
    </>
  )
}

function AdoptSection({ adoptable, t, api, store }: { adoptable: Adoptable[] } & EvolvePanelProps): ReactElement {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const adopt = (id: string) => {
    setBusy(true)
    setError(undefined)
    api.adopt(id, t('adopt.reason')).catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)) })
      .finally(() => { setBusy(false); void store.refresh() })
  }
  return (
    <section data-evolve-adopt>
      <h3>{t('adopt.title')}</h3>
      <p className="dsh-evolve-muted">{t('adopt.hint')}</p>
      {error !== undefined && <p className="dsh-evolve-error">{t('error.action', { detail: error })}</p>}
      <ul className="dsh-evolve-reviews">
        {adoptable.map(skill => (
          <li key={skill.id}>
            <span className="dsh-evolve-name">{skill.id}</span>
            <button type="button" disabled={busy} onClick={() => { adopt(skill.id) }}>{t('adopt.action')}</button>
            <span className="dsh-evolve-meta">{skill.description}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function ReviewSection({ review, enabled, objects, t, api, store }: { review: ReviewState; enabled: boolean; objects: ObjectSummary[] } & EvolvePanelProps): ReactElement {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean }>()
  const run = () => {
    setBusy(true)
    setNote(undefined)
    api.review().then(
      () => { setNote({ text: t('review.started'), error: false }) },
      (reason: unknown) => {
        const detail = reason instanceof Error ? reason.message : String(reason)
        setNote({ text: detail === 'pending' ? t('review.pending') : t('error.action', { detail }), error: true })
      },
    ).finally(() => { setBusy(false); void store.refresh() })
  }
  return (
    <section data-evolve-review>
      <div className="dsh-evolve-bar">
        <h3>{t('review.title')}</h3>
        {review.scheduled && <button type="button" disabled={busy} onClick={run}>{t('review.run')}</button>}
      </div>
      {!review.available && <p className="dsh-evolve-muted">{t('review.unavailable')}</p>}
      {review.error !== undefined && <p className="dsh-evolve-error">{t('review.failed', { detail: review.error })}</p>}
      {review.available && !enabled && <p className="dsh-evolve-muted">{t('review.off')}</p>}
      {review.available && enabled && review.runs.length === 0 && <p className="dsh-evolve-muted">{t('review.none')}</p>}
      {note !== undefined && <p className={note.error ? 'dsh-evolve-error' : 'dsh-evolve-muted'} role="status">{note.text}</p>}
      <ul className="dsh-evolve-reviews">
        {review.runs.map(entry => (
          <li key={entry.session}>
            <span className="dsh-evolve-meta">{`${recordTime(entry.time)} · ${t('review.line', { uses: entry.uses, changes: entry.records.length })}`}</span>
            {entry.records.map(record => (
              <button key={record.id} type="button" onClick={() => { store.focus(record.id) }}>
                {`${titleOf(objects, record.kind, record.object)} · ${t(recordState(record, objects.find(object => object.kind === record.kind && object.id === record.object)?.effective).key)}`}
              </button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function EvolvePanel({ t, api, store }: EvolvePanelProps): ReactElement {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [selected, setSelected] = useState<Selection>()
  const [focus, setFocus] = useState<string>()

  // A record another surface pointed at opens its object's history.
  useEffect(() => {
    if (state.focus === undefined) return
    const known = [...state.pending, ...Object.values(state.sessions).flat(), ...(state.review?.runs ?? []).flatMap(run => run.records)]
    const record = known.find(candidate => candidate.id === state.focus)
    if (record !== undefined) {
      setFocus(record.id)
      setSelected(record.status === 'pending' ? undefined : { kind: record.kind, id: record.object })
    }
    store.focus(undefined)
  }, [state.focus, state.pending, state.sessions, state.review, store])

  useEffect(() => {
    if (focus === undefined) return
    const frame = requestAnimationFrame(() => {
      document.querySelector(`.dsh-evolve [data-record="${focus}"]`)?.scrollIntoView({ block: 'nearest' })
    })
    return () => { cancelAnimationFrame(frame) }
  }, [focus, selected])

  const object = selected === undefined ? undefined : state.objects.find(candidate => candidate.kind === selected.kind && candidate.id === selected.id)
  if (object !== undefined) {
    return (
      <div className="dsh-evolve">
        <ObjectHistory object={object} focus={focus} t={t} api={api} store={store} back={() => { setSelected(undefined); setFocus(undefined) }} />
      </div>
    )
  }

  const gate = state.config?.gate
  return (
    <div className="dsh-evolve">
      {!state.loaded && <p className="dsh-evolve-muted">{t('loading')}</p>}
      {state.error !== undefined && <p className="dsh-evolve-error">{t('load.failed', { detail: state.error })}</p>}
      {state.hook?.attached === false && <p className="dsh-evolve-hint" data-evolve-hook>{t('hook.detached', { reason: state.hook.reason ?? '' })}</p>}
      {state.pending.length > 0 && (
        <section>
          <h3>{`${t('section.pending')} · ${String(state.pending.length)}`}</h3>
          {state.pending.map(record => (
            <RecordCard key={record.id} record={record} title={titleOf(state.objects, record.kind, record.object)}
              open={record.id === focus || state.pending.length === 1} t={t} api={api} store={store} />
          ))}
        </section>
      )}
      <section>
        <h3>{t('section.objects')}</h3>
        {state.loaded && state.objects.length === 0 && <p className="dsh-evolve-muted">{t('empty')}</p>}
        <ul className="dsh-evolve-objects">
          {state.objects.map(item => (
            <li key={`${item.kind}/${item.id}`}>
              <button type="button" data-object={`${item.kind}/${item.id}`} onClick={() => { setSelected({ kind: item.kind, id: item.id }); setFocus(undefined) }}>
                <span className="dsh-evolve-name">{item.title || item.id}</span>
                <span className="dsh-evolve-tag">{t(`kind.${item.kind}`)}</span>
                <span className="dsh-evolve-meta">
                  {item.effective === null ? t('object.none') : t('version', { version: item.effective })}
                  {item.packageVersion === undefined ? '' : ` · ${item.packageVersion}`}
                  {item.paused ? ` · ${t('object.paused')}` : ''}
                </span>
                {item.health !== undefined && item.health.state !== 'ok' && <span className="dsh-evolve-tag" data-status="failed">{t(`health.${item.health.state}`)}</span>}
                {item.signals?.needsImprovement === true && <span className="dsh-evolve-tag" data-status="pending">{t('signals.needs')}</span>}
                {item.signals?.observation?.worse === true && <span className="dsh-evolve-tag" data-status="failed">{t('signals.worse')}</span>}
                {item.pending > 0 && <span className="dsh-evolve-tag" data-status="pending">{t('status.pending')}</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>
      {state.adoptable.length > 0 && <AdoptSection adoptable={state.adoptable} t={t} api={api} store={store} />}
      {state.review !== undefined && state.config !== undefined && (
        <ReviewSection review={state.review} enabled={state.config.review.enabled} objects={state.objects} t={t} api={api} store={store} />
      )}
      {gate !== undefined && (
        <p className="dsh-evolve-muted">
          {t('gate.summary', { skill: t(gate.skill.approval ? 'gate.approval' : 'gate.auto'), plugin: t(gate.plugin.approval ? 'gate.approval' : 'gate.auto') })}
        </p>
      )}
    </div>
  )
}
