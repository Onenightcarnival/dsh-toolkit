# dsh-livechat

**English** | [中文](README.zh.md)

Live chat plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`): a session mode that holds a full-duplex voice call with Gemini Live or Qwen-Omni-Realtime and hands tasks said in the call to the session's agent. Entry point: "Live chat" in the mode selector of a new session; options are in Settings → Live chat.

## Features

| Action | Behavior |
|---|---|
| Enter | Choose "Live chat" in the mode selector of a new session. The session's input area becomes call controls |
| Start call | The browser asks for microphone permission and connects to the selected voice provider. Microphone audio streams continuously; the model's spoken reply plays as it arrives |
| Interrupt | Speaking during a call stops the model's reply at once; the cut-off reply is marked "Interrupted" in the record |
| Mute | Stops sending microphone audio; the call stays up |
| Hang up | Ends the call and releases the microphone and the speaker. Switching to another session ends the call as well |
| Call record | Transcripts of both sides show above the controls per session and are stored; "Clear record" removes the session's record |
| Hand over a task | Say what needs doing. The voice model hands the instruction to the session's agent, which works in the same session with the workspace tools; the call continues meanwhile |
| Add to a task | A request made while a task runs joins that task |
| Stop a task | Say so, or select "Stop task" |
| Leave | Starting a new session leaves live chat |

Turn detection, interruption and replies are done by the model on the server. One call runs at a time.

## Tasks

The voice model dispatches and announces; the session's agent does the work. The agent's turns, tool calls and results are in the session's conversation.

| Step | Behavior |
|---|---|
| Start | The instruction enters the session as a user message and the agent starts a turn. The voice model says that the work has started |
| While it runs | The call stays open for conversation. Interrupting the voice model does not affect the task. A further request joins the running turn |
| Approval or question | The agent's request takes the input area and is answered on screen. The call stays up; the session header shows "In a call", "Hang up" and "Stop task" meanwhile |
| Result | The voice model tells the outcome once neither side is speaking. An outcome that arrives outside a call is told when the next call of the session connects |
| Stop | The running turn is cancelled, queued inputs are dropped and the background jobs the agent started are killed, repeatedly until the session shows no running turn, no queued input and no running job. "Stopped" is shown and said after that confirmation. A stop pressed on screen is confirmed on screen only |
| Stop not confirmed | After 10 seconds the task state shows "Could not stop; the task is still running" with "Try again", and the voice model says so |

Task state above the call controls, with or without a call:

| State | Meaning |
|---|---|
| Working on: … | The agent's turn runs; the latest step follows the instruction |
| Waiting for your response on screen | The agent waits for an approval or an answer |
| Stopping… | A stop was requested and is not confirmed yet |
| Could not stop; the task is still running | The stop was not confirmed in time |
| The agent is idle; N background job(s) still running | The turn ended and jobs it started still run; "Stop task" ends them |
| Finished / Stopped / Task failed | Outcome of the latest task, until dismissed or the next task starts |

The voice model has four functions, each returning at once: `start_task`, `add_to_task`, `stop_task`, `task_status`. Changes of the task reach it as workspace notes: conversation turns for Gemini, a state section of the system instruction for Qwen.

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
| Task instruction | Worded by the voice model from the call and sent to the model the session's agent runs on |
| Task state and result | Sent as text to the selected voice provider during a call: instruction, latest step, and the agent's final text up to 1500 characters |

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
| Task model | Model the agent runs tasks on: the session's current model (default) or one model of the configured providers. Applies to live chat sessions only |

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
| `taskProvider`, `taskModel` | empty | Initial task model as a provider and model pair; empty keeps the session's model |
| `toolsPreset` | `standard` | Mode whose plugins give live chat sessions their agent tools; `false` for none |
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
| `GET /api/dsh-livechat/status` | — | `{ ok, configured, credentials, providers, tasks, settings }` |
| `GET` / `PUT /api/dsh-livechat/settings` | `PUT`: a subset of the settings fields | `{ ok, settings }` |
| `PUT /api/dsh-livechat/qwen/key` | `{ key }` | `{ ok }` after storing the key under `qwenApiKeyEnv` |
| `POST /api/dsh-livechat/qwen/sdp` | `{ sdp }` (offer) | `{ ok, sdp, setup }` (answer and Qwen session configuration) |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`: the WebSocket URL carrying a short-lived token and the first message |
| `PUT /api/dsh-livechat/preset` | `{ name, description }` | `{ ok }`: the mode's name and description in the selector |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`, at most 200 entries | `{ ok, entries: [] }` |
| `GET /api/dsh-livechat/work?session=<id>&after=<seq>&wait=<ms>` | — | `{ ok, work, events }`: the task state and its events after `seq`, held up to `wait` ms (at most 25000) until one exists |
| `POST /api/dsh-livechat/work` | `{ session, action, instruction? }`, `action` is `start`, `add` or `stop` | `{ ok, work, events: [], outcome }` |
| `GET /api/dsh-livechat/models` | — | `{ ok, default, groups }`: models a task can run on |

`settings` is `{ provider, model, voice, qwenWorkspace, qwenRegion, qwenVoice, instructions, taskProvider, taskModel }`; a record entry is `{ role, text, time, interrupted? }`. `work` is `{ phase, instruction, progress, result?, jobs, seq }` with `phase` one of `idle`, `running`, `waiting`, `stopping`, `stuck`; an event is `{ seq, kind, time, text? }`; `outcome` is `started`, `merged`, `none`, `stopping` or `stuck`. A failure responds with `{ ok: false, code, error }`: `unconfigured` (503), `invalid` (4xx), `upstream` (502), `unreachable` (502).

## Limits

- Calls exchange microphone audio and spoken replies. The call record holds the transcript separately from the session history; the session history holds the tasks.
- Tasks need the mode named by `toolsPreset` in the roster. Without it `status.tasks` is `false`, calls declare no functions and the task model is not selectable.
- Approvals and answers are given on screen, not by voice.
- A turn that opens by itself within 3 seconds after a confirmed stop is cancelled: a killed background job's completion notice opens one.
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
