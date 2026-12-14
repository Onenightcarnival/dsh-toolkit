/** The Evolve page of the right sidebar: figures, pending changes, managed objects, review runs, and one object's detail. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { Button, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Config, Kind } from '../model.ts'
import type { Adoptable, EvolveApi, EvolveStore, ObjectSummary, PageModules, ReviewState } from './api.ts'
import { ChevronIcon, PluginIcon, SkillIcon } from './icons.tsx'
import type { EvolveKey, Translate } from './locales.ts'
import { ObjectView } from './ObjectView.tsx'
import { RecordCard, recordState, recordTime } from './RecordCard.tsx'

export interface EvolvePanelProps {
  readonly t: Translate
  readonly api: EvolveApi
  readonly store: EvolveStore
  /** What this page runs of the client halves the host publishes; absent where the page cannot tell. */
  readonly page?: PageModules
}

interface Selection {
  kind: Kind
  id: string
}

const keyOf = (object: { kind: Kind; id: string }) => `${object.kind}/${object.id}`
const titleOf = (objects: ObjectSummary[], kind: Kind, id: string) => objects.find(object => object.kind === kind && object.id === id)?.title || id

/** How long this page may run an earlier client half before the difference is reported. */
const BEHIND_AFTER_MS = 5000

/**
 * Plugins whose client half this page runs at an earlier revision than the host publishes. A page follows the host
 * within a moment, so a difference counts once it has lasted.
 * @returns keys of the objects concerned.
 */
function useBehind(objects: ObjectSummary[], page: PageModules | undefined): ReadonlySet<string> {
  const since = useRef(new Map<string, number>())
  const [behind, setBehind] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (page === undefined) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      const now = Date.now()
      const next = new Set<string>()
      let waiting = false
      for (const object of objects) {
        const key = keyOf(object)
        const differs = object.client !== undefined && object.package !== undefined && object.restart !== true && page.revision(object.package) !== object.client
        if (!differs) {
          since.current.delete(key)
          continue
        }
        const first = since.current.get(key) ?? now
        since.current.set(key, first)
        if (now - first >= BEHIND_AFTER_MS) next.add(key)
        else waiting = true
      }
      setBehind(previous => previous.size === next.size && [...next].every(key => previous.has(key)) ? previous : next)
      if (waiting) timer = setTimeout(check, 1500)
    }
    check()
    return () => { clearTimeout(timer) }
  }, [objects, page])
  return behind
}

/** Whether an object needs the user's attention beyond a pending change. */
function needsAttention(object: ObjectSummary, behind: ReadonlySet<string>): boolean {
  return (object.health !== undefined && object.health.state !== 'ok') || object.signals?.needsImprovement === true
    || object.signals?.observation?.worse === true || object.restart === true || behind.has(keyOf(object))
}

