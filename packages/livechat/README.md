# dsh-livechat

**English** | [中文](README.zh.md)

Voice assistant plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`): a full-duplex voice call with Doubao SeedRealtime, Gemini Live, Gemini Live Duplex, Qwen-Omni-Realtime, Qwen-Audio-Live, OpenAI GPT Realtime or OpenAI GPT-Live in the right sidebar that hands tasks said in the call to the current session's agent. Entry point: the "Voice assistant" button at the right of the session input; options are in Settings → Voice assistant.

## Doubao calls

1. In Settings → Voice assistant, select Volcengine · Doubao SeedRealtime.
2. Check that SeedRealtime 1.0 is enabled in [Activation management](https://console.volcengine.com/speech/new/setting/activate). Select the same project in [Speech API keys](https://console.volcengine.com/speech/new/setting/apikeys), enter its key in Voice assistant settings and save. Configured means the host can resolve the key. The service checks access when the call connects.

The [SeedRealtime protocol](https://docs.volcengine.com/docs/doubao-voice/seedrealtime?lang=zh) uses WebSocket and model version `1.3.0.0`. Mono PCM16 input uses 16 kHz in 20 ms packets. Output uses 24 kHz. Server cancellation clears queued playback. A disconnected call requires redialing.

## Screen sharing

Doubao, GPT-Live and Gemini Live Duplex calls take the user's screen.

1. Start a call and choose Share screen in the panel.
2. Select one window or display in the picker of the system. The web client uses its browser's built-in picker.
3. Cancel selection or stop sharing in the panel, or in the session header when the sidebar is collapsed.

| Client | Capture |
|---|---|
| Windows Desktop | Helper `dsh-screen-win32-x64.exe` with Windows Graphics Capture and Direct3D 11 |
| macOS Desktop | Helper `dsh-screen-darwin` for Apple silicon and Intel with ScreenCaptureKit; the system picker requires macOS 14 |
| Web | `getDisplayMedia` of the browser. GPT-Live and Gemini Live Duplex require a Chromium browser |

- Sharing starts off. Muting affects the microphone alone. Stopping sharing keeps the call open. Hanging up or switching sessions ends sharing. Each new call requires a fresh selection.
- The helper starts on request and sends frames only after selection. Closing the source, disconnecting or stopping sharing ends it independently of voice.
- JPEG frames preserve the aspect ratio with a maximum long edge of 1280 and short edge of 720 pixels, at the rate under "Screen sharing frame rate" at most, without system audio. The plugin stores no images. Transcripts can contain details from the screen.
- On macOS, a picker still open when the call ends or drops stays on screen; press Esc to close it. A selection made in it then shares nothing.
- The workspace agent receives text instructions only.

| Provider | Path of the picture |
|---|---|
| Doubao | The local relay sends the JPEG frames to Volcengine. The service takes at most 2 frames a second and drops further ones. Unchanged frames refresh every five seconds while the source produces frames |
| GPT-Live | The browser sends a video track to OpenAI over WebRTC, whose bit rate it adapts to the network. The service samples the frames and adds some to a delegated request, so the cloud delegation model can put what the screen shows into the instruction. OpenAI bills a call at the video rate while it carries video |
| Gemini Live Duplex | The browser sends the same kind of video track to Google over WebRTC. The service looks at one picture a second and bills a call at the video rate while pictures arrive |

## Three parties

| Role | Place | Duty |
|---|---|---|
| User | — | Talks with the voice assistant; sends the agent messages, approvals and answers in the conversation |
| Voice assistant | "Voice assistant" page of the right sidebar | Dispatches and announces: hands spoken tasks to the agent and tells the outcome |
| Agent | The session's conversation | Does the work with the session's mode, model and tools |

| Action on the agent | User | Voice assistant |
|---|---|---|
| Start a task | Send in the input | `send_task` |
| Add a requirement | Send in the input | `send_task` with `mode` `add` (default), joins the running turn |
| Queue next | Send in the input | `send_task` with `mode` `next`, runs as a turn of its own after the current one |
| Cancel and reassign | Stop, then send in the input | `send_task` with `mode` `replace`, stops the current task and starts the new one after confirmation |
| Stop | "Stop task", or the input's stop | `stop_task` |
| Query | Read the conversation | `task_status`; with `detail` `true` it returns the full text of the latest result, up to 4000 characters |
| Approve, answer | On screen | Not supported; reminds the user to look at the screen |

With no task running, all three modes of `send_task` start a new task at once. A missing or unknown `mode` counts as `add`.

"Stop task" and `stop_task` cancel the turn, drop queued inputs and kill the background jobs the agent started. The input's stop is `dsh`'s own and keeps queued inputs and background jobs.

## Features

| Action | Behavior |
|---|---|
| Open | Select the "Voice assistant" button at the right of the input. The right sidebar opens the session's "Voice assistant" page. Each session has its own page |
| Start call | The browser asks for microphone permission and connects to the selected voice provider. Microphone audio streams continuously; the model's spoken reply plays as it arrives |
| Interrupt | Speaking during a call stops the model's reply at once; the cut-off reply is marked "Interrupted" in the record. Interrupting does not affect a task |
| Mute | Stops sending microphone audio; the call stays up |
| Hang up | Ends the call and releases the microphone and the speaker. Closing the "Voice assistant" page or switching to another session ends the call as well |
| Collapse the right sidebar | The call stays up; the session header shows "In a call", "Hang up" and "Stop task" |
| Hand over a task | Say what needs doing. The voice assistant hands the instruction to the agent as a user message; the conversation shows "From the voice assistant" above that message |
| Add to a task | A request made while a task runs joins that task; the conversation shows "Added by the voice assistant" at the head of that message |
| Queue next | A request to be done after the current task waits; the task state shows "Next: …". When its turn comes, the conversation shows "From the voice assistant · queued next" above that message |
| Cancel and reassign | Say that the current task is given up for something else. The new task starts by itself once the current one has stopped; the conversation shows "Cancelled and reassigned by the voice assistant" above that message |
| Stop a task | Say so, or select "Stop task" |

Turn detection, interruption and replies are done by the model on the server. One call runs at a time.

## Tasks

| Step | Behavior |
|---|---|
| Result | The interaction mode controls delivery of voice task results. Results received outside a call are shared on the next call in that session |
| Tasks the user starts | Messages the user sends in the conversation and their outcomes reach the voice assistant as background notes. It does not bring them up; it answers when asked |
| Origin | Decided per turn: a turn the voice assistant gave an instruction to is the assistant's; a turn a typed message opened is the user's; a turn no message opened, such as one that starts by itself when a background job ends, keeps the origin of the turn before it. A queued message becomes a turn of its own after the turn before it ends, and each outcome is reported apart |
| Approval or question | Handled in the conversation; the call is not affected. When a task the voice assistant handed over waits for a response, it reminds the user to look at the screen |
| Stop | The cancellation is repeated until the session shows no running turn, no queued input and no running job; "Stopped" is shown after that confirmation. The voice assistant tells the outcome of a stop asked by voice; a stop pressed on screen is confirmed on screen only |
| Cancel and reassign | Ends the current task as "Stop" does, including queued inputs and background jobs; changes already made stay. The new task starts after the stop is confirmed, 3 seconds later when the current task had background jobs. A request made while a stop is under way also starts after its confirmation. The new task does not start when the stop is not confirmed or another stop is asked for |
| Stop not confirmed | After 10 seconds the task state shows "Could not stop; the task is still running" with "Try again" |

Task state above the call controls, with or without a call:

| State | Meaning |
|---|---|
| Working on: … | The agent's turn runs; the latest step follows the instruction |
| Waiting for your response on screen | The agent waits for an approval or an answer |
| Next: … | A queued task, or the task that starts after the stop; follows the current state |
| Stopping… | A stop was requested and is not confirmed yet |
| Could not stop; the task is still running | The stop was not confirmed in time |
| The agent is idle; N background job(s) still running | The turn ended and jobs it started still run; "Stop task" ends them |
| Finished / Stopped / Task failed | Outcome of the latest task, until dismissed or the next task starts |

## Voice record

The record is kept per session and shown on the "Voice assistant" page in the style of the conversation: the user's words as bubbles on the right, the assistant's as body text, commands and task changes as compact rows with a colored bar.

| Entry | Content |
|---|---|
| Me / Assistant | Transcripts of both sides; a cut-off reply is marked |
| Handed over / Added / Queued next / Cancelled and reassigned / Asked to stop | The voice assistant's commands to the agent, with the instruction |
| User sent in the conversation / Waiting for a response on screen / Result / Failed / Stopped / Could not stop | Changes of the task the voice assistant was told of |
| Call started / Call ended | Times of the call; the number of record entries handed over when it connected |

- The arrow at the right of a command or a task change scrolls the conversation to its message: an "Added" entry points at the message it added, "Handed over", "Queued next" and "Cancelled and reassigned" entries at their own messages, the others at the message that began the task. It works when the voice assistant sent that message and the conversation has it rendered.
- "From the voice assistant", "From the voice assistant · queued next", "Cancelled and reassigned by the voice assistant" and "Added by the voice assistant" in the conversation open the "Voice assistant" page at the matching entry.
- Instructions and task results show as plain text without Markdown marks, at most three lines; the conversation holds the full content.
- "Clear record" removes the session's record and the voice assistant's memory of the session.

## Memory

When a call connects, the latest part of the session's record (at most 60 entries and 8000 characters) is handed to the voice model in its original order; the model does not reply to it. Utterances keep their side; commands and task changes are given as workspace notes. A reconnection during a call uses the provider's resumption handle and hands nothing over again. Memory is kept per session.

Memory applies with Doubao, Gemini, Qwen and OpenAI and can be turned off in Settings. In a GPT Realtime call, commands and task changes are given as system messages, in a GPT-Live call as developer messages, apart from what the user said.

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
| Microphone audio | Doubao and Qwen audio go through the local relay to Volcengine and Bailian respectively. Gemini and OpenAI receive audio directly from the browser |
| Model speech and transcripts | Doubao and Qwen replies arrive through the local relay. Gemini and OpenAI reply directly to the browser |
| Key | Resolved by the `dsh` credential service and used only inside the local server process; Gemini Live uses a short-lived browser token. The host authenticates the Volcengine or Bailian WebSocket handshake and the WebRTC SDP exchange of OpenAI and Gemini Live Duplex |
| Voice record | Stored locally in `$DSH_HOME/livechat/transcripts/`; audio is not written to disk |
| Task instruction | Worded by the voice model from the call and sent to the model the session's agent runs on |
| Task state and result | Sent as text to the selected voice provider during a call: instruction, messages the user sent in the conversation, latest step, and the agent's final text up to 1500 characters, or 4000 when the user asks for detail |
| Memory | The latest part of the voice record is sent as text to the selected voice provider again each time a call connects |

## Operating the computer (trial)

GPT-Live on macOS 14 or later can operate the user's own screen after "Computer" is turned on in the settings. The cloud delegation model calls `use_computer` with a goal or `stop_computer`; the host then runs a loop with `gpt-6.1-terra`: a picture of the screen, the next actions, their execution, the next picture.

| Topic | Behavior |
|---|---|
| Permissions | Screen Recording and Accessibility, asked for at the first task. macOS lists the app that started the host; restart it after granting |
| Screen | The display with the mouse pointer when the task begins, scaled to a longest edge of 1600 pixels |
| Data | Pictures of that display and the goal go to OpenAI over the Responses WebSocket with `store: false`. The plugin stores none |
| Confirmation | Buttons, menu items and links named after sending, publishing, deleting, paying or installing wait for a spoken yes, by click, Enter or Space. So do Command or Control with Enter or Delete, and Enter in a multi-line text box |
| User input | The task pauses while the user moves the mouse or types, and goes on after one second |
| Stop | Esc, "Stop operating", saying so, or hanging up |
| Limits | One task at a time, 60 turns or 10 minutes |
| Cost | `gpt-6.1-terra` in Fast mode without reasoning, billed by tokens |

An app that gives macOS no names for its controls gets no confirmation from the plugin; there it depends on the instructions of the model alone. Passwords, payment details and codes are left to the user.

## Settings

Settings → Voice assistant. A saved change applies to the next call.

| Item | Content |
|---|---|
| Voice provider | Google Gemini Live (default), Google Gemini Live Duplex, Doubao SeedRealtime, Alibaba Cloud Model Studio Qwen-Omni-Realtime, Alibaba Cloud Model Studio Qwen-Audio-Live, OpenAI GPT Realtime or OpenAI GPT-Live |
| Interaction mode | Doubao defaults to Native full duplex and also offers Turn-based. GPT-Live, Gemini Live Duplex and Qwen-Audio-Live use Native full duplex only. Gemini Live, Qwen-Omni and GPT Realtime use Turn-based only. Switching providers preserves the Doubao preference |
| Service key | Credential availability for the selected provider. Enter the Google Gemini, Volcengine Speech, Qwen or OpenAI API key here and select Save to write it to the host credential store. Leave the field blank to keep the current key. The Gemini key goes to the first reference of `apiKeyEnv`; both Gemini providers use it, and so do both Model Studio providers and both OpenAI providers with theirs |
| Model Studio workspace and region | Shared by both Model Studio providers. Enter the workspace ID and select its region (Beijing or Singapore). Use an API key for that workspace. The host also reads the configured credential reference from the environment |
| Model | Gemini model code (default `gemini-live-1`; a stored `gemini-4-live` is replaced by it), the fixed Gemini Live Duplex model `gemini-live-duplex-1`, the fixed Doubao model `Doubao-Seed-Realtime-1.0`, the fixed Qwen-Omni model `qwen3.8-omni-flash-realtime`, the fixed Qwen-Audio-Live model `qwen-audio-3.1-live`, the OpenAI Realtime model (default `gpt-realtime-2.1`), or the fixed GPT-Live model `gpt-live-1.2` |
| Cloud delegation model | The model that takes the delegated requests and calls the task functions. GPT-Live offers `gpt-6-luna` (default), `gpt-6-sol` and `gpt-6.3-astra`; Qwen-Audio-Live offers `qwen3.8-flash` (default) and `qwen4-max` |
| Voice | Voice name saved per provider. Defaults are `Kore` for Gemini Live, `Fola` for Gemini Live Duplex, `zh_female_vv_jupiter_bigtts` for Doubao, `longanlingxin` for Qwen-Omni, `zhixia` for Qwen-Audio-Live and `marin` for GPT Realtime and GPT-Live. Mandarin voices of GPT-Live are `bailin` and `tanyang` |
| Screen sharing frame rate | Most frames captured and sent a second. GPT-Live offers 1 to 30, 2 by default; a higher rate takes more upload bandwidth, and a slow computer may reach less than a high rate. Doubao is fixed at 2 and Gemini Live Duplex at 1, as their services prescribe. Hidden for services without screen sharing |
| Computer | GPT-Live on macOS only, off by default. Lets the assistant operate this computer, see [Operating the computer](#operating-the-computer-trial) |
| Extra instructions | Text appended to the built-in system instruction |
| Memory | Start calls with the earlier record; on by default |

Qwen-Omni streams mono PCM audio through the local WebSocket relay to Bailian over TLS/TCP (WSS), with 16 kHz input and 24 kHz output. The service detects turns by meaning (`semantic_vad`): backchannels and background sounds do not interrupt a reply. [Model Studio WebSocket guide](https://help.aliyun.com/en/model-studio/omni-realtime-websocket-access)

Qwen-Audio-Live streams mono PCM audio and all events through the local WebSocket relay to Bailian over TLS/TCP (WSS), with 16 kHz input and 24 kHz output. The service sends audio without a break; the browser leaves out the silence between utterances. The voice model `qwen-audio-4.0-realtime-preview` listens while it speaks and delegates requests to the cloud delegation model, which calls `send_task`, `stop_task` or `task_status`. Speech is billed by the second of the session and the delegation model by its tokens. It is voice only, without screen sharing. [Qwen-Audio-Live guide](https://docs.qwencloud.com/developer-guides/speech/qwen-audio-live)

OpenAI GPT Realtime uses a bidirectional WebRTC audio track and server-side voice activity detection; the voice model calls `send_task`, `stop_task` and `task_status` itself.

OpenAI GPT-Live uses WebRTC and [Responses delegation](https://developers.openai.com/api/docs/guides/live-delegation). The voice model listens and speaks at the same time and has no functions: it delegates a request, the cloud delegation model reads the conversation and calls `send_task`, `stop_task` or `task_status`, the browser returns the result, and the voice model tells the outcome. The voice model is billed by the minute and the delegation model by its tokens.

Gemini Live Duplex uses WebRTC and the [Live Interactions API](https://ai.google.dev/gemini-api/docs/live-api/live-interactions). The voice model listens and speaks at the same time; the reasoning model of the service calls `send_task`, `stop_task` and `task_status`. The model is optimized for English. A call is billed by the minute and the reasoning by its tokens. On the free tier Google uses the content to improve its products and allows 5 calls a day.

Settings are stored in `$DSH_HOME/livechat/settings.json`.

## Configuration

The `config` field of the plugin entry. Fields marked initial apply while the settings file lacks the item; afterwards the settings page decides.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `provider` | `gemini` | Initial voice provider: `gemini`, `geminiduplex`, `doubao`, `qwen`, `qwenlive`, `gpt` or `gptlive` |
| `doubaoApiKeyEnv` | `VOLCENGINE_SPEECH_API_KEY` | Volcengine Speech credential reference |
| `doubaoMode` | `duplex` | Initial Doubao mode, `duplex` for native full duplex or `turn` for turn-based |
| `doubaoVoice` | `zh_female_vv_jupiter_bigtts` | Initial Doubao voice |
| `qwenApiKeyEnv` | `DASHSCOPE_API_KEY` | Qwen credential reference |
| `qwenWorkspace` | empty | Initial Bailian workspace ID, required for either Model Studio provider |
| `qwenRegion` | `cn-beijing` | Initial Bailian region, `cn-beijing` or `ap-southeast-1` |
| `qwenVoice` | `longanlingxin` | Initial Qwen-Omni voice |
| `qwenLiveBackend` | `qwen3.8-flash` | Initial Qwen-Audio-Live cloud delegation model |
| `qwenLiveVoice` | `zhixia` | Initial Qwen-Audio-Live voice |
| `openaiApiKeyEnv` | `OPENAI_API_KEY` | Credential reference of the OpenAI key |
| `openaiBaseURL` | `https://api.openai.com` | OpenAI API root |
| `gptModel` | `gpt-realtime-2.1` | Initial OpenAI Realtime model |
| `gptVoice` | `marin` | Initial OpenAI Realtime voice |
| `gptLiveBackend` | `gpt-6-luna` | Initial cloud delegation model of GPT-Live |
| `gptLiveVoice` | `marin` | Initial GPT-Live voice |
| `gptLiveFrameRate` | `2` | Initial frame rate of a screen shared with GPT-Live, a whole number from 1 to 30 |
| `gptLiveComputer` | `false` | Whether GPT-Live may operate this computer at first |
| `apiKeyEnv` | `GOOGLE_API_KEY`, then `GEMINI_API_KEY` | Gemini credential reference |
| `baseURL` | `https://generativelanguage.googleapis.com` | Gemini API root |
| `dataDir` | `$DSH_HOME/livechat` | Directory of the settings and the voice records |
| `model` | `gemini-live-1` | Initial Gemini model |
| `voice` | `Kore` | Initial Gemini voice |
| `geminiDuplexVoice` | `Fola` | Initial Gemini Live Duplex voice |
| `instructions` | empty | Initial extra instructions |
| `restoreMemory` | `true` | Initial memory switch |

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
| `PUT /api/dsh-livechat/doubao/key` | `{ key }` | `{ ok }` after storing the key under `doubaoApiKeyEnv` |
| `WS /api/dsh-livechat/screen/socket` | Authenticated loopback WebSocket | System picker of the desktop client and one JPEG per binary message after selection. Disconnecting ends capture |
| `WS /api/dsh-livechat/computer/socket` | Same-origin WebSocket upgrade, frames `{ text, approval? }`, the first one the goal | Events `{ type, text, action? }` of one task on the computer. Disconnecting stops it |
| `WS /api/dsh-livechat/doubao/socket` | Same-origin WebSocket upgrade | Doubao duplex audio, screen frames and session events |
| `PUT /api/dsh-livechat/gemini/key` | `{ key }` | `{ ok }` after storing the key under the first reference of `apiKeyEnv` |
| `PUT /api/dsh-livechat/qwen/key` | `{ key }` | `{ ok }` after storing the key under `qwenApiKeyEnv` |
| `WS /api/dsh-livechat/qwen/socket` | Same-origin WebSocket upgrade | Bidirectional Bailian audio and session events |
| `WS /api/dsh-livechat/qwen-live/socket` | Same-origin WebSocket upgrade, first frame `{ type: 'call', memory }` | Qwen-Audio-Live bidirectional audio and session events |
| `PUT /api/dsh-livechat/gpt/key` | `{ key }` | `{ ok }` after writing the credential `openaiApiKeyEnv` names |
| `POST /api/dsh-livechat/gpt/sdp` | `{ sdp }` (offer) | `{ ok, sdp }` (answer; the session configuration goes to OpenAI with the request) |
| `POST /api/dsh-livechat/gpt-live/sdp` | `{ sdp, memory? }` (offer; `memory` is a list of `{ role, text }` with `role` `user`, `model` or `note`, at most 100 turns and 12000 characters) | `{ ok, sdp }` (answer; the session configuration and the memory go to OpenAI with the request) |
| `POST /api/dsh-livechat/gemini-duplex/sdp` | `{ sdp, memory?, call? }` (offer; `memory` as above, `call` the name of a running session) | `{ ok, sdp, call }` (answer and the name of the session) |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`: the WebSocket URL carrying a short-lived token and the first message |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`, at most 200 entries | `{ ok, entries: [] }` |
| `GET /api/dsh-livechat/work?session=<id>&after=<seq>&wait=<ms>` | — | `{ ok, work, events }`: the task state and its events after `seq`, held up to `wait` ms (at most 25000) until one exists |
| `POST /api/dsh-livechat/work` | `{ session, action, instruction?, by? }`; `action` is `add`, `next`, `replace` or `stop`, `by` is `voice` (default) or `screen` | `{ ok, work, events: [], outcome }` |

