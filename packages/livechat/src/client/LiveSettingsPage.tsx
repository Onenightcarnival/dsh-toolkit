/** Settings section of live chat: key state, model, voice, extra instructions and the task model. */
import { useEffect, useId, useState } from 'react'
import type { ReactElement } from 'react'
import { DEFAULT_SETTINGS, QWEN_MODEL, MAX_INSTRUCTIONS_CHARS, type LiveModelGroup, type LiveSettings, type LiveStatus } from '../protocol.ts'
import type { LiveApi } from './api.ts'
import type { Translate } from './locales.ts'

export interface LiveSettingsPageProps {
  readonly t: Translate
  readonly api: LiveApi
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Select value of a task model: provider and model on two lines, or empty for the session's own model. */
function taskValue(provider: string, model: string): string {
  return provider === '' ? '' : `${provider}\n${model}`
}

export function LiveSettingsPage({ t, api }: LiveSettingsPageProps): ReactElement {
  const [status, setStatus] = useState<LiveStatus>()
  const [groups, setGroups] = useState<readonly LiveModelGroup[]>([])
  const [draft, setDraft] = useState<LiveSettings>()
  const [note, setNote] = useState<{ readonly text: string; readonly error: boolean }>()
  const [qwenKey, setQwenKey] = useState('')
  const [saving, setSaving] = useState(false)
  const providerId = useId()
  const regionId = useId()
  const workspaceId = useId()
  const qwenKeyId = useId()
  const modelId = useId()
  const voiceId = useId()
  const instructionsId = useId()
  const taskModelId = useId()

  useEffect(() => {
    let active = true
    api.status().then((next) => {
      if (!active) return
      setStatus(next)
      setDraft(next.settings)
    }, (error: unknown) => { if (active) setNote({ text: t('settings.load.failed', { detail: message(error) }), error: true }) })
    // Without a model list the selector offers the session's model and the stored choice.
    api.models().then((next) => { if (active) setGroups(next.groups) }, () => undefined)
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
    let keySaved = false
    try {
      if (draft.provider === 'qwen' && qwenKey.trim()) {
        await api.saveQwenKey(qwenKey.trim())
        keySaved = true
        setQwenKey('')
        setStatus({ ...status, configured: status.settings.provider === 'qwen' || status.configured,
          providers: { ...status.providers, qwen: { ...status.providers.qwen, configured: true } } })
      }
      setDraft(await api.saveSettings(draft))
      setNote({ text: t('settings.saved'), error: false })
    } catch (error) {
      setNote({ text: t(keySaved ? 'settings.key.saved.settings.failed' : 'settings.save.failed', { detail: message(error) }), error: true })
    } finally {
      setSaving(false)
    }
  }
  const edit = (patch: Partial<LiveSettings>): void => {
    setDraft({ ...draft, ...patch })
    setNote(undefined)
  }

  const qwen = draft.provider === 'qwen'
  const key = status.providers[draft.provider]
  const voice = qwen ? draft.qwenVoice : draft.voice
  const task = taskValue(draft.taskProvider, draft.taskModel)
  const taskListed = task === '' || groups.some(group => group.id === draft.taskProvider && group.models.some(model => model.id === draft.taskModel))

  return (
    <section className="dsh-livechat-settings">
      <h3>{t('settings.title')}</h3>
      <p className="dsh-livechat-settings-intro">{t('settings.intro')}</p>
      <fieldset disabled={saving} className="dsh-livechat-settings-card">
        <div className="dsh-livechat-settings-row">
          <label htmlFor={providerId}>{t('settings.provider')}</label>
          <select id={providerId} value={draft.provider} onChange={(event) => { setQwenKey(''); edit({ provider: event.target.value === 'qwen' ? 'qwen' : 'gemini' }) }}>
            <option value="gemini">Google Gemini Live</option>
            <option value="qwen">{t('settings.qwen')}</option>
          </select>
        </div>
        {qwen && <>
          <div className="dsh-livechat-settings-row">
            <label htmlFor={regionId}>{t('settings.region')}</label>
            <select id={regionId} value={draft.qwenRegion} onChange={(event) => { edit({ qwenRegion: event.target.value === 'cn-beijing' ? 'cn-beijing' : 'ap-southeast-1' }) }}>
              <option value="cn-beijing">{t('settings.beijing')}</option>
              <option value="ap-southeast-1">{t('settings.singapore')}</option>
            </select>
          </div>
          <div className="dsh-livechat-settings-row">
            <label htmlFor={workspaceId}>{t('settings.workspace')}</label>
            <input id={workspaceId} value={draft.qwenWorkspace} spellCheck={false} onChange={(event) => { edit({ qwenWorkspace: event.target.value.trim() }) }} />
          </div>
        </>}
        <div className="dsh-livechat-settings-row">
          {qwen ? <label htmlFor={qwenKeyId}>{t('settings.qwen.key')}</label> : <span>{t('settings.key')}</span>}
          {qwen && <input id={qwenKeyId} type="password" autoComplete="new-password" spellCheck={false} maxLength={4096}
            value={qwenKey} aria-describedby={`${qwenKeyId}-hint`}
            onChange={(event) => { setQwenKey(event.target.value); setNote(undefined) }} />}
          {qwen && <span id={`${qwenKeyId}-hint`} className="dsh-livechat-settings-hint">{t('settings.qwen.key.hint', { ref: key.credentials.join(' / ') })}</span>}
          <span className="dsh-livechat-settings-state" role="status">
            <span className="dsh-livechat-settings-dot" data-ready={key.configured} />
            {key.configured ? t('settings.key.ready') : t('settings.key.missing', { credentials: key.credentials.join(' / ') })}
          </span>
        </div>
        <div className="dsh-livechat-settings-row">
          <label htmlFor={modelId}>{t('settings.model')}</label>
          <input id={modelId} value={qwen ? QWEN_MODEL : draft.model} readOnly={qwen} spellCheck={false} onChange={(event) => { edit({ model: event.target.value.trim() }) }} />
        </div>
        <div className="dsh-livechat-settings-row">
          <label htmlFor={voiceId}>{t('settings.voice')}</label>
          <input id={voiceId} value={voice} spellCheck={false} onChange={(event) => { edit({ [qwen ? 'qwenVoice' : 'voice']: event.target.value.trim() }) }} />
          <span className="dsh-livechat-settings-hint">{qwen ? t('settings.qwen.voice.hint', { voice: DEFAULT_SETTINGS.qwenVoice }) : t('settings.voice.hint')}</span>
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
          <label htmlFor={taskModelId}>{t('settings.task.model')}</label>
          <select
            id={taskModelId}
            value={task}
            disabled={!status.tasks}
            onChange={(event) => {
              const [taskProvider = '', taskModel = ''] = event.target.value.split('\n')
              edit({ taskProvider, taskModel })
            }}
          >
            <option value="">{t('settings.task.model.session')}</option>
            {!taskListed && <option value={task}>{t('settings.task.model.unlisted', { model: draft.taskModel })}</option>}
            {groups.map(group => (
              <optgroup key={group.id} label={group.name}>
                {group.models.map(model => <option key={model.id} value={taskValue(group.id, model.id)}>{model.name}</option>)}
              </optgroup>
            ))}
          </select>
          <span className="dsh-livechat-settings-hint">{t(status.tasks ? 'settings.task.model.hint' : 'settings.task.unavailable')}</span>
        </div>
        <div className="dsh-livechat-settings-actions">
          <button type="button" disabled={saving || draft.model === '' || voice === '' || (qwen && !draft.qwenWorkspace)} onClick={() => { void save() }}>{t('settings.save')}</button>
          <span className="dsh-livechat-settings-message" role="status" data-error={note?.error === true}>{note?.text ?? ''}</span>
        </div>
      </fieldset>
    </section>
  )
}