function ObjectRow({ object, behind, t, open }: { object: ObjectSummary; behind: boolean; t: Translate; open: () => void }): ReactElement {
  return (
    <li>
      <button type="button" className="dsh-evolve-row" data-object={keyOf(object)} onClick={open}>
        <span className="dsh-evolve-glyph" data-kind={object.kind}>{object.kind === 'skill' ? <SkillIcon /> : <PluginIcon />}</span>
        <span className="dsh-evolve-headline">
          <span className="dsh-evolve-name">{object.title || object.id}</span>
          <span className="dsh-evolve-sub">
            {`${t(`kind.${object.kind}`)} · ${object.effective === null ? t('object.none') : t('version', { version: object.effective })}`}
            {object.packageVersion === undefined ? '' : ` · ${object.packageVersion}`}
          </span>
        </span>
        <span className="dsh-evolve-badges">
          {object.pending > 0 && <Tag tone="warning">{t('status.pending')}</Tag>}
          {object.restart === true && <Tag tone="warning">{t('status.restart')}</Tag>}
          {behind && <Tag tone="warning">{t('behind')}</Tag>}
          {object.health !== undefined && object.health.state !== 'ok' && <Tag tone="danger">{t(`health.${object.health.state}`)}</Tag>}
          {object.signals?.observation?.worse === true && <Tag tone="danger">{t('signals.worse')}</Tag>}
          {object.signals?.needsImprovement === true && <Tag tone="info">{t('signals.needs')}</Tag>}
          {object.paused && <Tag tone="neutral">{t('object.paused')}</Tag>}
        </span>
        <span className="dsh-evolve-chevron"><ChevronIcon /></span>
      </button>
    </li>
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
    <details className="dsh-evolve-section dsh-evolve-fold" data-evolve-adopt>
      <summary>
        <h3>{t('adopt.title')}</h3>
        <span className="dsh-evolve-count-text">{adoptable.length}</span>
      </summary>
      <p className="dsh-evolve-sub">{t('adopt.hint')}</p>
      {error !== undefined && <p className="dsh-evolve-error">{t('error.action', { detail: error })}</p>}
      <ul className="dsh-evolve-list">
        {adoptable.map(skill => (
          <li key={skill.id} className="dsh-evolve-row" data-static="true">
            <span className="dsh-evolve-glyph" data-kind="skill"><SkillIcon /></span>
            <span className="dsh-evolve-headline">
              <span className="dsh-evolve-name">{skill.id}</span>
              <span className="dsh-evolve-sub">{skill.description}</span>
            </span>
            <Button variant="outline" size="sm" disabled={busy} data-adopt={skill.id} onClick={() => { adopt(skill.id) }}>{t('adopt.action')}</Button>
          </li>
        ))}
      </ul>
    </details>
  )
}

const RUNS_SHOWN = 3

