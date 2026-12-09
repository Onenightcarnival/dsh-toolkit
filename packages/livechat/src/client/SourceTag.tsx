/** Mark above a conversation message the voice assistant handed over; opens the command in the voice record. */
import type { ReactElement } from 'react'
import type { LiveController } from './controller.ts'
import type { Translate } from './locales.ts'

/** Attribute that carries the request id of a marked message; the voice record finds the message by it. */
export const REQUEST_ATTRIBUTE = 'data-dsh-livechat-request'

export interface SourceTagProps {
  /** Value the selector matched: the request id of the message. */
  readonly matched: { readonly request: string }
  readonly sessionId: string
  readonly t: Translate
  readonly controller: LiveController
  /** Open the voice assistant page of a session. */
  readonly openPanel: (sessionId: string) => void
}

export function SourceTag({ matched, sessionId, t, controller, openPanel }: SourceTagProps): ReactElement {
  return (
    <button
      type="button"
      className="dsh-livechat-source"
      title={t('source.hint')}
      {...{ [REQUEST_ATTRIBUTE]: matched.request }}
      onClick={() => {
        openPanel(sessionId)
        controller.focusEntry(sessionId, matched.request)
      }}
    >
      {t('source.tag')}
    </button>
  )
}
