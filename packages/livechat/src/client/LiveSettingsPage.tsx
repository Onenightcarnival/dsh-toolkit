/** Settings section of the voice assistant: key state, model, voice, extra instructions and memory. */
import { useEffect, useId, useState } from 'react'
import type { ReactElement } from 'react'
import { COMPUTER_MODEL, DEFAULT_SETTINGS, DOUBAO_MODEL, GEMINI_DUPLEX_MODEL, GPT_LIVE_BACKENDS, GPT_LIVE_MODEL, QWEN_LIVE_BACKENDS, QWEN_LIVE_MODEL, QWEN_MODEL, FRAME_RATES, MAX_INSTRUCTIONS_CHARS, interactionMode, prescribesFrameRate, screenFrameRate, takesScreen, type LiveSettings, type LiveStatus, type VoiceProvider } from '../protocol.ts'
import type { LiveApi } from './api.ts'
import type { Translate } from './locales.ts'

export interface LiveSettingsPageProps {
  readonly t: Translate
  readonly api: LiveApi
}

const VOICE_FIELDS = {
  gemini: 'voice', geminiduplex: 'geminiDuplexVoice', qwen: 'qwenVoice', qwenlive: 'qwenLiveVoice', gpt: 'gptVoice', gptlive: 'gptLiveVoice', doubao: 'doubaoVoice',
} as const satisfies Record<VoiceProvider, keyof LiveSettings>

/** Backend model of the services that delegate in the cloud. */
const BACKENDS = {
  gptlive: { field: 'gptLiveBackend', models: GPT_LIVE_BACKENDS },
  qwenlive: { field: 'qwenLiveBackend', models: QWEN_LIVE_BACKENDS },
} as const

