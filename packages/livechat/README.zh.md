# dsh-livechat

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的实时对话插件：一种会话模式，与 Gemini Live 进行全双工语音通话。入口：新会话的模式选择器中的「实时对话」；选项在「设置 → 实时对话」。

## 功能

| 操作 | 行为 |
|---|---|
| 进入 | 在新会话的模式选择器中选择「实时对话」。该会话的输入区变为通话控件 |
| 开始通话 | 浏览器请求麦克风权限，连接 Gemini Live。麦克风音频持续发送，模型的语音回复边到边播 |
| 打断 | 通话中开口，模型立即停止回复；被打断的回复在记录中标注「已打断」 |
| 静音 | 停止发送麦克风音频，通话保持 |
| 挂断 | 结束通话，释放麦克风与扬声器。切换到其他会话同样结束通话 |
| 交办任务 | 需要操作工作区时，模型把任务交给本会话的智能体：任务作为一条用户消息进入会话，智能体的过程与结果显示在对话区，完成后模型口头概述结果。通话控件显示进行中的任务与「取消任务」 |
| 通话记录 | 双方语音的转写按会话显示在控件上方，并保存；「清空记录」删除该会话的记录 |
| 退出 | 新建会话即离开实时对话 |

断句、打断与回复由模型在服务端完成。同一时刻只有一个通话，一个会话同一时刻只有一个任务。

## 任务

| 项目 | 行为 |
|---|---|
| 智能体 | 实时对话模式的智能体取 `toolsPreset`（默认标准模式）的工具、提示词与技能 |
| 模型 | 「任务模型」指定时，任务开始前在本会话的智能体上选用该模型；不改变新会话的默认模型 |
| 进度与取消 | 用户询问进度或要求停止时，模型查询或取消当前任务；控件上的「取消任务」同样取消 |
| 审批与提问 | 智能体请求审批或提问时，输入区显示该请求，通话保持；应答后恢复通话控件 |
| 结果 | 任务回合最后一段助手文本，至多 6000 字符，在模型空闲时交给它 |
| 挂断 | 挂断不取消任务；任务在会话中继续，结果不再口述 |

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
| 麦克风音频 | 通话期间由浏览器直接发送到 Gemini Live |
| 模型语音与转写 | 由 Gemini Live 直接返回浏览器 |
| 密钥 | 由 `dsh` 凭证服务解析，只在本机服务进程内使用；浏览器使用本机服务签发的短期令牌 |
| 通话记录 | 转写文本保存在本机 `$DSH_HOME/livechat/transcripts/`；音频不落盘 |

## 设置

「设置 → 实时对话」。保存后下次通话生效。

| 项目 | 内容 |
|---|---|
| 服务密钥 | 只读：凭证引用是否已配置。密钥在 `dsh` 的 Google 供应商处填写 |
| 模型 | Live 模型代号，默认 `gemini-4-live` |
| 音色 | 预置音色名称，默认 `Kore` |
| 附加指令 | 追加在内置系统指令之后的文本 |
| 任务模型 | 任务使用的模型：会话默认模型，或已配置供应商中的一个模型 |

设置保存在 `$DSH_HOME/livechat/settings.json`。

## 配置

插件条目的 `config` 字段。带「初始」的字段在设置文件不含该项时生效，之后以设置页为准。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `apiKeyEnv` | `GOOGLE_API_KEY`，其次 `GEMINI_API_KEY` | 密钥的凭证引用 |
| `baseURL` | `https://generativelanguage.googleapis.com` | 服务接口根地址 |
| `dataDir` | `$DSH_HOME/livechat` | 设置、模式名称与通话记录所在目录 |
| `model` | `gemini-4-live` | 初始模型 |
| `voice` | `Kore` | 初始音色 |
| `instructions` | 空 | 初始附加指令 |
| `toolsPreset` | `standard` | 实时对话智能体取用其插件行的模式；`false` 关闭任务 |
| `taskProvider` / `taskModel` | 空 | 初始任务模型的供应商路由与模型；空表示会话默认模型 |
| `presetName` | 跟随界面语言 | 模式选择器中的固定名称 |
| `presetOrder` | `5` | 模式选择器中的位置 |

```yaml
- id: livechat
  config:
    voice: Puck
```

## 接口

本机路由，仅接受回环地址上带浏览器会话的同源请求。

| 路由 | 请求 | 响应 |
|---|---|---|
| `GET /api/dsh-livechat/status` | — | `{ ok, configured, credentials, tasks, settings }` |
| `GET` / `PUT /api/dsh-livechat/settings` | `PUT`：设置字段的子集 | `{ ok, settings }` |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`：带短期令牌的 WebSocket 地址与首条消息 |
| `GET /api/dsh-livechat/models` | — | `{ ok, default, groups }`：可用于任务的已配置模型 |
| `POST /api/dsh-livechat/task` | `{ session, instruction }` | `{ ok, task }`；会话已有任务时 409 |
| `GET /api/dsh-livechat/task?id=<id>&wait=<ms>` | — | `{ ok, task }`；任务运行期间至多保持 25 秒 |
| `DELETE /api/dsh-livechat/task?id=<id>` | — | `{ ok, task }`：取消该任务的回合 |
| `PUT /api/dsh-livechat/preset` | `{ name, description }` | `{ ok }`：模式在选择器中的名称与说明 |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`，至多 200 条 | `{ ok, entries: [] }` |

`settings` 为 `{ model, voice, instructions, taskProvider, taskModel }`；记录条目为 `{ role, text, time, interrupted? }`；`task` 为 `{ id, session, instruction, state, output, error?, startedAt, endedAt? }`，`state` 取 `running` / `done` / `failed` / `cancelled`。失败响应为 `{ ok: false, code, error }`：`unconfigured`（503）、`invalid`（4xx）、`upstream`（502）、`unreachable`（502）。

## 边界

- 通话只有语音：不发送摄像头或屏幕画面。实时模型自身不调用 `dsh` 的工具，只把任务交给会话的智能体。
- 语音转写不属于会话历史；交办的任务与智能体的答复属于会话历史。没有任务的实时对话会话是空白会话：新建会话沿用同一个空白会话并切回默认模式，原转写在再次选择「实时对话」时显示。
- `toolsPreset` 的插件行取自模式名单中该模式的登记；名单不含该模式时任务关闭，`status.tasks` 为 `false`。
- 模型撤回的函数调用与重连前收到的函数调用，其任务结果以文本输入交给模型。
- 模式名称随界面语言登记；切换界面语言后，名称在模式选择器下次读取名单时更新。
- 短期令牌有效 30 分钟；连接到期或中断时以续连句柄恢复同一通话，至多重试 3 次。
- 回声消除由浏览器提供；外放时模型可能把自己的声音当作打断。
- 桌面应用内首次通话时，macOS 提示授予应用麦克风权限。

## 开发

```sh
pnpm --filter @onenightcarnival/dsh-livechat run build
pnpm --filter @onenightcarnival/dsh-livechat run typecheck
pnpm --filter @onenightcarnival/dsh-livechat run test
```

麦克风采集与 PCM 播放取自 [`dsh-voice`](../voice/README.zh.md) 的源码，构建时编入本包。需要 Node.js 24 与 pnpm 11。
