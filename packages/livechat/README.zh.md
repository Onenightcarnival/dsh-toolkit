# dsh-livechat

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的语音助手插件：在右侧栏与 Gemini Live、Qwen-Omni-Realtime 或 OpenAI GPT Realtime 进行全双工语音通话，并把通话中说出的任务交给当前会话的智能体。入口：会话输入框右侧的「语音助手」按钮；选项在「设置 → 语音助手」。

## 三方

| 角色 | 位置 | 职责 |
|---|---|---|
| 用户 | — | 与语音助手通话；在主区向智能体发消息、审批和回答 |
| 语音助手 | 右侧栏的「语音助手」页 | 调度与播报：把口头任务交给智能体，告知结果 |
| 智能体 | 主区的对话 | 使用会话的模式、模型和工具执行任务 |

| 对智能体的动作 | 用户 | 语音助手 |
|---|---|---|
| 发起任务 | 在输入框发送 | `start_task` |
| 追加要求 | 在输入框发送 | `add_to_task`，并入正在运行的回合 |
| 停止 | 「停止任务」，或输入框的停止 | `stop_task` |
| 查询 | 查看对话 | `task_status` |
| 审批、回答 | 在屏幕上处理 | 不支持；提醒用户查看屏幕 |

「停止任务」与 `stop_task` 取消回合、丢弃排队的输入并结束智能体启动的后台任务。输入框的停止由 `dsh` 提供，保留排队的输入和后台任务。

## 功能

| 操作 | 行为 |
|---|---|
| 打开 | 点击输入框右侧的「语音助手」按钮，右侧栏打开该会话的「语音助手」页。每个会话各有一页 |
| 开始通话 | 浏览器请求麦克风权限，连接所选语音服务。麦克风音频持续发送，模型的语音回复边到边播 |
| 打断 | 通话中开口，模型立即停止回复；被打断的回复在记录中标注「已打断」。打断不影响任务 |
| 静音 | 停止发送麦克风音频，通话保持 |
| 挂断 | 结束通话，释放麦克风与扬声器。关闭「语音助手」页或切换到其他会话同样结束通话 |
| 收起右侧栏 | 通话保持；会话标题栏显示「通话中」「挂断」与「停止任务」 |
| 交办任务 | 说出要办的事。语音助手把指令作为用户消息交给智能体，主区该消息上方显示「语音助手交办」 |
| 追加要求 | 任务进行中提出的新要求并入当前任务，主区该消息开头显示「语音助手追加」 |
| 停止任务 | 口头说停，或点击「停止任务」 |

断句、打断与回复由模型在服务端完成。同一时刻只有一个通话。

## 任务

| 环节 | 行为 |
|---|---|
| 结果 | 语音助手交办的任务结束后，在双方都不说话时播报结果。未在通话时得到的结果，在该会话下次接通时播报 |
| 用户发起的任务 | 用户在主区发送的消息及其结果以后台通知告知语音助手，不主动播报；用户问起时回答 |
| 归属 | 按回合判断：语音助手向该回合给过指令即属于语音助手；由用户打字的消息开启的回合属于用户；没有消息开启的回合（如后台任务结束后自动开始的回合）沿用上一个回合。排队的消息在前一个回合结束后各自成为新回合，结果分别告知 |
| 审批或提问 | 在主区处理，通话不受影响。语音助手交办的任务等待回应时，提醒用户查看屏幕 |
| 停止 | 重复取消，直到会话没有运行中的回合、排队的输入和后台任务；经此核实后才显示「已停止」。口头要求的停止由语音助手告知结果，屏幕上点击的停止只在屏幕上确认 |
| 停止未核实 | 10 秒后任务状态显示「没能停下，任务仍在运行」与「再试一次」 |

任务状态显示在通话控件上方，通话与否都显示：

