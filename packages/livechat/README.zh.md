# dsh-livechat

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的实时对话插件：一种会话模式，与 Gemini Live 或 Qwen-Omni-Realtime 进行全双工语音通话。入口：新会话的模式选择器中的「实时对话」；选项在「设置 → 实时对话」。

## 功能

| 操作 | 行为 |
|---|---|
| 进入 | 在新会话的模式选择器中选择「实时对话」。该会话的输入区变为通话控件 |
| 开始通话 | 浏览器请求麦克风权限，连接所选语音服务。麦克风音频持续发送，模型的语音回复边到边播 |
| 打断 | 通话中开口，模型立即停止回复；被打断的回复在记录中标注「已打断」 |
| 静音 | 停止发送麦克风音频，通话保持 |
| 挂断 | 结束通话，释放麦克风与扬声器。切换到其他会话同样结束通话 |
| 通话记录 | 双方语音的转写按会话显示在控件上方，并保存；「清空记录」删除该会话的记录 |
| 退出 | 新建会话即离开实时对话 |

断句、打断与回复由模型在服务端完成。同一时刻只有一个通话。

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
| 麦克风音频 | 通话期间由浏览器直接发送到所选语音服务 |
| 模型语音与转写 | 由所选语音服务直接返回浏览器 |
| 密钥 | 由 `dsh` 凭证服务解析，只在本机服务进程内使用；Gemini 使用短期令牌，本机服务携带百炼密钥完成 WebRTC SDP 交换 |
| 通话记录 | 转写文本保存在本机 `$DSH_HOME/livechat/transcripts/`；音频不落盘 |

## 设置

「设置 → 实时对话」。保存后下次通话生效。

| 项目 | 内容 |
|---|---|
| 语音服务 | Google Gemini Live（默认）或阿里云百炼 |
| 服务密钥 | 所选语音服务的凭证配置状态。在此输入百炼 API Key 并点击「保存」即可写入宿主凭证，留空沿用当前密钥。Gemini 密钥在 `dsh` 的 Google 供应商处填写 |
| 百炼业务空间与地域 | 使用千问时填写业务空间 ID，选择对应地域（北京或新加坡）。使用该业务空间的 API Key。宿主也支持按凭证引用从环境变量读取密钥 |
| 模型 | Gemini 模型代号默认 `gemini-4-live`，百炼使用 `qwen3.8-omni-flash-realtime` |
| 音色 | 按服务保存，Gemini 默认 `Kore`，百炼默认 `longanlingxin` |
| 附加指令 | 追加在内置系统指令之后的文本 |

千问使用 WebRTC 双向音频轨道，服务端检测语音起止。[百炼 WebRTC 接入说明](https://help.aliyun.com/zh/model-studio/omni-realtime-webrtc-access)

设置保存在 `$DSH_HOME/livechat/settings.json`。

## 配置

插件条目的 `config` 字段。带「初始」的字段在设置文件不含该项时生效，之后以设置页为准。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `provider` | `gemini` | 初始语音服务，取 `gemini` 或 `qwen` |
| `qwenApiKeyEnv` | `DASHSCOPE_API_KEY` | 百炼密钥的凭证引用 |
| `qwenWorkspace` | 空 | 初始百炼业务空间 ID，选择千问时必填 |
| `qwenRegion` | `cn-beijing` | 初始百炼地域，取 `cn-beijing` 或 `ap-southeast-1` |
| `qwenVoice` | `longanlingxin` | 初始千问音色 |
| `apiKeyEnv` | `GOOGLE_API_KEY`，其次 `GEMINI_API_KEY` | Gemini 密钥的凭证引用 |
| `baseURL` | `https://generativelanguage.googleapis.com` | Gemini 接口根地址 |
| `dataDir` | `$DSH_HOME/livechat` | 设置、模式名称与通话记录所在目录 |
| `model` | `gemini-4-live` | 初始 Gemini 模型 |
| `voice` | `Kore` | 初始 Gemini 音色 |
| `instructions` | 空 | 初始附加指令 |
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
| `GET /api/dsh-livechat/status` | — | `{ ok, configured, credentials, providers, settings }` |
| `GET` / `PUT /api/dsh-livechat/settings` | `PUT`：设置字段的子集 | `{ ok, settings }` |
| `PUT /api/dsh-livechat/qwen/key` | `{ key }` | 写入 `qwenApiKeyEnv` 指定的凭证后返回 `{ ok }` |
| `POST /api/dsh-livechat/qwen/sdp` | `{ sdp }`（Offer） | `{ ok, sdp, setup }`（Answer 与千问会话配置） |
| `POST /api/dsh-livechat/token` | — | `{ ok, url, setup, expiresAt }`：带短期令牌的 WebSocket 地址与首条消息 |
| `PUT /api/dsh-livechat/preset` | `{ name, description }` | `{ ok }`：模式在选择器中的名称与说明 |
| `GET` / `DELETE /api/dsh-livechat/transcript?session=<id>` | — | `{ ok, entries }` |
| `POST /api/dsh-livechat/transcript` | `{ session, entries }`，至多 200 条 | `{ ok, entries: [] }` |

`settings` 为 `{ provider, model, voice, qwenWorkspace, qwenRegion, qwenVoice, instructions }`；记录条目为 `{ role, text, time, interrupted? }`。失败响应为 `{ ok: false, code, error }`：`unconfigured`（503）、`invalid`（4xx）、`upstream`（502）、`unreachable`（502）。

## 边界

- 通话收发麦克风音频与语音回复，转写单独保存在通话记录中。
- 新建会话时，宿主可复用空白会话并切回默认模式。再次选择「实时对话」可查看该会话的通话记录。
- 模式名称随界面语言登记；切换界面语言后，名称在模式选择器下次读取名单时更新。
- Gemini 短期令牌有效 30 分钟；连接到期或中断时以续连句柄恢复同一通话，至多重试 3 次。千问连接中断后通话结束，再次拨打即建立新的模型会话。
- 回声消除由浏览器提供；外放时模型可能把自己的声音当作打断。
- 桌面应用内首次通话时，macOS 提示授予应用麦克风权限。

## 开发

```sh
pnpm --filter @onenightcarnival/dsh-livechat run build
pnpm --filter @onenightcarnival/dsh-livechat run typecheck
pnpm --filter @onenightcarnival/dsh-livechat run test
```

麦克风采集与 PCM 播放取自 [`dsh-voice`](../voice/README.zh.md) 的源码，构建时编入本包。需要 Node.js 24 与 pnpm 11。
