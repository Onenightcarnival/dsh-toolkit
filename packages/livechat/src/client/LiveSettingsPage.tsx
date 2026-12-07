/** Settings section of live chat: key state, model, voice, extra instructions and the model of tasks. */
import { useEffect, useId, useState } from 'react'
import type { ReactElement } from 'react'
import { MAX_INSTRUCTIONS_CHARS, type LiveModelsResponse, type LiveSettings, type LiveStatus } from '../protocol.ts'
import type { LiveApi } from './api.ts'
import type { Translate } from './locales.ts'

export interface LiveSettingsPageProps {
  readonly t: Translate
  readonly api: LiveApi
}

/** Separator of provider and model in a task model option value. */
const MODEL_SEPARATOR = '\n'

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function LiveSettingsPage({ t, api }: LiveSettingsPageProps): ReactElement {
  const [status, setStatus] = useState<LiveStatus>()
  const [draft, setDraft] = useState<LiveSettings>()
  const [note, setNote] = useState<{ readonly text: string; readonly error: boolean }>()
  const [saving, setSaving] = useState(false)
  const [models, setModels] = useState<LiveModelsResponse>()
  const taskId = useId()
  const modelId = useId()
  const voiceId = useId()
  const instructionsId = useId()

  useEffect(() => {
    let active = true
    api.status().then((next) => {
      if (!active) return
      setStatus(next)
      setDraft(next.settings)
    }, (error: unknown) => { if (active) setNote({ text: t('settings.load.failed', { detail: message(error) }), error: true }) })
    api.models().then(
      (next) => { if (active) setModels(next) },
      (error: unknown) => { if (active) setNote({ text: t('settings.task.failed', { detail: message(error) }), error: true }) },
    )
    return () => { active = false }
  }, [api, t])

  if (draft === undefined || status === undefined) {
    return (
      <section className="dsh-livechat-settings">
        <h3>{t('settings.title')}</h3>
        <p className="dsh-livechat-settings-message" role="status" data-error={note?.error === true}>{note?.text ?? t('settings.loading')}</p>
      </section>
    )
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      setDraft(await api.saveSettings(draft))
      setNote({ text: t('settings.saved'), error: false })
    } catch (error) {
      setNote({ text: t('settings.save.failed', { detail: message(error) }), error: true })
    } finally {
      setSaving(false)
    }
  }
  const edit = (patch: Partial<LiveSettings>): void => {
    setDraft({ ...draft, ...patch })
    setNote(undefined)
  }

  const taskValue = draft.taskProvider === '' ? '' : `${draft.taskProvider}${MODEL_SEPARATOR}${draft.taskModel}`
  const listed = models?.groups.some(group => group.id === draft.taskProvider && group.models.some(model => model.id === draft.taskModel)) === true
  const selectTask = (value: string): void => {
    const [taskProvider = '', taskModel = ''] = value.split(MODEL_SEPARATOR)
    edit({ taskProvider, taskModel })
  }

  return (
    <section className="dsh-livechat-settings">
      <h3>{t('settings.title')}</h3>
      <p className="dsh-livechat-settings-intro">{t('settings.intro')}</p>
      <div className="dsh-livechat-settings-card">
        <div className="dsh-livechat-settings-row">
          <span>{t('settings.key')}</span>
          <span className="dsh-livechat-settings-state" role="status">
            <span className="dsh-livechat-settings-dot" data-ready={status.configured} />
            {status.configured ? t('settings.key.ready') : t('settings.key.missing', { credentials: status.credentials.join(' / ') })}
          </span>
        </div>
        <div className="dsh-livechat-settings-row">
          <label htmlFor={modelId}>{t('settings.model')}</label>
          <input id={modelId} value={draft.model} spellCheck={false} onChange={(event) => { edit({ model: event.target.value.trim() }) }} />
        </div>
        <div className="dsh-livechat-settings-row">
          <label htmlFor={voiceId}>{t('settings.voice')}</label>
          <input id={voiceId} value={draft.voice} spellCheck={false} onChange={(event) => { edit({ voice: event.target.value.trim() }) }} />
          <span className="dsh-livechat-settings-hint">{t('settings.voice.hint')}</span>
        </div>
        <div className="dsh-livechat-settings-row" data-top="true">
          <label htmlFor={instructionsId}>{t('settings.instructions')}</label>
          <textarea
            id={instructionsId}
            value={draft.instructions}
            maxLength={MAX_INSTRUCTIONS_CHARS}
            onChange={(event) => { edit({ instructions: event.target.value }) }}
          />
          <span className="dsh-livechat-settings-hint">{t('settings.instructions.hint')}</span>
        </div>
        <div className="dsh-livechat-settings-row">
          <label htmlFor={taskId}>{t('settings.task')}</label>
          <select id={taskId} value={taskValue} disabled={!status.tasks} onChange={(event) => { selectTask(event.target.value) }}>
            <option value="">
              {t('settings.task.default', { model: models === undefined ? '…' : `${models.default.provider} / ${models.default.model}` })}
            </option>
            {taskValue !== '' && !listed && <option value={taskValue}>{`${draft.taskProvider} / ${draft.taskModel}`}</option>}
            {models?.groups.map(group => (
              <optgroup key={group.id} label={group.name}>
                {group.models.map(model => (
                  <option key={model.id} value={`${group.id}${MODEL_SEPARATOR}${model.id}`}>{model.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <span className="dsh-livechat-settings-hint">{t(status.tasks ? 'settings.task.hint' : 'settings.task.off')}</span>
        </div>
        <div className="dsh-livechat-settings-actions">
          <button type="button" disabled={saving || draft.model === '' || draft.voice === ''} onClick={() => { void save() }}>{t('settings.save')}</button>
          <span className="dsh-livechat-settings-message" role="status" data-error={note?.error === true}>{note?.text ?? ''}</span>
        </div>
      </div>
    </section>
  )
}
