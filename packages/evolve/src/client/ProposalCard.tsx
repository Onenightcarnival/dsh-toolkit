/** Body of the two proposal cards: what is proposed, on what basis, and the actions open to the user. */
import { useState } from 'react'
import type { ComponentType, ReactElement, ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { CREATE_ACTION, parseDetails, START } from '../card-fields.ts'
import type { EvolveKey, Translate } from './locales.ts'

/** What the kernel's card frame hands a body. */
export interface ProposalCardProps {
  readonly proposal: { readonly action: string; readonly title: string; readonly details: unknown }
  /** Latest recorded decision; undefined while the card is unstarted. */
  readonly decision: { readonly phase: string } | undefined
  /** Title and folded brief rendered by the frame. */
  readonly summary: ReactNode
  /** The frame's dismiss-only body, shown when `details` are not valid. */
  readonly fallback: ReactNode
  readonly Folded: ComponentType<{ text: string; expandLabel: string; collapseLabel: string }>
  readonly act: (verb: string, payload?: Record<string, string>) => Promise<{ status: string; reason?: string } | undefined>
  readonly t: Translate
}

const REFUSALS: readonly string[] = ['read-only', 'exists', 'missing', 'paused']
const STATUS: Record<string, EvolveKey> = { started: 'card.started', dismissed: 'card.dismissed', failed: 'card.failed' }

export function ProposalCard({ proposal, decision, summary, fallback, Folded, act, t }: ProposalCardProps): ReactElement {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<EvolveKey>()
  const parsed = parseDetails(proposal.details)
  if (!parsed.success) return <>{fallback}</>
  const { kind, id, evidence } = parsed.data
  const creating = proposal.action === CREATE_ACTION

  const send = (verb: string, payload?: Record<string, string>) => {
    setPending(true)
    setError(undefined)
    act(verb, payload).then((result) => {
      if (result === undefined) setError('card.error.transport')
      else if (result.status === 'refused') {
        setError(REFUSALS.includes(result.reason ?? '') ? `card.error.${result.reason}` as EvolveKey : 'card.error.unavailable')
      }
    }, () => { setError('card.error.transport') }).finally(() => { setPending(false) })
  }
  const start = () => {
    send(START, { request: t(creating ? 'card.request.create' : 'card.request.improve', { kind: t(`kind.${kind}`), title: proposal.title }) })
  }
  const open = decision === undefined || decision.phase === 'failed'
  const status = decision === undefined ? undefined : STATUS[decision.phase]

  return (
    <div className="dsh-evolve-card" data-phase={decision?.phase ?? 'open'}>
      <p className="dsh-evolve-card-object">
        <span className="dsh-evolve-tag">{t(`kind.${kind}`)}</span>
        <code>{id}</code>
      </p>
      {summary}
      {evidence !== undefined && (
        <div className="dsh-evolve-card-evidence">
          <span className="dsh-evolve-card-label">{t('card.evidence')}</span>
          <Folded text={evidence} expandLabel={t('card.expand')} collapseLabel={t('card.collapse')} />
        </div>
      )}
      {status !== undefined && <p className="dsh-evolve-card-status" role="status">{t(status)}</p>}
      {error !== undefined && <p className="dsh-evolve-card-status" role="alert" data-error="true">{t(error)}</p>}
      {open && (
        <footer className="dsh-evolve-card-footer">
          <Button variant="ghost" size="sm" disabled={pending} onClick={() => { send('dismiss') }}>{t('card.dismiss')}</Button>
          <Button variant="primary" size="sm" disabled={pending} onClick={start}>{t(creating ? 'card.create' : 'card.improve')}</Button>
        </footer>
      )}
    </div>
  )
}
