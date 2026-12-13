/** Settings section of voice mode: key state, models, voice with preview, language and end-of-speech pause. */
import { useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { SAMPLE_RATE_HEADER, type VoiceModels, type VoiceSettings, type VoiceStatus } from '../protocol.ts'
import type { VoiceApi } from './api.ts'
import type { Translate } from './locales.ts'
import { PcmPlayer } from './player.ts'

export interface VoiceSettingsPageProps {
  readonly t: Translate
  readonly api: VoiceApi
}

interface Option {
  readonly value: string
  readonly label: string
}

const LANGUAGES = ['zh', 'en'] as const
const SILENCE_PRESETS = [500, 700, 1000, 1500]
const FALLBACK_SAMPLE_RATE = 24000

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Options with the current value first-class: a value the list lacks is appended. */
function withCurrent(options: readonly Option[], current: string): Option[] {
  return options.some(option => option.value === current) ? [...options] : [...options, { value: current, label: current }]
}

function Field({ label, options, value, disabled, onChange, children }: {
  readonly label: string
  readonly options: readonly Option[]
  readonly value: string
  readonly disabled: boolean
  readonly onChange: (value: string) => void
  readonly children?: ReactElement | false
}): ReactElement {
  const id = useId()
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div className="dsh-voice-settings-control">
        <select id={id} value={value} disabled={disabled} onChange={(event) => { onChange(event.target.value) }}>
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {children}
      </div>
    </>
  )
}

