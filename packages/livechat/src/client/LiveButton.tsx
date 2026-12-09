/** Entry to the voice assistant in the conversation input: opens the session's page in the right sidebar. */
import { useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { LiveController } from './controller.ts'
import type { Translate } from './locales.ts'

export interface LiveButtonProps {
  /** Session of the composer this control sits in. */
  readonly sessionId: string
  readonly t: Translate
  readonly controller: LiveController
  /** Open the voice assistant page of a session. */
  readonly openPanel: (sessionId: string) => void
}

function HeadsetIcon(): ReactElement {
  return (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 10.5V9a5.5 5.5 0 0 1 11 0v1.5" />
      <rect x="2.5" y="10" width="3" height="4.5" rx="1.2" />
      <rect x="12.5" y="10" width="3" height="4.5" rx="1.2" />
      <path d="M14.5 14.5c0 1.2-1.4 1.8-3.5 1.8" />
    </svg>
  )
}

export function LiveButton({ sessionId, t, controller, openPanel }: LiveButtonProps): ReactElement {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const calling = state.phase !== 'idle' && state.sessionId === sessionId
  const label = t(calling ? 'panel.open.calling' : 'panel.open')
  return (
    <span className="dsh-livechat-entry-button" data-calling={calling}>
      <Tooltip label={label} side="top" portal>
        <Button className="dsh-livechat-open" size="sm" aria-label={label} onClick={() => { openPanel(sessionId) }}>
          <HeadsetIcon />
        </Button>
      </Tooltip>
    </span>
  )
}
