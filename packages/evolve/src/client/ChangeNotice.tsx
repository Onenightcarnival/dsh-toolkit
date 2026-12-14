/** Below a finished answer: the changes its turn submitted, each with its state and the way to its record. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type { ChangeRecord } from '../model.ts'
import type { EvolveApi, EvolveStore } from './api.ts'
import type { Translate } from './locales.ts'
import { recordState, versionText } from './RecordCard.tsx'

export interface ChangeNoticeProps {
  /** Turn the answer closes. */
  readonly turn: { readonly turn: number }
  readonly sessionId: string
  readonly t: Translate
  readonly api: Pick<EvolveApi, 'rollback'>
  readonly store: EvolveStore
  /** Open the Evolve page of a session. */
  readonly openPanel: (sessionId: string) => void
}

const NONE: ChangeRecord[] = []

function Row({ record, sessionId, t, api, store, openPanel }: { record: ChangeRecord } & Omit<ChangeNoticeProps, 'turn'>): ReactElement {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const object = snapshot.objects.find(candidate => candidate.kind === record.kind && candidate.id === record.object)
  const { base } = record
  // Undo restores the version the change replaced, while the change is still the one in effect.
  const undoable = record.type === 'change' && record.status === 'effective' && base !== null && object?.effective === record.version
  const state = recordState(record, object?.effective)
  const show = () => {
    store.focus(record.id)
    openPanel(sessionId)
  }
  const undo = () => {
    if (base === null) return
    setBusy(true)
    setError(undefined)
    api.rollback(record.kind, record.object, base)
      .catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)) })
      .finally(() => { setBusy(false); void store.refresh() })
  }
  return (
    <li data-status={record.status} data-record={record.id}>
      <span className="dsh-evolve-name">{object?.title || record.object}</span>
      <span className="dsh-evolve-tag">{t(`kind.${record.kind}`)}</span>
      <span className="dsh-evolve-meta">{versionText(record, t)}</span>
      <span className="dsh-evolve-tag" data-status={state.tone}>{t(state.key)}</span>
      <button type="button" onClick={show}>{t(record.status === 'pending' ? 'action.review' : 'action.view')}</button>
      {undoable && <button type="button" disabled={busy} onClick={undo}>{t('action.undo')}</button>}
      {error !== undefined && <span className="dsh-evolve-error" role="alert">{t('error.action', { detail: error })}</span>}
    </li>
  )
}

export function ChangeNotice({ turn, sessionId, ...rest }: ChangeNoticeProps): ReactElement | null {
  const { store } = rest
  useEffect(() => store.watchSession(sessionId), [store, sessionId])
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const records = (state.sessions[sessionId] ?? NONE).filter(record => record.turn === turn.turn)
  if (records.length === 0) return null
  return (
    <ul className="dsh-evolve-notice" data-evolve-turn={turn.turn}>
      {records.map(record => <Row key={record.id} record={record} sessionId={sessionId} {...rest} />)}
    </ul>
  )
}
