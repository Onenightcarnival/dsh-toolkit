# dsh-livechat

**English** | [中文](README.zh.md)

Live chat plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`): a session mode that holds a full-duplex voice call with Gemini Live. Entry point: "Live chat" in the mode selector of a new session; options are in Settings → Live chat.

## Features

| Action | Behavior |
|---|---|
| Enter | Choose "Live chat" in the mode selector of a new session. The session's input area becomes call controls |
| Start call | The browser asks for microphone permission and connects to Gemini Live. Microphone audio streams continuously; the model's spoken reply plays as it arrives |
| Interrupt | Speaking during a call stops the model's reply at once; the cut-off reply is marked "Interrupted" in the record |
| Mute | Stops sending microphone audio; the call stays up |
| Hang up | Ends the call and releases the microphone and the speaker. Switching to another session ends the call as well |
| Hand over a task | For work in the workspace the model hands a task to the session agent: the task enters the session as a user message, the agent's work and answer show in the conversation, and the model summarizes the result aloud when it ends. The controls show the running task and "Cancel task" |
| Call record | Transcripts of both sides show above the controls per session and are stored; "Clear record" removes the session's record |
| Leave | Starting a new session leaves live chat |

Turn detection, interruption and replies are done by the model on the server. One call runs at a time, and a session runs one task at a time.

## Tasks

| Item | Behavior |
|---|---|
| Agent | The agent of the live chat mode takes the tools, prompt sections and skills of `toolsPreset` (the standard mode by default) |
| Model | With a task model set, it is selected on this session's agent before a task starts; the default model of new sessions is unchanged |
| Progress and cancel | When the user asks about progress or asks to stop, the model reads or cancels the current task; "Cancel task" on the controls cancels it too |
| Approvals and questions | When the agent asks for approval or asks a question, the input area shows the request and the call stays up; the call controls return once it is answered |
| Result | The last assistant text of the task's turn, at most 6000 characters, handed to the model when it is idle |
| Hang up | Hanging up does not cancel the task; it continues in the session and its result is no longer spoken |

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
| Microphone audio | Sent by the browser straight to Gemini Live during a call |
| Model speech and transcripts | Returned by Gemini Live straight to the browser |
| Key | Resolved by the `dsh` credential service and used only inside the local server process; the browser uses a short-lived token the local server creates |
| Call record | Transcript text is stored locally in `$DSH_HOME/livechat/transcripts/`; audio is not written to disk |

## Settings

Settings → Live chat. A saved change applies to the next call.

| Item | Content |
|---|---|
| Service key | Read-only: whether a credential reference is configured. The key is entered on the Google provider of `dsh` |
| Model | Live model code, `gemini-4-live` by default |
| Voice | Prebuilt voice name, `Kore` by default |
| Extra instructions | Text appended to the built-in system instruction |
| Task model | Model tasks run on: the session default, or one model of the configured providers |

Settings are stored in `$DSH_HOME/livechat/settings.json`.

## Configuration

The `config` field of the plugin entry. Fields marked initial apply while the settings file lacks the item; afterwards the settings page decides.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `apiKeyEnv` | `GOOGLE_API_KEY`, then `GEMINI_API_KEY` | Credential reference of the key |
| `baseURL` | `https://generativelanguage.googleapis.com` | Service API root |
| `dataDir` | `$DSH_HOME/livechat` | Directory of the settings, the mode name and the call records |
| `model` | `gemini-4-live` | Initial model |
| `voice` | `Kore` | Initial voice |
| `instructions` | empty | Initial extra instructions |
| `toolsPreset` | `standard` | Mode whose plugin rows the live chat agent takes; `false` turns tasks off |
| `taskProvider` / `taskModel` | empty | Initial provider route and model of tasks; empty means the session default |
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
| `GET /api/dsh-livechat/status` | — | `{ ok, configured, credentials, tasks, settings }` |
| `GET` / `PUT /api/dsh-livechat/settings` | `PUT`: a subset of the settings fields | `{ ok, settings }` |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`: the WebSocket URL carrying a short-lived token and the first message |
| `GET /api/dsh-livechat/models` | — | `{ ok, default, groups }`: configured models a task can run on |
| `POST /api/dsh-livechat/task` | `{ session, instruction }` | `{ ok, task }`; 409 while the session runs a task |
| `GET /api/dsh-livechat/task?id=<id>&wait=<ms>` | — | `{ ok, task }`; held up to 25 seconds while the task runs |
| `DELETE /api/dsh-livechat/task?id=<id>` | — | `{ ok, task }`: cancels the task's turn |
| `PUT /api/dsh-livechat/preset` | `{ name, description }` | `{ ok }`: the mode's name and description in the selector |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`, at most 200 entries | `{ ok, entries: [] }` |

`settings` is `{ model, voice, instructions, taskProvider, taskModel }`; a record entry is `{ role, text, time, interrupted? }`; `task` is `{ id, session, instruction, state, output, error?, startedAt, endedAt? }` with `state` one of `running` / `done` / `failed` / `cancelled`. A failure responds with `{ ok: false, code, error }`: `unconfigured` (503), `invalid` (4xx), `upstream` (502), `unreachable` (502).

## Limits

- A call is voice only: no camera or screen is sent. The live model itself calls no `dsh` tool; it only hands tasks to the session agent.
- Speech transcripts are not part of the session history; handed-over tasks and the agent's answers are. A live chat session without a task is a blank session: starting a new session reuses that blank session and switches it back to the default mode, and the earlier transcript shows again when "Live chat" is chosen.
- The plugin rows of `toolsPreset` are taken from that mode's registration in the mode roster; when the roster lacks the mode, tasks are off and `status.tasks` is `false`.
- The result of a task whose function call the model withdrew, or whose call arrived before a reconnection, goes to the model as text input.
- The mode name is registered in the interface language; after a language switch the name updates the next time the mode selector reads the roster.
- A short-lived token is valid for 30 minutes; when a connection expires or drops, the same call is restored with its resumption handle, with at most 3 retries.
- Echo cancellation is the browser's; on loudspeakers the model may take its own voice for an interruption.
- In the desktop app, macOS asks to grant the app microphone access on the first call.

## Development

```sh
pnpm --filter @onenightcarnival/dsh-livechat run build
pnpm --filter @onenightcarnival/dsh-livechat run typecheck
pnpm --filter @onenightcarnival/dsh-livechat run test
```

Microphone capture and PCM playback come from the source of [`dsh-voice`](../voice/README.md) and are compiled into this package. Requires Node.js 24 and pnpm 11.
