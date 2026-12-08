# dsh-livechat

**English** | [中文](README.zh.md)

Live chat plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`): a session mode that holds a full-duplex voice call with Gemini Live or Qwen-Omni-Realtime. Entry point: "Live chat" in the mode selector of a new session; options are in Settings → Live chat.

## Features

| Action | Behavior |
|---|---|
| Enter | Choose "Live chat" in the mode selector of a new session. The session's input area becomes call controls |
| Start call | The browser asks for microphone permission and connects to the selected voice provider. Microphone audio streams continuously; the model's spoken reply plays as it arrives |
| Interrupt | Speaking during a call stops the model's reply at once; the cut-off reply is marked "Interrupted" in the record |
| Mute | Stops sending microphone audio; the call stays up |
| Hang up | Ends the call and releases the microphone and the speaker. Switching to another session ends the call as well |
| Call record | Transcripts of both sides show above the controls per session and are stored; "Clear record" removes the session's record |
| Leave | Starting a new session leaves live chat |

Turn detection, interruption and replies are done by the model on the server. One call runs at a time.

## States

| State | Meaning |
|---|---|
| Not in a call | No call is running |
| Connecting… | The connection is being opened |
| In a call · speak to interrupt | The connection is ready and listening |
| Answering · speak to interrupt | The model's speech is playing |
| In a call · muted | The microphone is not sent |
| Reconnecting… | The connection dropped or expired and the same call is being restored |

When the connection fails, the key is not configured or the microphone is unavailable, the controls show the reason.

## Data flow

| Data | Destination |
|---|---|
| Microphone audio | Sent by the browser directly to the selected provider during a call |
| Model speech and transcripts | Returned by the selected provider directly to the browser |
| Key | Resolved by the `dsh` credential service and used only inside the local server process; Gemini uses a short-lived browser token. For Qwen the local server authenticates the WebRTC SDP exchange |
| Call record | Transcript text is stored locally in `$DSH_HOME/livechat/transcripts/`; audio is not written to disk |

## Settings

Settings → Live chat. A saved change applies to the next call.

| Item | Content |
|---|---|
| Voice provider | Google Gemini Live (default) or Alibaba Cloud Model Studio |
| Service key | Credential availability for the selected provider. Enter the Qwen API key here and select Save to write it to the host credential store. Leave the field blank to keep the current key. Set the Gemini key on the Google provider in `dsh` |
| Model Studio workspace and region | For Qwen, enter the workspace ID and select its region (Beijing or Singapore). Use an API key for that workspace. The host also reads the configured credential reference from the environment |
| Model | Gemini model code (default `gemini-4-live`) or the fixed Qwen model `qwen3.8-omni-flash-realtime` |
| Voice | Voice name saved per provider. Defaults are `Kore` for Gemini and `longanlingxin` for Qwen |
| Extra instructions | Text appended to the built-in system instruction |

Qwen uses a bidirectional WebRTC audio track and server-side voice activity detection. [Model Studio WebRTC guide](https://help.aliyun.com/en/model-studio/omni-realtime-webrtc-access)

Settings are stored in `$DSH_HOME/livechat/settings.json`.

## Configuration

The `config` field of the plugin entry. Fields marked initial apply while the settings file lacks the item; afterwards the settings page decides.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `provider` | `gemini` | Initial voice provider, `gemini` or `qwen` |
| `qwenApiKeyEnv` | `DASHSCOPE_API_KEY` | Qwen credential reference |
| `qwenWorkspace` | empty | Initial Bailian workspace ID, required for Qwen |
| `qwenRegion` | `cn-beijing` | Initial Bailian region, `cn-beijing` or `ap-southeast-1` |
| `qwenVoice` | `longanlingxin` | Initial Qwen voice |
| `apiKeyEnv` | `GOOGLE_API_KEY`, then `GEMINI_API_KEY` | Gemini credential reference |
| `baseURL` | `https://generativelanguage.googleapis.com` | Gemini API root |
| `dataDir` | `$DSH_HOME/livechat` | Directory of the settings, the mode name and the call records |
| `model` | `gemini-4-live` | Initial Gemini model |
| `voice` | `Kore` | Initial Gemini voice |
| `instructions` | empty | Initial extra instructions |
| `presetName` | follows the interface language | Fixed name in the mode selector |
| `presetOrder` | `5` | Position in the mode selector |

```yaml
- id: livechat
  config:
    voice: Puck
```

## Routes

Local routes; they accept only same-origin requests with a browser session on a loopback address.

| Route | Request | Response |
|---|---|---|
| `GET /api/dsh-livechat/status` | — | `{ ok, configured, credentials, providers, settings }` |
| `GET` / `PUT /api/dsh-livechat/settings` | `PUT`: a subset of the settings fields | `{ ok, settings }` |
| `PUT /api/dsh-livechat/qwen/key` | `{ key }` | `{ ok }` after storing the key under `qwenApiKeyEnv` |
| `POST /api/dsh-livechat/qwen/sdp` | `{ sdp }` (offer) | `{ ok, sdp, setup }` (answer and Qwen session configuration) |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`: the WebSocket URL carrying a short-lived token and the first message |
| `PUT /api/dsh-livechat/preset` | `{ name, description }` | `{ ok }`: the mode's name and description in the selector |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`, at most 200 entries | `{ ok, entries: [] }` |

`settings` is `{ provider, model, voice, qwenWorkspace, qwenRegion, qwenVoice, instructions }`; a record entry is `{ role, text, time, interrupted? }`. A failure responds with `{ ok: false, code, error }`: `unconfigured` (503), `invalid` (4xx), `upstream` (502), `unreachable` (502).

## Limits

- Calls exchange microphone audio and spoken replies. The call record holds the transcript separately from the session history.
- Starting a new session can reuse an empty session and switch it to the default mode. Selecting "Live chat" again shows the transcript for that session.
- The mode name is registered in the interface language; after a language switch the name updates the next time the mode selector reads the roster.
- Gemini’s short-lived token is valid for 30 minutes; when a connection expires or drops, the same call is restored with its resumption handle, with at most 3 retries. A disconnected Qwen call ends. Start another call to open a new model session.
- Echo cancellation is the browser's; on loudspeakers the model may take its own voice for an interruption.
- In the desktop app, macOS asks to grant the app microphone access on the first call.

## Development

```sh
pnpm --filter @onenightcarnival/dsh-livechat run build
pnpm --filter @onenightcarnival/dsh-livechat run typecheck
pnpm --filter @onenightcarnival/dsh-livechat run test
```

Microphone capture and PCM playback come from the source of [`dsh-voice`](../voice/README.md) and are compiled into this package. Requires Node.js 24 and pnpm 11.