- `settings` is `{ provider, model, voice, qwenWorkspace, qwenRegion, qwenVoice, qwenLiveBackend, qwenLiveVoice, doubaoMode, doubaoVoice, gptModel, gptVoice, gptLiveBackend, gptLiveVoice, gptLiveFrameRate, gptLiveComputer, geminiDuplexVoice, instructions, restoreMemory }`.
- A record entry is told apart by `kind`: absent for an utterance `{ role, text, time, interrupted? }`; `action` is `{ id, action, text, time, request? }`; `notice` is `{ id, event, text, time, request? }`; `call` is `{ event, time, restored? }`. The `action` of an `action` entry is `start`, `add`, `next`, `replace` or `stop`. `request` is the request id of the entry's conversation message; for `add` and `notice` it is the message that began the task.
- `work` is `{ phase, origin, instruction, progress, result?, jobs, next?, seq }` with `next` the waiting instructions, `phase` one of `idle`, `running`, `waiting`, `stopping`, `stuck` and `origin` one of `voice`, `screen`. An event is `{ seq, kind, time, text?, speak?, entry? }`; `speak` marks a change the voice assistant tells the user, `entry` is the record entry the event added. `outcome` is `started`, `merged`, `queued`, `replacing`, `none`, `stopping` or `stuck`.
- The request id of an input the voice assistant hands to a session starts with `dsh-livechat:`; that of a queued or a reassigning message starts with `dsh-livechat:next:` or `dsh-livechat:replace:`, which decides the mark in the conversation.
- A failure responds with `{ ok: false, code, error }`: `unconfigured` (503), `invalid` (4xx), `upstream` (502), `unreachable` (502).