function ReviewSection({ review, config, objects, t, api, store }: { review: ReviewState; config: Config; objects: ObjectSummary[] } & EvolvePanelProps): ReactElement {
  const [busy, setBusy] = useState(false)
  const [all, setAll] = useState(false)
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
  const { enabled, weekday, time } = config.review
  const runs = all ? review.runs : review.runs.slice(0, RUNS_SHOWN)
  const status = !review.available ? t('review.unavailable') : !enabled ? t('review.off') : t('review.schedule', { day: t(`weekday.${weekday}` as EvolveKey), time })
  return (
    <section className="dsh-evolve-section" data-evolve-review>
      <div className="dsh-evolve-section-head">
        <h3>{t('review.title')}</h3>
        <span className="dsh-evolve-sub">{status}</span>
        {review.scheduled && <Button variant="outline" size="sm" disabled={busy} data-action="review" onClick={run}>{t('review.run')}</Button>}
      </div>
      {review.error !== undefined && <p className="dsh-evolve-error">{t('review.failed', { detail: review.error })}</p>}
      {note !== undefined && <p className={note.error ? 'dsh-evolve-error' : 'dsh-evolve-sub'} role="status">{note.text}</p>}
      {review.available && enabled && review.runs.length === 0 && <p className="dsh-evolve-empty">{t('review.none')}</p>}
      {runs.length > 0 && (
        <ul className="dsh-evolve-list">
          {runs.map(entry => (
            <li key={entry.session} className="dsh-evolve-run">
              <span className="dsh-evolve-run-head">
                <span className="dsh-evolve-run-time">{recordTime(entry.time)}</span>
                <span className="dsh-evolve-sub">{t('review.line', { uses: entry.uses, changes: entry.records.length })}</span>
              </span>
              {entry.records.length > 0 && (
                <span className="dsh-evolve-chips">
                  {entry.records.map((record) => {
                    const state = recordState(record, objects.find(object => object.kind === record.kind && object.id === record.object)?.effective)
                    return (
                      <button key={record.id} type="button" className="dsh-evolve-chip" data-state={state.state} onClick={() => { store.focus(record.id) }}>
                        <span className="dsh-evolve-name">{titleOf(objects, record.kind, record.object)}</span>
                        <span>{t(state.key)}</span>
                      </button>
                    )
                  })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {review.runs.length > RUNS_SHOWN && !all && (
        <Button variant="ghost" size="sm" className="dsh-evolve-more" onClick={() => { setAll(true) }}>{t('review.more', { count: review.runs.length })}</Button>
      )}
    </section>
  )
}

export function EvolvePanel({ t, api, store, page }: EvolvePanelProps): ReactElement {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [selected, setSelected] = useState<Selection>()
  const [focus, setFocus] = useState<string>()
  const [filter, setFilter] = useState<'all' | Kind>('all')
  const behind = useBehind(state.objects, page)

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
      <div className="dsh-evolve" data-view="object">
        <ObjectView object={object} focus={focus} behind={behind.has(keyOf(object))} page={page} t={t} api={api} store={store}
          back={() => { setSelected(undefined); setFocus(undefined) }} />
      </div>
    )
  }

  const gate = state.config?.gate
  const kinds = new Set(state.objects.map(item => item.kind))
  const shown = state.objects.filter(item => filter === 'all' || item.kind === filter)
  const attention = state.objects.filter(item => needsAttention(item, behind)).length
  return (
    <div className="dsh-evolve" data-view="overview">
      {state.error !== undefined && <p className="dsh-evolve-error">{t('load.failed', { detail: state.error })}</p>}
      {state.hook?.attached === false && <p className="dsh-evolve-callout" data-tone="warning" data-evolve-hook>{t('hook.detached', { reason: state.hook.reason ?? '' })}</p>}
      <dl className="dsh-evolve-stats" data-evolve-stats>
        <div><dt>{t('stat.objects')}</dt><dd>{state.loaded ? state.objects.length : '–'}</dd></div>
        <div data-alert={state.pending.length > 0}><dt>{t('stat.pending')}</dt><dd>{state.loaded ? state.pending.length : '–'}</dd></div>
        <div data-alert={attention > 0}><dt>{t('stat.attention')}</dt><dd>{state.loaded ? attention : '–'}</dd></div>
      </dl>
      {state.pending.length > 0 && (
        <section className="dsh-evolve-section" data-evolve-pending>
          <div className="dsh-evolve-section-head">
            <h3>{t('section.pending')}</h3>
            <span className="dsh-evolve-count-text">{state.pending.length}</span>
          </div>
          {state.pending.map(record => (
            <RecordCard key={record.id} record={record} title={titleOf(state.objects, record.kind, record.object)}
              open={record.id === focus || state.pending.length === 1} t={t} api={api} store={store} />
          ))}
        </section>
      )}
      <section className="dsh-evolve-section" data-evolve-objects>
        <div className="dsh-evolve-section-head">
          <h3>{t('section.objects')}</h3>
          {kinds.size > 1 && (
            <SegmentedControl id="dsh-evolve-filter" className="dsh-evolve-filter" label={t('section.objects')} value={filter} onChange={setFilter} options={[
              { value: 'all', label: t('filter.all') },
              { value: 'skill', label: t('kind.skill') },
              { value: 'plugin', label: t('kind.plugin') },
            ]} />
          )}
        </div>
        {!state.loaded && <p className="dsh-evolve-empty">{t('loading')}</p>}
        {state.loaded && state.objects.length === 0 && <p className="dsh-evolve-empty">{t('empty')}</p>}
        {shown.length > 0 && (
          <ul className="dsh-evolve-list">
            {shown.map(item => (
              <ObjectRow key={keyOf(item)} object={item} behind={behind.has(keyOf(item))} t={t} open={() => { setSelected({ kind: item.kind, id: item.id }); setFocus(undefined) }} />
            ))}
          </ul>
        )}
      </section>
      {state.review !== undefined && state.config !== undefined && (
        <ReviewSection review={state.review} config={state.config} objects={state.objects} t={t} api={api} store={store} />
      )}
      {state.adoptable.length > 0 && <AdoptSection adoptable={state.adoptable} t={t} api={api} store={store} />}
      {gate !== undefined && (
        <p className="dsh-evolve-foot">
          {t('gate.summary', { skill: t(gate.skill.approval ? 'gate.approval' : 'gate.auto'), plugin: t(gate.plugin.approval ? 'gate.approval' : 'gate.auto') })}
        </p>
      )}
    </div>
  )
}
