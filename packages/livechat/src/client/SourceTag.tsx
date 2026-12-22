/**
 * Marks of the conversation messages the voice assistant sent: one above a message that opened a turn, which tells
 * whether it was handed over, queued behind other work or sent in place of cancelled work, and one at the head of
 * a message that joined a running turn. Each opens its command in the voice record.
 */
import type { ReactElement } from 'react'
import { openingAction } from '../protocol.ts'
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

/** Attribute of the mark at the head of a message that joined a running turn. */
export const ADDED_ATTRIBUTE = 'data-dsh-livechat-added'

export interface AddedTagProps {
  readonly sessionId: string
  readonly t: Translate
  readonly controller: LiveController
  /** Open the voice assistant page of a session. */
  readonly openPanel: (sessionId: string) => void
}

/**
 * Text of the message a mark heads, without the mark.
 * @param mark - the mark element.
 * @returns the text the voice assistant added.
 */
export function addedText(mark: Element): string {
  const label = mark.textContent ?? ''
  // The mark sits in wrappers of its own: the first ancestor that holds more than the label holds the message text.
  let holder = mark.parentElement
  while (holder !== null && (holder.textContent ?? '') === label) holder = holder.parentElement
  const whole = holder?.textContent ?? ''
  return (whole.startsWith(label) ? whole.slice(label.length) : whole).trim()
}

export function AddedTag({ sessionId, t, controller, openPanel }: AddedTagProps): ReactElement {
  return (
    <button
      type="button"
      className="dsh-livechat-source"
      data-inline="true"
      title={t('source.hint')}
      {...{ [ADDED_ATTRIBUTE]: '' }}
      onClick={(event) => {
        openPanel(sessionId)
        controller.focusEntry(sessionId, { text: addedText(event.currentTarget) })
      }}
    >
      {t('source.added')}
    </button>
  )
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
        controller.focusEntry(sessionId, { request: matched.request })
      }}
    >
      {t(`source.${openingAction(matched.request)}`)}
    </button>
  )
}
