/** Entry to the Evolve page in the conversation input; carries the number of items that need the user's attention. */
import { useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { EvolveStore } from './api.ts'
import { BranchIcon } from './icons.tsx'
import type { Translate } from './locales.ts'

export interface EvolveButtonProps {
  /** Session of the composer this control sits in. */
  readonly sessionId: string
  readonly t: Translate
  readonly store: EvolveStore
  /** Open the Evolve page of a session. */
  readonly openPanel: (sessionId: string) => void
}

export function EvolveButton({ sessionId, t, store, openPanel }: EvolveButtonProps): ReactElement {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  // Pending changes, plus versions that do worse than the one before them.
  const count = state.pending.length + state.objects.filter(object => object.signals?.observation?.worse === true).length
  const label = count > 0 ? t('panel.open.pending', { count }) : t('panel.open')
  return (
    <span className="dsh-evolve-entry-button" data-pending={count > 0}>
      <Tooltip label={label} side="top" portal>
        <Button className="dsh-evolve-open" size="sm" aria-label={label} onClick={() => { openPanel(sessionId) }}>
          <BranchIcon size={18} />
        </Button>
      </Tooltip>
      {count > 0 && <span className="dsh-evolve-count" aria-hidden="true">{count > 9 ? '9+' : count}</span>}
    </span>
  )
}