export function VoiceSettingsPage({ t, api }: VoiceSettingsPageProps): ReactElement {
  const [status, setStatus] = useState<VoiceStatus>()
  const [settings, setSettings] = useState<VoiceSettings>()
  const [models, setModels] = useState<VoiceModels>()
  const [note, setNote] = useState<{ readonly text: string; readonly error: boolean }>()
  const [saving, setSaving] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const preview = useRef<{ readonly controller: AbortController; readonly player: PcmPlayer }>(undefined)

  const stopPreview = (): void => {
    preview.current?.controller.abort()
    preview.current?.player.dispose()
    preview.current = undefined
    setPreviewing(false)
  }

  useEffect(() => {
    let active = true
    api.status().then((next) => {
      if (!active) return
      if (!next.ok) {
        setNote({ text: t('settings.load.failed', { detail: next.error }), error: true })
        return
      }
      setStatus(next)
      setSettings(next.settings)
    }, (error: unknown) => { if (active) setNote({ text: t('settings.load.failed', { detail: message(error) }), error: true }) })
    api.models().then(
      (next) => { if (active) setModels(next) },
      (error: unknown) => { if (active) setNote({ text: t('settings.models.failed', { detail: message(error) }), error: true }) },
    )
    return () => {
      active = false
      preview.current?.controller.abort()
      preview.current?.player.dispose()
    }
  }, [api, t])

  if (settings === undefined) {
    return (
      <section className="dsh-voice-settings">
        <h3>{t('settings.title')}</h3>
        <p className="dsh-voice-settings-message" role="status" data-error={note?.error === true}>{note?.text ?? t('settings.loading')}</p>
      </section>
    )
  }

  const save = async (patch: Partial<VoiceSettings>): Promise<void> => {
    stopPreview()
    setSaving(true)
    try {
      setSettings(await api.saveSettings(patch))
      setNote({ text: t('settings.saved'), error: false })
    } catch (error) {
      setNote({ text: t('settings.save.failed', { detail: message(error) }), error: true })
    } finally {
      setSaving(false)
    }
  }

  const voicesOf = (speechModel: string): readonly string[] => models?.speech.find(model => model.id === speechModel)?.voices ?? []
  const voices = voicesOf(settings.speechModel)

  const selectSpeechModel = (speechModel: string): void => {
    const next = voicesOf(speechModel)
    const voice = next.length === 0 || next.includes(settings.voice) ? settings.voice : next[0] ?? settings.voice
    void save({ speechModel, voice })
  }

  const startPreview = async (): Promise<void> => {
    stopPreview()
    const current = { controller: new AbortController(), player: new PcmPlayer(() => { if (preview.current === current) stopPreview() }) }
    preview.current = current
    setPreviewing(true)
    try {
      const response = await api.preview(t('settings.preview.sample'), settings.speechModel, settings.voice, current.controller.signal)
      if (!response.ok || response.body === null) {
        const body = await response.json().catch(() => null) as { error?: unknown } | null
        throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${String(response.status)}`)
      }
      const declared = Number(response.headers.get(SAMPLE_RATE_HEADER))
      const sampleRate = Number.isInteger(declared) && declared > 0 ? declared : FALLBACK_SAMPLE_RATE
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done || preview.current !== current) break
        current.player.enqueue(value, sampleRate)
      }
      if (preview.current === current && !current.player.playing) stopPreview()
    } catch (error) {
      if (preview.current !== current) return
      stopPreview()
      setNote({ text: t('settings.preview.failed', { detail: message(error) }), error: true })
    }
  }

  const modelOptions = (list: ReadonlyArray<{ readonly id: string; readonly name: string }> | undefined): Option[] =>
    (list ?? []).map(model => ({ value: model.id, label: model.name === model.id ? model.id : `${model.name} — ${model.id}` }))
  const languageOptions = [
    { value: '', label: t('settings.language.auto') },
    ...LANGUAGES.map(code => ({ value: code, label: t(`settings.language.${code}`) })),
  ]
  const silenceOptions = SILENCE_PRESETS.map(ms => ({ value: String(ms), label: t('settings.silence.option', { seconds: ms / 1000 }) }))
  const silence = String(settings.endSilenceMs)
  const configured = status?.configured === true
  const credential = status?.credential ?? ''

  return (
    <section className="dsh-voice-settings">
      <h3>{t('settings.title')}</h3>
      <p className="dsh-voice-settings-intro">{t('settings.intro')}</p>
      <div className="dsh-voice-settings-card">
        <div className="dsh-voice-settings-row">
          <span className="dsh-voice-settings-label">{t('settings.key')}</span>
          <span className="dsh-voice-settings-state" role="status">
            <span className="dsh-voice-settings-dot" data-ready={configured} />
            {t(configured ? 'settings.key.ready' : 'settings.key.missing', { credential })}
          </span>
        </div>
        <div className="dsh-voice-settings-row">
          <Field
            label={t('settings.transcription')}
            options={withCurrent(modelOptions(models?.transcription), settings.transcriptionModel)}
            value={settings.transcriptionModel}
            disabled={saving}
            onChange={(transcriptionModel) => { void save({ transcriptionModel }) }}
          />
        </div>
        <div className="dsh-voice-settings-row">
          <Field
            label={t('settings.speech')}
            options={withCurrent(modelOptions(models?.speech), settings.speechModel)}
            value={settings.speechModel}
            disabled={saving}
            onChange={selectSpeechModel}
          />
        </div>
        <div className="dsh-voice-settings-row">
          <Field
            label={t('settings.voice')}
            options={withCurrent(voices.map(voice => ({ value: voice, label: voice })), settings.voice)}
            value={settings.voice}
            disabled={saving}
            onChange={(voice) => { void save({ voice }) }}
          >
            <button type="button" disabled={!configured} onClick={() => { if (previewing) stopPreview(); else void startPreview() }}>
              {t(previewing ? 'settings.preview.stop' : 'settings.preview')}
            </button>
          </Field>
          {models !== undefined && voices.length === 0 && <span className="dsh-voice-settings-hint">{t('settings.voice.none')}</span>}
        </div>
        <div className="dsh-voice-settings-row">
          <Field
            label={t('settings.language')}
            options={withCurrent(languageOptions, settings.language)}
            value={settings.language}
            disabled={saving}
            onChange={(language) => { void save({ language }) }}
          />
        </div>
        <div className="dsh-voice-settings-row">
          <Field
            label={t('settings.silence')}
            options={withCurrent(silenceOptions, silence).map(option => (
              option.label === option.value ? { value: option.value, label: t('settings.silence.option', { seconds: Number(option.value) / 1000 }) } : option
            ))}
            value={silence}
            disabled={saving}
            onChange={(value) => { void save({ endSilenceMs: Number(value) }) }}
          />
          <span className="dsh-voice-settings-hint">{t('settings.silence.hint')}</span>
        </div>
      </div>
      <p className="dsh-voice-settings-message" role="status" data-error={note?.error === true}>{note?.text ?? ''}</p>
    </section>
  )
}
