# dsh-voice

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的语音模式插件。入口：会话输入框右侧的语音按钮；选项在「设置 → 语音」。开启后，说出的话成为会话的下一条消息，回复逐句朗读，说话即可打断。

## 功能

| 操作 | 行为 |
|---|---|
| 开启 | 点击语音按钮。浏览器请求麦克风权限；按钮旁显示当前状态 |
| 说话 | 检测到语音开始录音，停顿达到设定时长（默认 0.7 秒）后结束；录音送语音服务转写，转写文本作为一条用户消息发送到当前会话 |
| 朗读 | 回复的正文按句合成并顺序播放。代码块、链接地址与 Markdown 标记不朗读；思考内容与工具调用不朗读 |
| 打断 | 朗读或生成期间开口，播放立即停止；转写得到文本后取消正在运行的回合，并把该文本作为下一条消息发送 |
| 关闭 | 再次点击按钮，或切换到其他会话。麦克风与扬声器随即释放 |

语音模式同一时刻绑定一个会话。负责回复与工具调用的模型是该会话当前选用的模型。

## 状态

| 状态 | 含义 |
|---|---|
| 请说话 | 等待语音 |
| 正在听… | 正在录音 |
| 正在识别… | 录音已送转写 |
| 正在思考… | 回合运行中，尚无朗读 |
| 正在回答 · 说话即可打断 | 正在朗读 |

转写、朗读或发送失败时，按钮旁显示失败原因，语音模式保持开启。语音服务密钥未配置或麦克风不可用时，语音模式关闭并显示原因。

## 数据流向

| 数据 | 去向 |
|---|---|
| 麦克风录音 | 仅在检测到语音的片段发送：浏览器 → 本机 `dsh` 服务 → 语音服务的转写接口 |
| 回复正文 | 逐句发送到语音服务的合成接口 |
| 密钥 | 由 `dsh` 凭证服务解析，只在本机服务进程内使用，不下发到浏览器 |

录音与合成音频不落盘。

## 设置

「设置 → 语音」。更改即保存，对之后的识别与合成立即生效，无需重启。

| 项目 | 内容 |
|---|---|
| 服务密钥 | 只读：凭证引用是否已配置。密钥在 `dsh` 的 OpenRouter 供应商处填写 |
| 识别模型 | 语音服务提供的转写模型 |
| 合成模型 | 语音服务提供的合成模型；所选模型不含当前音色时，音色改为该模型的第一个 |
| 音色 | 所选合成模型的音色；「试听」以当前模型与音色朗读一句示例 |
| 识别语言 | 自动识别、中文、英语 |
| 停顿判定 | 0.5 / 0.7 / 1 / 1.5 秒：停顿达到该时长即视为说完；下次开启语音模式时生效 |

设置保存在 `$DSH_HOME/voice/settings.json`。模型与音色列表取自语音服务，缓存十分钟；列表不可用时保留当前取值。

## 配置

插件条目的 `config` 字段。带「初始」的字段在设置文件不含该项时生效，之后以设置页为准。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `apiKeyEnv` | `OPENROUTER_API_KEY` | 语音服务密钥的凭证引用；与 `dsh` 的 OpenRouter 供应商共用同一引用 |
| `baseURL` | `https://openrouter.ai/api/v1` | 语音服务接口根地址 |
| `dataDir` | `$DSH_HOME/voice` | `settings.json` 所在目录 |
| `transcriptionModel` | `qwen/qwen3-asr-1.7b` | 初始转写模型 |
| `speechModel` | `bytedance-seed/seed-tts-3-0` | 初始合成模型 |
| `voice` | `multi_female_wenrouzhishijieshuonv_v3_uranus_bigtts` | 初始音色 |
| `language` | 空 | 初始转写语言提示（ISO 639-1）；空表示由模型识别 |
| `endSilenceMs` | `700` | 初始停顿判定时长，毫秒，300 – 2000 |

```yaml
- id: voice
  config:
    apiKeyEnv: OPENROUTER_API_KEY
    language: zh
```

## 接口

本机路由，仅接受回环地址上带浏览器会话的同源请求。

| 路由 | 请求 | 响应 |
|---|---|---|
| `GET /api/dsh-voice/status` | — | `{ ok, configured, credential, settings }` |
| `GET /api/dsh-voice/settings` | — | `{ ok, settings }` |
| `PUT /api/dsh-voice/settings` | 设置字段的子集 | `{ ok, settings }`；省略的字段保持不变 |
| `GET /api/dsh-voice/models` | — | `{ ok, transcription: [{ id, name }], speech: [{ id, name, voices }] }` |
| `POST /api/dsh-voice/transcribe` | WAV 文件字节，至多 4 MiB | `{ ok, text }` |
| `POST /api/dsh-voice/speak` | `{ text, speechModel?, voice? }`，`text` 为 1 – 2000 字符；后两项仅覆盖本次请求 | 16 位单声道 PCM 流；采样率在响应头 `x-dsh-voice-sample-rate` |

`settings` 为 `{ transcriptionModel, speechModel, voice, language, endSilenceMs }`。

失败响应为 `{ ok: false, code, error }`：`unconfigured`（密钥未配置，503）、`invalid`（请求或设置字段不合法，4xx）、`upstream`（语音服务拒绝或失败，502）、`unreachable`（无法连接语音服务，502）。

## 边界

- 语音服务须提供 OpenRouter 形态的 `/audio/transcriptions`（JSON，base64 音频）与 `/audio/speech`（PCM 字节流）。
- 转写按整段录音进行，不提供流式字幕；单段录音至多 60 秒。
- 断句依据音量与停顿时长：开启后的前 0.3 秒用于估计环境噪声；朗读期间提高触发阈值，回声消除由浏览器提供。
- 被打断的回复，未朗读的部分不再朗读，文字保留在会话中。
- 桌面应用内首次开启时，macOS 提示授予应用麦克风权限。

## 开发

```sh
pnpm --filter @onenightcarnival/dsh-voice run build
pnpm --filter @onenightcarnival/dsh-voice run typecheck
pnpm --filter @onenightcarnival/dsh-voice run test
```

需要 Node.js 24.22.3 或更高版本与 pnpm 11。
