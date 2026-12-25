# dsh-livechat

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的语音助手插件：在右侧栏与豆包 SeedRealtime、Gemini Live、Gemini Live Duplex、Qwen-Omni-Realtime、Qwen-Audio-Live、OpenAI GPT Realtime 或 OpenAI GPT-Live 进行全双工语音通话，并把通话中说出的任务交给当前会话的智能体。入口：会话输入框右侧的「语音助手」按钮；选项在「设置 → 语音助手」。

## 豆包通话

1. 打开「设置 → 语音助手」，选择「火山引擎 · 豆包 SeedRealtime」。
2. 在豆包语音控制台的[开通管理](https://console.volcengine.com/speech/new/setting/activate)确认「豆包实时音视频通话模型 1.0」已开通。在 [API Key 管理](https://console.volcengine.com/speech/new/setting/apikeys)选择同一项目，将密钥填入语音助手设置并保存。「已配置」表示宿主能取得密钥，接通时验证服务权限。

[SeedRealtime 协议](https://docs.volcengine.com/docs/doubao-voice/seedrealtime?lang=zh)使用 WebSocket，模型版本 `1.3.0.0`。单声道 PCM16 输入 16 kHz，每包 20 毫秒，输出 24 kHz。服务端取消回复时清空播放队列。连接中断后需重新拨打。

## 屏幕共享

豆包、GPT-Live 和 Gemini Live Duplex 的通话支持屏幕共享。

1. 开始通话，在面板点击「共享屏幕」。
2. 在系统选择器中选择一个窗口或显示器。Web 版使用当前浏览器的共享选择器。
3. 在通话面板或收起后的会话标题栏取消选择、停止共享。

| 客户端 | 采集方式 |
|---|---|
| Windows 桌面版 | 组件 `dsh-screen-win32-x64.exe`，使用 Windows Graphics Capture 和 Direct3D 11 |
| macOS 桌面版 | 组件 `dsh-screen-darwin`，适用于 Apple 芯片和 Intel，使用 ScreenCaptureKit，系统选择器需要 macOS 14 |
| Web 版 | 浏览器的 `getDisplayMedia`。GPT-Live 和 Gemini Live Duplex 需要 Chromium 内核浏览器 |

- 共享默认关闭。静音只关闭麦克风上行。停止共享保留语音通话，挂断或切换会话结束共享。下一次通话需重新选择。
- 组件在点击时启动，用户选定来源后开始传输。关闭来源、断开连接或停止共享时组件退出，通话可继续。
- 画面按比例缩放到最长边 1280、最短边 720 像素以内，JPEG 编码，帧率不超过「屏幕共享帧率」，不采集系统声音。插件不保存画面，转写可能包含画面内容。
- macOS 上，通话结束或断开时仍打开的系统选择器会留在屏幕上，按 Esc 关闭；此时在其中选择不会共享任何画面。
- 会话智能体只接收文本任务指令。

| 语音服务 | 画面去向 |
|---|---|
| 豆包 | 本机中继将 JPEG 帧发送至火山引擎。服务端每秒至多接收 2 帧，丢弃超出的帧。相同画面在采集源持续出帧时每 5 秒刷新 |
| GPT-Live | 浏览器通过 WebRTC 将视频轨道发送至 OpenAI，码率随网络自动调整。服务端对画面抽帧，并将部分画面附在委派请求中，云端委派模型可将画面内容写入任务指令。通话带视频期间，OpenAI 按视频费率计费 |
| Gemini Live Duplex | 浏览器通过 WebRTC 将同样的视频轨道发送至 Google。服务端每秒查看 1 帧，收到画面期间按视频费率计费 |

## 三方

| 角色 | 位置 | 职责 |
|---|---|---|
| 用户 | — | 与语音助手通话；在主区向智能体发消息、审批和回答 |
| 语音助手 | 右侧栏的「语音助手」页 | 调度与播报：把口头任务交给智能体，告知结果 |
| 智能体 | 主区的对话 | 使用会话的模式、模型和工具执行任务 |

| 对智能体的动作 | 用户 | 语音助手 |
|---|---|---|
| 发起任务 | 在输入框发送 | `send_task` |
| 追加要求 | 在输入框发送 | `send_task`，`mode` 为 `add`（默认），并入正在运行的回合 |
| 做完再做 | 在输入框发送 | `send_task`，`mode` 为 `next`，在当前回合结束后另起回合 |
| 取消重派 | 停止后在输入框发送 | `send_task`，`mode` 为 `replace`，停止当前任务，核实后开始新任务 |
| 停止 | 「停止任务」，或输入框的停止 | `stop_task` |
| 查询 | 查看对话 | `task_status`，`detail` 为 `true` 时返回最近结果的全文（至多 4000 字符） |
| 审批、回答 | 在屏幕上处理 | 不支持；提醒用户查看屏幕 |

没有任务运行时，`send_task` 的三种 `mode` 都直接开始新任务。未给出或无法识别的 `mode` 按 `add` 处理。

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
| 做完再做 | 说明做完当前任务再做的事排队等候，任务状态显示「接下来：…」。轮到时主区该消息上方显示「语音助手交办 · 做完再做」 |
| 取消重派 | 说明放弃当前任务、改做别的事。当前任务停止后新任务自动开始，主区该消息上方显示「语音助手取消重派」 |
| 停止任务 | 口头说停，或点击「停止任务」 |

断句、打断与回复由模型在服务端完成。同一时刻只有一个通话。

## 任务

| 环节 | 行为 |
|---|---|
| 结果 | 语音助手交办的任务按交互模式通知。通话外收到的结果在该会话下次接通时同步 |
| 用户发起的任务 | 用户在主区发送的消息及其结果以后台通知告知语音助手，不主动播报；用户问起时回答 |
| 归属 | 按回合判断：语音助手向该回合给过指令即属于语音助手；由用户打字的消息开启的回合属于用户；没有消息开启的回合（如后台任务结束后自动开始的回合）沿用上一个回合。排队的消息在前一个回合结束后各自成为新回合，结果分别告知 |
| 审批或提问 | 在主区处理，通话不受影响。语音助手交办的任务等待回应时，提醒用户查看屏幕 |
| 停止 | 重复取消，直到会话没有运行中的回合、排队的输入和后台任务；经此核实后才显示「已停止」。口头要求的停止由语音助手告知结果，屏幕上点击的停止只在屏幕上确认 |
| 取消重派 | 按「停止」的方式结束当前任务，包括排队的输入和后台任务，已完成的改动保留。核实停止后开始新任务；当前任务有后台任务时，再等待 3 秒。停止期间交办的事同样等到核实后开始。停止未核实或再次要求停止时，新任务不开始 |
| 停止未核实 | 10 秒后任务状态显示「没能停下，任务仍在运行」与「再试一次」 |

任务状态显示在通话控件上方，通话与否都显示：

| 状态 | 含义 |
|---|---|
| 正在做：… | 智能体的回合正在运行；指令之后是最新一步 |
| 等待你在屏幕上回应 | 智能体在等待审批或回答 |
| 接下来：… | 排队的任务，或停止后开始的任务，附在当前状态之后 |
| 正在停止… | 已请求停止，尚未核实 |
| 没能停下，任务仍在运行 | 停止未在时限内核实 |
| 智能体已空闲，N 个后台任务仍在运行 | 回合已结束，它启动的后台任务仍在运行；「停止任务」结束它们 |
| 已完成 / 已停止 / 任务失败 | 最近一次任务的结果，点击「知道了」或下一个任务开始后消失 |

## 语音记录

记录按会话保存，显示在「语音助手」页，样式与主区对话一致：用户的话为右侧气泡，助手的话为正文，操作与任务变化为带色条的紧凑行。

| 条目 | 内容 |
|---|---|
| 我 / 助手 | 双方语音的转写；被打断的回复带标注 |
| 交办 / 追加 / 做完再做 / 取消重派 / 要求停止 | 语音助手对智能体的操作及指令 |
| 用户在主区发送 / 等待在屏幕上回应 / 结果 / 失败 / 已停止 / 没能停下 | 语音助手收到的任务变化 |
| 通话开始 / 通话结束 | 通话的起止时间；接通时带上的记录条数 |

- 操作与任务变化条目右侧的箭头把主区滚动到对应的消息：追加条目指向它追加的那条消息，交办、做完再做和取消重派条目指向各自的消息，其余指向开始该任务的消息。消息由语音助手发出且已在主区渲染时有效。
- 主区的「语音助手交办」「语音助手交办 · 做完再做」「语音助手取消重派」与「语音助手追加」标记打开「语音助手」页并定位到对应的条目。
- 指令与任务结果显示为去掉 Markdown 符号的纯文本，至多三行；完整内容在主区对话中。
- 「清空记录」删除该会话的记录与语音助手对该会话的记忆。

## 记忆

接通时，该会话最近的记录（至多 60 条、8000 字符）按原顺序交给语音模型，模型不对其作答。双方说的话保持各自的角色，操作与任务变化以工作区通知的形式给出。通话中断线重连沿用服务端的续连句柄，不重新交出记录。记忆按会话隔离。

记忆适用于豆包、Gemini、千问和 OpenAI，可在设置中关闭。GPT Realtime 的通话中，操作与任务变化作为系统消息给出，GPT-Live 的通话中作为开发者消息给出，与用户说的话分开。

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
| 麦克风音频 | 豆包、千问音频经本机服务分别转发至火山引擎、百炼。Gemini 和 OpenAI 由浏览器直连 |
| 模型语音与转写 | 豆包和千问回复经本机服务返回浏览器。Gemini 和 OpenAI 直接返回浏览器 |
| 密钥 | 由 `dsh` 凭证服务解析，只在本机服务进程内使用；Gemini Live 使用短期令牌，本机服务携带密钥完成火山引擎、百炼 WebSocket 握手，以及 OpenAI 和 Gemini Live Duplex 的 WebRTC SDP 交换 |
| 语音记录 | 保存在本机 `$DSH_HOME/livechat/transcripts/`；音频不落盘 |
| 任务指令 | 由语音模型根据通话内容拟定，发送到会话智能体所用的模型 |
| 任务状态与结果 | 通话期间以文本发送到所选语音服务：指令、用户在主区发送的消息、最新一步，以及智能体的最终回复（至多 1500 字符，用户追问详情时至多 4000 字符） |
| 记忆 | 每次接通时，最近的语音记录以文本再次发送到所选语音服务 |

## 操作电脑（试用）

在 macOS 14 及以上，设置中开启「操作电脑」后，GPT-Live 可以操作用户的屏幕。云端委派模型以目标调用 `use_computer`，或调用 `stop_computer`；宿主随后用 `gpt-6.1-terra` 循环执行：截图、给出下一组动作、执行、再截图。

| 主题 | 行为 |
|---|---|
| 权限 | 「屏幕录制」和「辅助功能」，首次操作时请求。macOS 列出的是启动宿主的应用，授权后需重启该应用 |
| 屏幕 | 任务开始时指针所在的显示器，最长边缩放到 1600 像素 |
| 数据 | 该显示器的截图和目标经 Responses WebSocket 发送至 OpenAI，使用 `store: false`。插件不保存截图 |
| 确认 | 名称涉及发送、发布、删除、付款或安装的按钮、菜单项和链接，无论点击、回车还是空格触发，都等待用户口头同意。Command 或 Control 加回车或删除键、多行文本框中的回车同样需要同意 |
| 用户操作 | 用户移动鼠标或打字时暂停，停手 1 秒后继续 |
| 停止 | 按 Esc、点击「停止操作」、口头要求或挂断 |
| 限制 | 同时只运行一个任务，最多 60 轮或 10 分钟 |
| 费用 | `gpt-6.1-terra` 的 Fast 模式，不思考，按 token 计费 |

应用未向 macOS 提供控件名称时，插件无法识别需要确认的按钮，只依靠对模型的指令。密码、付款信息和验证码由用户自行输入。

## 设置

「设置 → 语音助手」。保存后下次通话生效。

| 项目 | 内容 |
|---|---|
| 语音服务 | Google Gemini Live（默认）、Google Gemini Live Duplex、豆包 SeedRealtime、阿里云百炼 Qwen-Omni-Realtime、阿里云百炼 Qwen-Audio-Live、OpenAI GPT Realtime 或 OpenAI GPT-Live |
| 交互模式 | 豆包默认「原生全双工」，可切换为「回合制」。GPT-Live、Gemini Live Duplex 和 Qwen-Audio-Live 固定为「原生全双工」。Gemini Live、Qwen-Omni 和 GPT Realtime 固定为「回合制」。切换服务保留豆包的选择 |
| 服务密钥 | 所选语音服务的凭证配置状态。在此输入 Google Gemini、豆包语音、百炼或 OpenAI 的 API Key 并点击「保存」即可写入宿主凭证，留空沿用当前密钥。Gemini 密钥写入 `apiKeyEnv` 的首个引用；两个 Gemini 服务共用密钥，两个百炼服务、两个 OpenAI 服务同样共用 |
| 百炼业务空间与地域 | 两个百炼服务共用。填写业务空间 ID，选择对应地域（北京或新加坡）。使用该业务空间的 API Key。宿主也支持按凭证引用从环境变量读取密钥 |
| 模型 | Gemini 模型代号默认 `gemini-live-1`，已保存的 `gemini-4-live` 由它取代，Gemini Live Duplex 使用 `gemini-live-duplex-1`，豆包使用 `Doubao-Seed-Realtime-1.0`，Qwen-Omni 使用 `qwen3.8-omni-flash-realtime`，Qwen-Audio-Live 使用 `qwen-audio-3.1-live`，OpenAI Realtime 模型默认 `gpt-realtime-2.1`，GPT-Live 使用 `gpt-live-1.2` |
| 云端委派模型 | 接收委派请求并调用任务函数的模型。GPT-Live 可选 `gpt-6-luna`（默认）、`gpt-6-sol` 或 `gpt-6.3-astra`，Qwen-Audio-Live 可选 `qwen3.8-flash`（默认）或 `qwen4-max` |
| 音色 | 按服务保存，Gemini Live 默认 `Kore`，Gemini Live Duplex 默认 `Fola`，豆包默认 `zh_female_vv_jupiter_bigtts`，Qwen-Omni 默认 `longanlingxin`，Qwen-Audio-Live 默认 `zhixia`，GPT Realtime 和 GPT-Live 默认 `marin`。GPT-Live 的普通话音色为 `bailin`、`tanyang` |
| 屏幕共享帧率 | 每秒采集和发送的最高帧数。GPT-Live 可选 1 至 30，默认 2，帧率越高占用的上行带宽越多，电脑性能不足时可能达不到所选的高帧率。豆包固定为 2，Gemini Live Duplex 固定为 1，由服务规定。不支持屏幕共享的服务不显示此项 |
| 操作电脑 | 仅限 macOS 上的 GPT-Live，默认关闭。允许助手操作这台电脑，见[操作电脑](#操作电脑试用) |
| 附加指令 | 追加在内置系统指令之后的文本 |
| 记忆 | 接通时带上之前的记录，默认开启 |

Qwen-Omni 通过本机 WebSocket 中继，以 WSS（TLS/TCP）连接百炼。音频采用单声道 PCM，输入 16 kHz，输出 24 kHz。服务端按语义检测轮次（`semantic_vad`），附和声和背景音不打断回复。[百炼 WebSocket 接入说明](https://help.aliyun.com/zh/model-studio/omni-realtime-websocket-access)

Qwen-Audio-Live 的音频与事件通过本机 WebSocket 中继，以 WSS（TLS/TCP）连接百炼。音频采用单声道 PCM，输入 16 kHz，输出 24 kHz。服务端持续发送音频，浏览器略去两段话之间的静音。语音模型 `qwen-audio-4.0-realtime-preview` 边听边说，把请求委派给云端委派模型，由它调用 `send_task`、`stop_task` 或 `task_status`。语音按会话秒数计费，委派模型按 token 计费。仅支持语音，不支持屏幕共享。[Qwen-Audio-Live 接入说明](https://help.aliyun.com/zh/model-studio/qwen-audio-live)

OpenAI GPT Realtime 使用 WebRTC 双向音频轨道，服务端检测语音起止；语音模型直接调用 `send_task`、`stop_task`、`task_status`。

OpenAI GPT-Live 使用 WebRTC 和 [Responses 委派](https://developers.openai.com/api/docs/guides/live-delegation)。语音模型边听边说，不带函数：它委派请求，云端委派模型读取对话并调用 `send_task`、`stop_task` 或 `task_status`，浏览器交回结果，再由语音模型说出来。语音模型按分钟计费，委派模型按 token 计费。

Gemini Live Duplex 使用 WebRTC 和 [Live Interactions API](https://ai.google.dev/gemini-api/docs/live-api/live-interactions)。语音模型边听边说，由服务内置的推理模型调用 `send_task`、`stop_task` 和 `task_status`。模型主要针对英语优化。通话按分钟计费，推理按 token 计费。使用免费档时，Google 将内容用于改进产品，每天可发起 5 次通话。

设置保存在 `$DSH_HOME/livechat/settings.json`。

## 配置

插件条目的 `config` 字段。带「初始」的字段在设置文件不含该项时生效，之后以设置页为准。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `provider` | `gemini` | 初始语音服务，取 `gemini`、`geminiduplex`、`doubao`、`qwen`、`qwenlive`、`gpt` 或 `gptlive` |
| `doubaoApiKeyEnv` | `VOLCENGINE_SPEECH_API_KEY` | 豆包语音密钥的凭证引用 |
| `doubaoMode` | `duplex` | 豆包初始交互模式，`duplex` 为原生全双工，`turn` 为回合制 |
| `doubaoVoice` | `zh_female_vv_jupiter_bigtts` | 初始豆包音色 |
| `qwenApiKeyEnv` | `DASHSCOPE_API_KEY` | 百炼密钥的凭证引用 |
| `qwenWorkspace` | 空 | 初始百炼业务空间 ID，选择任一百炼服务时必填 |
| `qwenRegion` | `cn-beijing` | 初始百炼地域，取 `cn-beijing` 或 `ap-southeast-1` |
| `qwenVoice` | `longanlingxin` | 初始 Qwen-Omni 音色 |
| `qwenLiveBackend` | `qwen3.8-flash` | 初始 Qwen-Audio-Live 云端委派模型 |
| `qwenLiveVoice` | `zhixia` | 初始 Qwen-Audio-Live 音色 |
| `openaiApiKeyEnv` | `OPENAI_API_KEY` | OpenAI 密钥的凭证引用 |
| `openaiBaseURL` | `https://api.openai.com` | OpenAI 接口根地址 |
| `gptModel` | `gpt-realtime-2.1` | 初始 OpenAI Realtime 模型 |
| `gptVoice` | `marin` | 初始 OpenAI Realtime 音色 |
| `gptLiveBackend` | `gpt-6-luna` | 初始 GPT-Live 云端委派模型 |
| `gptLiveVoice` | `marin` | 初始 GPT-Live 音色 |
| `gptLiveFrameRate` | `2` | 初始 GPT-Live 屏幕共享帧率，取 1 至 30 的整数 |
| `gptLiveComputer` | `false` | 初始是否允许 GPT-Live 操作这台电脑 |
| `apiKeyEnv` | `GOOGLE_API_KEY`，其次 `GEMINI_API_KEY` | Gemini 密钥的凭证引用 |
| `baseURL` | `https://generativelanguage.googleapis.com` | Gemini 接口根地址 |
| `dataDir` | `$DSH_HOME/livechat` | 设置与语音记录所在目录 |
| `model` | `gemini-live-1` | 初始 Gemini 模型 |
| `voice` | `Kore` | 初始 Gemini 音色 |
| `geminiDuplexVoice` | `Fola` | 初始 Gemini Live Duplex 音色 |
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
| `PUT /api/dsh-livechat/doubao/key` | `{ key }` | 写入 `doubaoApiKeyEnv` 对应的凭证后返回 `{ ok }` |
| `WS /api/dsh-livechat/screen/socket` | 本机已认证 WebSocket | 桌面客户端的系统选择器，选定后每条二进制消息含一帧 JPEG。断开即停止 |
| `WS /api/dsh-livechat/computer/socket` | 同源 WebSocket 升级，消息为 `{ text, approval? }`，首条为目标 | 一次电脑操作的事件 `{ type, text, action? }`。断开即停止 |
| `WS /api/dsh-livechat/doubao/socket` | 同源 WebSocket 升级 | 豆包双向语音、画面与会话事件 |
| `PUT /api/dsh-livechat/gemini/key` | `{ key }` | 写入 `apiKeyEnv` 的首个引用后返回 `{ ok }` |
| `PUT /api/dsh-livechat/qwen/key` | `{ key }` | 写入 `qwenApiKeyEnv` 指定的凭证后返回 `{ ok }` |
| `WS /api/dsh-livechat/qwen/socket` | 同源 WebSocket 升级 | 百炼双向音频与会话事件 |
| `WS /api/dsh-livechat/qwen-live/socket` | 同源 WebSocket 升级，首帧 `{ type: 'call', memory }` | Qwen-Audio-Live 双向音频与会话事件 |
| `PUT /api/dsh-livechat/gpt/key` | `{ key }` | 写入 `openaiApiKeyEnv` 指定的凭证后返回 `{ ok }` |
| `POST /api/dsh-livechat/gpt/sdp` | `{ sdp }`（Offer） | `{ ok, sdp }`（Answer；会话配置随请求交给 OpenAI） |
| `POST /api/dsh-livechat/gpt-live/sdp` | `{ sdp, memory? }`（Offer；`memory` 为 `{ role, text }` 列表，`role` 为 `user`、`model` 或 `note`，至多 100 条、12000 字） | `{ ok, sdp }`（Answer；会话配置和记忆随请求交给 OpenAI） |
| `POST /api/dsh-livechat/gemini-duplex/sdp` | `{ sdp, memory?, call? }`（Offer；`memory` 同上，`call` 为进行中会话的名称） | `{ ok, sdp, call }`（Answer 和会话名称） |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`：带短期令牌的 WebSocket 地址与首条消息 |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`，至多 200 条 | `{ ok, entries: [] }` |
| `GET /api/dsh-livechat/work?session=<id>&after=<seq>&wait=<ms>` | — | `{ ok, work, events }`：任务状态与 `seq` 之后的事件；没有新事件时至多等待 `wait` 毫秒（上限 25000） |
| `POST /api/dsh-livechat/work` | `{ session, action, instruction?, by? }`，`action` 取 `add`、`next`、`replace` 或 `stop`，`by` 取 `voice`（默认）或 `screen` | `{ ok, work, events: [], outcome }` |

- `settings` 为 `{ provider, model, voice, qwenWorkspace, qwenRegion, qwenVoice, qwenLiveBackend, qwenLiveVoice, doubaoMode, doubaoVoice, gptModel, gptVoice, gptLiveBackend, gptLiveVoice, gptLiveFrameRate, gptLiveComputer, geminiDuplexVoice, instructions, restoreMemory }`。
- 记录条目按 `kind` 区分：缺省为语音 `{ role, text, time, interrupted? }`；`action` 为 `{ id, action, text, time, request? }`；`notice` 为 `{ id, event, text, time, request? }`；`call` 为 `{ event, time, restored? }`。`action` 条目的 `action` 取 `start`、`add`、`next`、`replace` 或 `stop`。`request` 是对应对话消息的请求标识，`add` 与 `notice` 取开始该任务的消息。
- `work` 为 `{ phase, origin, instruction, progress, result?, jobs, next?, seq }`，`next` 是等候的指令，`phase` 取 `idle`、`running`、`waiting`、`stopping`、`stuck`，`origin` 取 `voice` 或 `screen`。事件为 `{ seq, kind, time, text?, speak?, entry? }`；`speak` 表示语音助手向用户播报，`entry` 是该事件写入语音记录的条目。`outcome` 取 `started`、`merged`、`queued`、`replacing`、`none`、`stopping`、`stuck`。
- 语音助手交给会话的输入，请求标识以 `dsh-livechat:` 开头；做完再做与取消重派的消息以 `dsh-livechat:next:`、`dsh-livechat:replace:` 开头，主区的标记据此显示。
- 失败响应为 `{ ok: false, code, error }`：`unconfigured`（503）、`invalid`（4xx）、`upstream`（502）、`unreachable`（502）。

## 边界

- 并入正在运行的回合的要求，发给智能体的文本以 `[voice assistant] ` 开头，主区把这段开头显示为「语音助手追加」标记。
- 语音服务有时停止处理一条连接而不关闭它。用户说完话 6 秒内服务端没有任何反应时，通话改用新连接续接同一会话，并补发这段话（至多 15 秒）；两次这样的恢复至少间隔 30 秒。适用于 Gemini Live。
- 原生全双工下，豆包和 GPT-Live 在用户或助手说话期间也接收任务进度与结果，自主判断接话时机。结果可随时追问，插件不强制插播。
- Gemini Live Duplex 在通话中不接收文本。任务结束和等待审批只在屏幕上显示；用户问起时，模型通过 `task_status` 获取并说出结果，通话会同步更新该函数说明中的状态。服务端有时跳过函数调用，任务状态以屏幕显示为准。
- 回合制下，一轮交流结束且回复播放完毕后同步任务通知，双方安静时播报结果。两种模式都允许语音打断，屏幕共享独立控制。
- 审批与回答在屏幕上进行，不支持语音批准。
- 「做完再做」在当前回合结束后开始，不等待该回合启动的后台任务。
- 停止经核实后 3 秒内自行开始的回合会被取消：被结束的后台任务的完成通知会开启这样的回合。
- 任务状态由主机进程跟踪，自该会话的「语音助手」页在本次运行中首次打开起；此前结束的任务不进入语音记录。
- 尚未发送过消息的新会话可以打开语音助手；`dsh` 复用空白会话时，该会话的语音记录随之保留，可用「清空记录」删除。
- 两个百炼服务按时间顺序载入标明发言方的历史记录。Qwen-Omni 的工作区当前任务状态单独更新，历史记录在本次通话中保留。
- OpenAI 的通话先使用服务端给出的全部候选地址；6 秒内未连通时改用其中的 TCP 候选重新连接，此后这个浏览器的通话直接使用 TCP 候选。
- GPT-Live、Gemini Live Duplex 和 Qwen-Audio-Live 不提供轮次信息：停顿 1.5 秒后，记录中的一段话结束；被打断的回答不作标记。密钥无权使用所选委派模型时，通话结束并显示原因。
- GPT Realtime 的单次通话至多 60 分钟；到期或连接中断后通话结束，再次拨打即建立新的模型会话，并按「记忆」带上之前的记录。
- 豆包和 OpenAI 的用户语音转写晚于模型开口时，模型的话在记录中等待转写到达，至多 3 秒，Qwen-Audio-Live 至多 1 秒。
- 服务端会不定期将 Gemini Live Duplex 的通话迁移到新连接，通话在同一会话中继续。
- Gemini Live 短期令牌有效 30 分钟；连接到期或中断时以续连句柄恢复同一通话，至多重试 3 次。千问连接中断后通话结束，再次拨打即建立新的模型会话。
- 回声消除由浏览器提供；外放时模型可能把自己的声音当作打断。
- 豆包和百炼的 WebSocket 中继使用桌面宿主提供的连接地址。浏览器版使用当前页面的同源地址。
- 桌面应用内首次通话时，macOS 提示授予应用麦克风权限。

## 开发

| 组件 | 源码 | 构建要求 |
|---|---|---|
| `lib/dsh-screen-win32-x64.exe` | `native/capture.cpp` | Windows，Visual Studio 2022 C++ x64 工具和含 C++/WinRT 的 Windows SDK |
| `lib/dsh-screen-darwin` | `native/capture.m`、`native/control.m` | macOS，Xcode 命令行工具 |

在仓库根目录运行 `pnpm run build:native`，将当前平台的组件编译到 `native/bin` 并自检，该目录不入库。独立包与 Toolkit 的构建复制其中已有的组件，并列出缺少的组件。缺少对应组件的客户端显示采集不可用。预览包和正式包含两个组件。`--self-test` 使用合成画面，向标准输出写入 4 字节小端长度与 JPEG。

```sh
pnpm --filter @onenightcarnival/dsh-livechat run build
pnpm --filter @onenightcarnival/dsh-livechat run typecheck
pnpm --filter @onenightcarnival/dsh-livechat run test
```

麦克风采集与 PCM 播放取自 [`dsh-voice`](../voice/README.zh.md) 的源码，构建时编入本包。需要 Node.js 24.22.3 或更高版本与 pnpm 11。