## Limits

- The text of a requirement that joins a running turn reaches the agent headed by `[voice assistant] `; the conversation shows that head as the "Added by the voice assistant" mark.
- The voice provider at times stops processing a connection without closing it. When the server shows no reaction within 6 seconds after the user stops speaking, the call continues the same session on a new connection and sends that speech again (at most 15 seconds); two such recoveries are at least 30 seconds apart. Applies to Gemini Live.
- In native full duplex, Doubao and GPT-Live receive task updates and results even while either side speaks. The model decides when to respond. You can ask about a result even if it remains unspoken.
- Gemini Live Duplex takes no text during a call. The end of a task and a wait for approval show on screen only; the model tells a result when asked, through `task_status`, whose description the call keeps current. The service at times skips a function call: the task state on screen is authoritative.
- In turn-based mode, updates wait for the exchange and playback to finish. Results play when both sides are quiet. Both modes support interruption and independent screen sharing controls.
- Approvals and answers are given on screen, not by voice.
- A queued task starts when the current turn ends; it does not wait for background jobs that turn started.
- A turn that opens by itself within 3 seconds after a confirmed stop is cancelled: a killed background job's completion notice opens one.
- The host process follows a session's tasks from the first time its "Voice assistant" page opens in that run; a task that ended before does not enter the voice record.
- A new session without messages can open the voice assistant; when `dsh` reuses an empty session its voice record stays, and "Clear record" removes it.
- Both Model Studio providers load earlier entries in chronological order with role labels. The current workspace state of Qwen-Omni updates independently and the earlier record stays available throughout the call.
- An OpenAI call first uses every candidate address the service offers; when it is not connected within 6 seconds it connects again over the TCP candidates only, and later calls of this browser start that way.
- GPT-Live, Gemini Live Duplex and Qwen-Audio-Live report no turns: a pause of 1.5 seconds ends an utterance in the record, and a reply that is cut off is not marked. A delegation model the key has no access to ends the call with the reason.
- One GPT Realtime call lasts at most 60 minutes; when it expires or its connection drops the call ends. Another call opens a new model session and takes the earlier record as described under "Memory".
- When the transcript of the user's speech arrives after Doubao or OpenAI starts to speak, the model's text waits for it in the record, at most 3 seconds, and with Qwen-Audio-Live at most 1 second.
- The service moves a Gemini Live Duplex call to a new connection now and then; the call goes on in the same session.
- Gemini Live's short-lived token is valid for 30 minutes; when a connection expires or drops, the same call is restored with its resumption handle, with at most 3 retries. A disconnected Qwen call ends. Start another call to open a new model session.
- Echo cancellation is the browser's; on loudspeakers the model may take its own voice for an interruption.
- The Doubao and Model Studio WebSocket relays use the desktop host’s stream address in the desktop app and the page origin in the browser.
- In the desktop app, macOS asks to grant the app microphone access on the first call.

## Development

| Helper | Source | Requirement |
|---|---|---|
| `lib/dsh-screen-win32-x64.exe` | `native/capture.cpp` | Windows, Visual Studio 2022 C++ x64 tools and a Windows SDK with C++/WinRT |
| `lib/dsh-screen-darwin` | `native/capture.m`, `native/control.m` | macOS, Xcode command line tools |

`pnpm run build:native` at the repository root compiles the helper of the running platform into `native/bin`, which is not under version control, and runs its self-test. The standalone and Toolkit builds copy the helpers found there and name the missing ones. A client whose helper is missing reports capture as unavailable. Previews and releases carry both helpers. `--self-test` uses a synthetic picture and writes a four-byte little-endian length followed by a JPEG to stdout.

```sh
pnpm --filter @onenightcarnival/dsh-livechat run build
pnpm --filter @onenightcarnival/dsh-livechat run typecheck
pnpm --filter @onenightcarnival/dsh-livechat run test
```

Microphone capture and PCM playback come from the source of [`dsh-voice`](../voice/README.md) and are compiled into this package. Requires Node.js 24.22.3 or newer and pnpm 11.
