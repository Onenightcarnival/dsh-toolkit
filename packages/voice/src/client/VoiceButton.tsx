/** Voice mode control of the conversation input: a toggle and the current phase or failure. */
import { useEffect, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionPort, VoiceController, VoiceError } from './controller.ts'
import type { Translate, VoiceKey } from './locales.ts'

export interface VoiceButtonProps {
  /** Session of the composer this control sits in. */
  readonly sessionId: string
  readonly t: Translate
  readonly controller: VoiceController
  /** Session surface for voice mode, or undefined while the session is not bound. */
  readonly portOf: (sessionId: string) => SessionPort | undefined
}

function WaveIcon(): ReactElement {
  return (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path className="dsh-voice-bar" d="M3.5 7v4" />
      <path className="dsh-voice-bar" d="M7 4.5v9" />
      <path className="dsh-voice-bar" d="M11 6v6" />
      <path className="dsh-voice-bar" d="M14.5 7.5v3" />
    </svg>
  )
}

function errorText(error: VoiceError, t: Translate): string {
  return t(`error.${error.code}` satisfies VoiceKey, { detail: error.detail })
}

export function VoiceButton({ sessionId, t, controller, portOf }: VoiceButtonProps): ReactElement {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const active = state.phase !== 'off' && state.sessionId === sessionId

  useEffect(() => () => {
    if (controller.getSnapshot().sessionId === sessionId) controller.stop()
  }, [controller, sessionId])

  const toggle = (): void => {
    if (active) {
      controller.stop()
      return
    }
    const port = portOf(sessionId)
    if (port === undefined) {
      controller.reject({ code: 'session', detail: sessionId })
      return
    }
    void controller.start(sessionId, port)
  }

  const status = state.error !== undefined
    ? errorText(state.error, t)
    : active ? t(`phase.${state.phase}` satisfies VoiceKey) : ''

  return (
    <span className="dsh-voice" data-active={active} data-phase={active ? state.phase : 'off'}>
      {status !== '' && (
        <span className="dsh-voice-status" role="status" data-error={state.error !== undefined} title={status}>{status}</span>
      )}
      <Tooltip label={t(active ? 'stop' : 'start.hint')} side="top" portal>
        <Button className="dsh-voice-button" size="sm" aria-label={t(active ? 'stop' : 'start')} aria-pressed={active} onClick={toggle}>
          <WaveIcon />
        </Button>
      </Tooltip>
    </span>
  )
}