/** Services whose interaction mode has a hint of its own. */
const OWN_MODE_HINT = ['gptlive', 'geminiduplex', 'qwenlive'] as const

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function LiveSettingsPage({ t, api }: LiveSettingsPageProps): ReactElement {
  const [status, setStatus] = useState<LiveStatus>()
  const [draft, setDraft] = useState<LiveSettings>()
  const [note, setNote] = useState<{ readonly text: string; readonly error: boolean }>()
  const [newKey, setNewKey] = useState('')
  const [saving, setSaving] = useState(false)
  const providerId = useId()
  const modeId = useId()
  const regionId = useId()
  const workspaceId = useId()
  const keyId = useId()
  const modelId = useId()
  const backendId = useId()
  const voiceId = useId()
  const frameRateId = useId()
  const computerId = useId()
  const instructionsId = useId()
  const memoryId = useId()

  useEffect(() => {
    let active = true
    api.status().then((next) => {
      if (!active) return
      setStatus(next)
      setDraft(next.settings)
    }, (error: unknown) => { if (active) setNote({ text: t('settings.load.failed', { detail: message(error) }), error: true }) })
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
      if (newKey.trim()) {
        await api.saveKey(provider, newKey.trim())
        keySaved = true
        setNewKey('')
        // Providers that read the same credential share the key.
        const reference = status.providers[provider].credentials.join()
        const providers = Object.fromEntries(Object.entries(status.providers)
          .map(([name, entry]) => [name, entry.credentials.join() === reference ? { ...entry, configured: true } : entry])) as LiveStatus['providers']
        setStatus({ ...status, configured: providers[status.settings.provider].configured, providers })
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

  const qwen = draft.provider === 'qwen' || draft.provider === 'qwenlive'
  const mode = interactionMode(draft)
  const { provider } = draft
  const key = status.providers[provider]
  const modelField = provider === 'gpt' ? 'gptModel' : 'model'
  const fixedModel = { gemini: undefined, geminiduplex: GEMINI_DUPLEX_MODEL, gpt: undefined, gptlive: GPT_LIVE_MODEL, qwen: QWEN_MODEL, qwenlive: QWEN_LIVE_MODEL, doubao: DOUBAO_MODEL }[provider]
  const model = fixedModel ?? draft[modelField]
  const cloud = provider === 'gptlive' || provider === 'qwenlive' ? { provider, ...BACKENDS[provider] } : undefined
  const ownHint = OWN_MODE_HINT.find(name => name === provider)
  const voiceField = VOICE_FIELDS[provider]
  const voice = draft[voiceField]
  const fixedRate = prescribesFrameRate(provider)
  const frameRate = screenFrameRate(draft)

  return (
    <section className="dsh-livechat-settings">
      <h3>{t('settings.title')}</h3>
      <p className="dsh-livechat-settings-intro">{t('settings.intro')}</p>
      <fieldset disabled={saving} className="dsh-livechat-settings-card">
        <div className="dsh-livechat-settings-row">
          <label htmlFor={providerId}>{t('settings.provider')}</label>
          <select id={providerId} value={draft.provider} onChange={(event) => { setNewKey(''); edit({ provider: event.target.value as VoiceProvider }) }}>
            <option value="gemini">Google Gemini Live</option>
            <option value="geminiduplex">Google Gemini Live Duplex</option>
            <option value="doubao">{t('settings.doubao')}</option>
            <option value="qwen">{t('settings.qwen')}</option>
            <option value="qwenlive">{t('settings.qwenlive')}</option>
            <option value="gpt">OpenAI GPT Realtime</option>
            <option value="gptlive">OpenAI GPT-Live</option>
          </select>
        </div>
        <div className="dsh-livechat-settings-row">
          <label htmlFor={modeId}>{t('settings.mode')}</label>
          <select id={modeId} value={mode} disabled={provider !== 'doubao'} aria-describedby={`${modeId}-hint`}
            onChange={(event) => { edit({ doubaoMode: event.target.value === 'duplex' ? 'duplex' : 'turn' }) }}>
            {(provider === 'doubao' || mode === 'duplex') && <option value="duplex">{t('settings.mode.duplex')}</option>}
            {(provider === 'doubao' || mode === 'turn') && <option value="turn">{t('settings.mode.turn')}</option>}
          </select>
          <span id={`${modeId}-hint`} className="dsh-livechat-settings-hint">{t(ownHint === undefined ? `settings.mode.${mode}.hint` : `settings.${ownHint}.mode.hint`)}</span>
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
          <label htmlFor={keyId}>{t(`settings.${provider}.key`)}</label>
          <input id={keyId} type="password" autoComplete="new-password" spellCheck={false} maxLength={4096}
            value={newKey} aria-describedby={`${keyId}-hint`}
            onChange={(event) => { setNewKey(event.target.value); setNote(undefined) }} />
          <span id={`${keyId}-hint`} className="dsh-livechat-settings-hint">{t('settings.key.hint', { ref: key.credentials[0] ?? '' })}</span>
          {provider === 'doubao' && <span className="dsh-livechat-settings-hint">
            <a href="https://console.volcengine.com/speech/new/setting/activate" target="_blank" rel="noreferrer">{t('settings.doubao.activation')}</a>
            {' · '}
            <a href="https://console.volcengine.com/speech/new/setting/apikeys" target="_blank" rel="noreferrer">{t('settings.doubao.console')}</a>
            {' '}{t('settings.doubao.hint')}
          </span>}
          <span className="dsh-livechat-settings-state" role="status">
            <span className="dsh-livechat-settings-dot" data-ready={key.configured} />
            {key.configured ? t('settings.key.ready') : t('settings.key.missing', { credentials: key.credentials.join(' / ') })}
          </span>
        </div>
        <div className="dsh-livechat-settings-row">
          <label htmlFor={modelId}>{t('settings.model')}</label>
          <input id={modelId} value={model} readOnly={fixedModel !== undefined} spellCheck={false} onChange={(event) => { edit({ [modelField]: event.target.value.trim() }) }} />
        </div>
        {cloud !== undefined && <div className="dsh-livechat-settings-row">
          <label htmlFor={backendId}>{t('settings.backend')}</label>
          <select id={backendId} value={draft[cloud.field]} aria-describedby={`${backendId}-hint`}
            onChange={(event) => { edit({ [cloud.field]: event.target.value }) }}>
            {[...new Set<string>([...cloud.models, status.settings[cloud.field]])].map(name => <option key={name} value={name}>{name}</option>)}
          </select>
          <span id={`${backendId}-hint`} className="dsh-livechat-settings-hint">{t(`settings.${cloud.provider}.backend.hint`)}</span>
        </div>}
        <div className="dsh-livechat-settings-row">
          <label htmlFor={voiceId}>{t('settings.voice')}</label>
          <input id={voiceId} value={voice} spellCheck={false} onChange={(event) => { edit({ [voiceField]: event.target.value.trim() }) }} />
          <span className="dsh-livechat-settings-hint">
            {t(`settings.${provider}.voice.hint`, { voice: DEFAULT_SETTINGS[voiceField] })}
          </span>
        </div>
        {takesScreen(provider) && <div className="dsh-livechat-settings-row">
          <label htmlFor={frameRateId}>{t('settings.frameRate')}</label>
          <select id={frameRateId} value={frameRate} disabled={fixedRate} aria-describedby={`${frameRateId}-hint`}
            onChange={(event) => { edit({ gptLiveFrameRate: Number(event.target.value) }) }}>
            {(fixedRate ? [frameRate] : [...new Set<number>([...FRAME_RATES, status.settings.gptLiveFrameRate])].sort((a, b) => a - b))
              .map(rate => <option key={rate} value={rate}>{t('settings.frameRate.value', { rate })}</option>)}
          </select>
          <span id={`${frameRateId}-hint`} className="dsh-livechat-settings-hint">
            {fixedRate ? t('settings.frameRate.fixed') : t('settings.frameRate.hint', { rate: DEFAULT_SETTINGS.gptLiveFrameRate })}
          </span>
        </div>}
        {provider === 'gptlive' && status.computer && <div className="dsh-livechat-settings-row">
          <label htmlFor={computerId}>{t('settings.computer')}</label>
          <span className="dsh-livechat-settings-check">
            <input id={computerId} type="checkbox" checked={draft.gptLiveComputer} aria-describedby={`${computerId}-hint`}
              onChange={(event) => { edit({ gptLiveComputer: event.target.checked }) }} />
            {t('settings.computer.label')}
          </span>
          <span id={`${computerId}-hint`} className="dsh-livechat-settings-hint">{t('settings.computer.hint', { model: COMPUTER_MODEL })}</span>
        </div>}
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
          <label htmlFor={memoryId}>{t('settings.memory')}</label>
          <span className="dsh-livechat-settings-check">
            <input id={memoryId} type="checkbox" checked={draft.restoreMemory} onChange={(event) => { edit({ restoreMemory: event.target.checked }) }} />
            {t('settings.memory.label')}
          </span>
          <span className="dsh-livechat-settings-hint">{t('settings.memory.hint')}</span>
        </div>
        <div className="dsh-livechat-settings-actions">
          <button type="button" disabled={saving || model === '' || voice === '' || (qwen && !draft.qwenWorkspace)} onClick={() => { void save() }}>{t('settings.save')}</button>
          <span className="dsh-livechat-settings-message" role="status" data-error={note?.error === true}>{note?.text ?? ''}</span>
        </div>
      </fieldset>
    </section>
  )
}
