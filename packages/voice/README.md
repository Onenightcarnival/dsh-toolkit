# dsh-voice

**English** | [中文](README.zh.md)

Voice mode plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). Entry point: the voice button at the right of the conversation input; options are in Settings → Voice. While on, what you say becomes the next message of the session, the reply is spoken sentence by sentence, and speaking interrupts it.

## Features

| Action | Behavior |
|---|---|
| Start | Click the voice button. The browser asks for microphone permission; the current state shows beside the button |
| Speak | Recording starts when speech is detected and ends after a pause of the configured length (0.7 s by default); the recording goes to the speech service for transcription, and the transcript is sent to the current session as one user message |
| Read aloud | The body of the reply is synthesized by sentence and played in order. Code blocks, link addresses and Markdown markers are not spoken; reasoning and tool calls are not spoken |
| Interrupt | Speaking while the reply plays or generates stops playback at once; once the transcript arrives, the running turn is cancelled and the transcript is sent as the next message |
| Stop | Click the button again, or switch to another session. The microphone and the speaker are released at once |

Voice mode is bound to one session at a time. The model that answers and calls tools is the one the session currently uses.

## States

| State | Meaning |
|---|---|
| Speak now | Waiting for speech |
| Listening… | Recording |
| Recognizing… | The recording is being transcribed |
| Thinking… | The turn is running and nothing is being spoken yet |
| Answering · speak to interrupt | The reply is playing |

When transcription, speech or sending fails, the reason shows beside the button and voice mode stays on. When the speech service key is not configured or the microphone is unavailable, voice mode turns off and shows the reason.

## Data flow

| Data | Destination |
|---|---|
| Microphone recording | Only segments with detected speech are sent: browser → local `dsh` server → the speech service's transcription endpoint |
| Reply body | Sent sentence by sentence to the speech service's synthesis endpoint |
| Key | Resolved by the `dsh` credential service and used only inside the local server process; never sent to the browser |

Recordings and synthesized audio are not written to disk.

## Settings

Settings → Voice. A change is saved at once and applies to the next recognition and synthesis without a restart.

| Item | Content |
|---|---|
| Service key | Read-only: whether the credential reference is configured. The key is entered on the OpenRouter provider of `dsh` |
| Recognition model | Transcription models the speech service offers |
| Speech model | Speech models the speech service offers; when the chosen model lacks the current voice, the voice becomes that model's first one |
| Voice | Voices of the chosen speech model; Preview speaks one sample sentence with the current model and voice |
| Recognition language | Detect automatically, Chinese, English |
| End of speech | 0.5 / 0.7 / 1 / 1.5 s: a pause of this length ends what you are saying; applies the next time voice mode starts |

Settings are stored in `$DSH_HOME/voice/settings.json`. Model and voice lists come from the speech service and are cached for ten minutes; while the lists are unavailable the current values are kept.

## Configuration

The `config` field of the plugin entry. Fields marked initial apply while the settings file lacks the item; afterwards the settings page decides.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `apiKeyEnv` | `OPENROUTER_API_KEY` | Credential reference of the speech service key; shared with the OpenRouter provider of `dsh` |
| `baseURL` | `https://openrouter.ai/api/v1` | Speech service API root |
| `dataDir` | `$DSH_HOME/voice` | Directory of `settings.json` |
| `transcriptionModel` | `qwen/qwen3-asr-1.7b` | Initial transcription model |
| `speechModel` | `bytedance-seed/seed-tts-3-0` | Initial speech model |
| `voice` | `multi_female_wenrouzhishijieshuonv_v3_uranus_bigtts` | Initial voice |
| `language` | empty | Initial transcription language hint (ISO 639-1); empty lets the model detect it |
| `endSilenceMs` | `700` | Initial end-of-speech pause in milliseconds, 300 – 2000 |

```yaml
- id: voice
  config:
    apiKeyEnv: OPENROUTER_API_KEY
    language: zh
```

## Routes

Local routes; they accept only same-origin requests with a browser session on a loopback address.

| Route | Request | Response |
|---|---|---|
| `GET /api/dsh-voice/status` | — | `{ ok, configured, credential, settings }` |
| `GET /api/dsh-voice/settings` | — | `{ ok, settings }` |
| `PUT /api/dsh-voice/settings` | A subset of the settings fields | `{ ok, settings }`; omitted fields keep their value |
| `GET /api/dsh-voice/models` | — | `{ ok, transcription: [{ id, name }], speech: [{ id, name, voices }] }` |
| `POST /api/dsh-voice/transcribe` | WAV file bytes, at most 4 MiB | `{ ok, text }` |
| `POST /api/dsh-voice/speak` | `{ text, speechModel?, voice? }`, `text` of 1 – 2000 characters; the last two override this request only | 16-bit mono PCM stream; the sample rate is in the `x-dsh-voice-sample-rate` response header |

`settings` is `{ transcriptionModel, speechModel, voice, language, endSilenceMs }`.

A failure responds with `{ ok: false, code, error }`: `unconfigured` (key not configured, 503), `invalid` (malformed request or settings field, 4xx), `upstream` (the speech service refused or failed, 502), `unreachable` (the speech service could not be reached, 502).

## Limits

- The speech service must offer OpenRouter-shaped `/audio/transcriptions` (JSON with base64 audio) and `/audio/speech` (PCM byte stream).
- Transcription takes a whole recording; there are no streaming captions. One recording is at most 60 seconds.
- Speech detection uses level and pause length: the first 0.3 s after start estimate the ambient noise; the trigger threshold is raised while the reply plays, and echo cancellation is the browser's.
- The unspoken part of an interrupted reply is not spoken later; its text stays in the conversation.
- In the desktop app, macOS asks to grant the app microphone access on first start.

## Development

```sh
pnpm --filter @onenightcarnival/dsh-voice run build
pnpm --filter @onenightcarnival/dsh-voice run typecheck
pnpm --filter @onenightcarnival/dsh-voice run test
```

Requires Node.js 24.22.3 or newer and pnpm 11.