| 状态 | 含义 |
|---|---|
| 正在做：… | 智能体的回合正在运行；指令之后是最新一步 |
| 等待你在屏幕上回应 | 智能体在等待审批或回答 |
| 正在停止… | 已请求停止，尚未核实 |
| 没能停下，任务仍在运行 | 停止未在时限内核实 |
| 智能体已空闲，N 个后台任务仍在运行 | 回合已结束，它启动的后台任务仍在运行；「停止任务」结束它们 |
| 已完成 / 已停止 / 任务失败 | 最近一次任务的结果，点击「知道了」或下一个任务开始后消失 |

## 语音记录

记录按会话保存，显示在「语音助手」页，样式与主区对话一致：用户的话为右侧气泡，助手的话为正文，操作与任务变化为带色条的紧凑行。

| 条目 | 内容 |
|---|---|
| 我 / 助手 | 双方语音的转写；被打断的回复带标注 |
| 交办 / 追加 / 要求停止 | 语音助手对智能体的操作及指令 |
| 用户在主区发送 / 等待在屏幕上回应 / 结果 / 失败 / 已停止 / 没能停下 | 语音助手收到的任务变化 |
| 通话开始 / 通话结束 | 通话的起止时间；接通时带上的记录条数 |

- 操作与任务变化条目右侧的箭头把主区滚动到对应的消息：追加条目指向它追加的那条消息，其余指向开始该任务的消息。消息由语音助手发出且已在主区渲染时有效。
- 主区的「语音助手交办」与「语音助手追加」标记打开「语音助手」页并定位到对应的条目。
- 指令与任务结果显示为去掉 Markdown 符号的纯文本，至多三行；完整内容在主区对话中。
- 「清空记录」删除该会话的记录与语音助手对该会话的记忆。

## 记忆

接通时，该会话最近的记录（至多 60 条、8000 字符）按原顺序交给语音模型，模型不对其作答。双方说的话保持各自的角色，操作与任务变化以工作区通知的形式给出。通话中断线重连沿用服务端的续连句柄，不重新交出记录。记忆按会话隔离。

记忆适用于 Gemini、千问和 OpenAI，可在设置中关闭。OpenAI 的通话中，操作与任务变化作为系统消息给出，与用户说的话分开。

## 状态

| 状态 | 含义 |
|---|---|
| 未通话 | 没有进行中的通话 |
| 正在连接… | 正在建立连接 |
| 通话中 · 说话即可打断 | 连接就绪，正在听 |
| 正在回答 · 说话即可打断 | 模型的语音正在播放 |
| 通话中 · 已静音 | 麦克风未发送 |
| 正在重新连接… | 连接中断或到期，正在恢复同一通话 |

连接失败、密钥未配置或麦克风不可用时，控件显示原因。

## 数据流向

| 数据 | 去向 |
|---|---|
| 麦克风音频 | 千问音频经本机服务转发至百炼。Gemini 和 OpenAI 由浏览器直连 |
| 模型语音与转写 | 千问回复经本机服务返回浏览器。Gemini 和 OpenAI 直接返回浏览器 |
| 密钥 | 由 `dsh` 凭证服务解析，只在本机服务进程内使用；Gemini 使用短期令牌，本机服务携带密钥完成百炼 WebSocket 握手或 OpenAI WebRTC SDP 交换 |
| 语音记录 | 保存在本机 `$DSH_HOME/livechat/transcripts/`；音频不落盘 |
| 任务指令 | 由语音模型根据通话内容拟定，发送到会话智能体所用的模型 |
| 任务状态与结果 | 通话期间以文本发送到所选语音服务：指令、用户在主区发送的消息、最新一步，以及智能体的最终回复（至多 1500 字符） |
| 记忆 | 每次接通时，最近的语音记录以文本再次发送到所选语音服务 |

## 设置

「设置 → 语音助手」。保存后下次通话生效。

| 项目 | 内容 |
|---|---|
| 语音服务 | Google Gemini Live（默认）、阿里云百炼或 OpenAI GPT Realtime |
| 服务密钥 | 所选语音服务的凭证配置状态。在此输入百炼或 OpenAI 的 API Key 并点击「保存」即可写入宿主凭证，留空沿用当前密钥。Gemini 密钥在 `dsh` 的 Google 供应商处填写 |
| 百炼业务空间与地域 | 使用千问时填写业务空间 ID，选择对应地域（北京或新加坡）。使用该业务空间的 API Key。宿主也支持按凭证引用从环境变量读取密钥 |
| 模型 | Gemini 模型代号默认 `gemini-4-live`，百炼使用 `qwen3.8-omni-flash-realtime`，OpenAI 模型默认 `gpt-realtime-2.1` |
| 音色 | 按服务保存，Gemini 默认 `Kore`，百炼默认 `longanlingxin`，OpenAI 默认 `marin` |
| 附加指令 | 追加在内置系统指令之后的文本 |
| 记忆 | 接通时带上之前的记录，默认开启 |

千问通过本机 WebSocket 中继，以 WSS（TLS/TCP）连接百炼。音频采用单声道 PCM，输入 16 kHz，输出 24 kHz，服务端检测语音起止。[百炼 WebSocket 接入说明](https://help.aliyun.com/zh/model-studio/omni-realtime-websocket-access)

OpenAI GPT Realtime 使用 WebRTC 双向音频轨道，服务端检测语音起止；语音模型直接调用 `start_task`、`add_to_task`、`stop_task`、`task_status`。

设置保存在 `$DSH_HOME/livechat/settings.json`。

## 配置

插件条目的 `config` 字段。带「初始」的字段在设置文件不含该项时生效，之后以设置页为准。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `provider` | `gemini` | 初始语音服务，取 `gemini`、`qwen` 或 `gpt` |
| `qwenApiKeyEnv` | `DASHSCOPE_API_KEY` | 百炼密钥的凭证引用 |
| `qwenWorkspace` | 空 | 初始百炼业务空间 ID，选择千问时必填 |
| `qwenRegion` | `cn-beijing` | 初始百炼地域，取 `cn-beijing` 或 `ap-southeast-1` |
| `qwenVoice` | `longanlingxin` | 初始千问音色 |
| `openaiApiKeyEnv` | `OPENAI_API_KEY` | OpenAI 密钥的凭证引用 |
| `openaiBaseURL` | `https://api.openai.com` | OpenAI 接口根地址 |
| `gptModel` | `gpt-realtime-2.1` | 初始 OpenAI Realtime 模型 |
| `gptVoice` | `marin` | 初始 OpenAI 音色 |
| `apiKeyEnv` | `GOOGLE_API_KEY`，其次 `GEMINI_API_KEY` | Gemini 密钥的凭证引用 |
| `baseURL` | `https://generativelanguage.googleapis.com` | Gemini 接口根地址 |
| `dataDir` | `$DSH_HOME/livechat` | 设置与语音记录所在目录 |
| `model` | `gemini-4-live` | 初始 Gemini 模型 |
| `voice` | `Kore` | 初始 Gemini 音色 |
| `instructions` | 空 | 初始附加指令 |
| `restoreMemory` | `true` | 初始记忆开关 |

```yaml
- id: livechat
  config:
    voice: Puck
```

## 接口

本机路由，仅接受回环地址上带浏览器会话的同源请求。

| 路由 | 请求 | 响应 |
|---|---|---|
| `GET /api/dsh-livechat/status` | — | `{ ok, configured, credentials, providers, tasks, settings }` |
| `GET` / `PUT /api/dsh-livechat/settings` | `PUT`：设置字段的子集 | `{ ok, settings }` |
| `PUT /api/dsh-livechat/qwen/key` | `{ key }` | 写入 `qwenApiKeyEnv` 指定的凭证后返回 `{ ok }` |
| `WS /api/dsh-livechat/qwen/socket` | 同源 WebSocket 升级 | 百炼双向音频与会话事件 |
| `PUT /api/dsh-livechat/gpt/key` | `{ key }` | 写入 `openaiApiKeyEnv` 指定的凭证后返回 `{ ok }` |
| `POST /api/dsh-livechat/gpt/sdp` | `{ sdp }`（Offer） | `{ ok, sdp }`（Answer；会话配置随请求交给 OpenAI） |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`：带短期令牌的 WebSocket 地址与首条消息 |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`，至多 200 条 | `{ ok, entries: [] }` |
| `GET /api/dsh-livechat/work?session=<id>&after=<seq>&wait=<ms>` | — | `{ ok, work, events }`：任务状态与 `seq` 之后的事件；没有新事件时至多等待 `wait` 毫秒（上限 25000） |
| `POST /api/dsh-livechat/work` | `{ session, action, instruction?, by? }`，`action` 取 `start`、`add` 或 `stop`，`by` 取 `voice`（默认）或 `screen` | `{ ok, work, events: [], outcome }` |

- `settings` 为 `{ provider, model, voice, qwenWorkspace, qwenRegion, qwenVoice, gptModel, gptVoice, instructions, restoreMemory }`。
- 记录条目按 `kind` 区分：缺省为语音 `{ role, text, time, interrupted? }`；`action` 为 `{ id, action, text, time, request? }`；`notice` 为 `{ id, event, text, time, request? }`；`call` 为 `{ event, time, restored? }`。`request` 是开始该任务的对话消息的请求标识。
- `work` 为 `{ phase, origin, instruction, progress, result?, jobs, seq }`，`phase` 取 `idle`、`running`、`waiting`、`stopping`、`stuck`，`origin` 取 `voice` 或 `screen`。事件为 `{ seq, kind, time, text?, speak?, entry? }`；`speak` 表示语音助手向用户播报，`entry` 是该事件写入语音记录的条目。`outcome` 取 `started`、`merged`、`none`、`stopping`、`stuck`。
- 语音助手交给会话的输入，请求标识以 `dsh-livechat:` 开头。
- 失败响应为 `{ ok: false, code, error }`：`unconfigured`（503）、`invalid`（4xx）、`upstream`（502）、`unreachable`（502）。

## 边界

- 并入正在运行的回合的要求，发给智能体的文本以 `[voice assistant] ` 开头，主区把这段开头显示为「语音助手追加」标记。
- 语音服务有时停止处理一条连接而不关闭它。用户说完话 6 秒内服务端没有任何反应时，通话改用新连接续接同一会话，并补发这段话（至多 15 秒）；两次这样的恢复至少间隔 30 秒。适用于 Gemini。
- 后台通知与播报分开送达；一轮对话（用户开口、函数调用、助手作答）结束前不向语音模型送通知。
- 审批与回答在屏幕上进行，不支持语音批准。
- 停止经核实后 3 秒内自行开始的回合会被取消：被结束的后台任务的完成通知会开启这样的回合。
- 任务状态由主机进程跟踪，自该会话的「语音助手」页在本次运行中首次打开起；此前结束的任务不进入语音记录。
- 尚未发送过消息的新会话可以打开语音助手；`dsh` 复用空白会话时，该会话的语音记录随之保留，可用「清空记录」删除。
- 千问按时间顺序载入标明发言方的历史记录。工作区的当前任务状态单独更新，历史记录在本次通话中保留。
- OpenAI 的通话先使用服务端给出的全部候选地址；6 秒内未连通时改用其中的 TCP 候选重新连接，此后这个浏览器的通话直接使用 TCP 候选。
- OpenAI 的单次通话至多 60 分钟；到期或连接中断后通话结束，再次拨打即建立新的模型会话，并按「记忆」带上之前的记录。
- OpenAI 的用户语音转写晚于模型开口时，模型的话在记录中等待转写到达，至多 3 秒。
- Gemini 短期令牌有效 30 分钟；连接到期或中断时以续连句柄恢复同一通话，至多重试 3 次。千问连接中断后通话结束，再次拨打即建立新的模型会话。
- 回声消除由浏览器提供；外放时模型可能把自己的声音当作打断。
- 桌面应用内首次通话时，macOS 提示授予应用麦克风权限。

## 开发

```sh
pnpm --filter @onenightcarnival/dsh-livechat run build
pnpm --filter @onenightcarnival/dsh-livechat run typecheck
pnpm --filter @onenightcarnival/dsh-livechat run test
```

麦克风采集与 PCM 播放取自 [`dsh-voice`](../voice/README.zh.md) 的源码，构建时编入本包。需要 Node.js 24.22.3 或更高版本与 pnpm 11。
