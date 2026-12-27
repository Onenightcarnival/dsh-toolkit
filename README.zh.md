# dsh-toolkit

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）插件集合，提供数据库、对象存储、HTTP API 请求、可观测上报、浏览器操作、AI 订阅、配置中心、HTML 设计、语音模式和语音助手。所有包共用版本号与发布流程。

| 包 | 内容 | 界面入口 |
|---|---|---|
| [`@onenightcarnival/dsh-rdb`](packages/rdb/README.zh.md) | 关系数据库工作台：SQLite / PostgreSQL / MySQL / GaussDB，数据网格、结构、SQL 编辑器，`db_*` 工具 | 侧边栏「数据库」 |
| [`@onenightcarnival/dsh-s3`](packages/s3/README.zh.md) | S3 兼容对象存储浏览器：MinIO / OSS / COS / R2，`s3_*` 工具 | 侧边栏「S3」 |
| [`@onenightcarnival/dsh-http`](packages/http/README.zh.md) | HTTP API 请求工具：宿主保管凭证的 API 目标、请求构造器、响应查看器、共享历史，`http_*` 工具 | 侧边栏「HTTP」 |
| [`@onenightcarnival/dsh-otel`](packages/otel/README.md) | OpenTelemetry GenAI 上报到 Langfuse 等 OTLP 后端 | 设置 → 可观测 |
| [`@onenightcarnival/dsh-bridge-browser`](packages/browser-bridge/README.zh.md) | 浏览器桥：`browser_*` 工具经 Chrome / Firefox 扩展操作用户的标签页 | 设置 → 通用设置 → 浏览器桥地址 |
| [`@onenightcarnival/dsh-browser-workspace`](packages/browser-workspace/README.zh.md) | 按会话启动 Chromium 浏览上下文，支持网页标注和 Agent 操作 | 右侧栏「浏览器工作区」 |
| [`@onenightcarnival/dsh-subscriptions`](packages/subscriptions/README.zh.md) | 通过 Sign in with ChatGPT 使用 ChatGPT 订阅模型 | 侧边栏「AI 订阅」 |
| [`@onenightcarnival/dsh-config-center`](packages/config-center/README.zh.md) | MCP 与技能管理、专属 uv / Python 环境、内置插件常用设置 | 主侧栏 → MCP / 技能；设置 → 常用设置 / 环境依赖 / 本机日志 |
| [`@onenightcarnival/dsh-memory`](packages/memory/README.zh.md) | 分层履历、项目经验、人工修正与版本历史，`memory_*` 工具 | 左侧栏「记忆」 |
| [`@onenightcarnival/dsh-gateway`](packages/gateway/README.zh.md) | 本机 API 网关：以 OpenAI Chat Completions / Responses 与 Anthropic Messages 协议提供已配置模型，API key 与用量统计 | 侧栏「API 网关」 |
| [`@onenightcarnival/dsh-html`](packages/html/README.zh.md) | HTML 预览：选取元素引用到输入框，就地修改文字、样式与 `:root` 变量并可撤销，导出独立 HTML、ZIP 与 PDF；原型、幻灯片与报告的 `html-*` 技能 | 右侧栏打开 `.html` 文件 |
| [`@onenightcarnival/dsh-voice`](packages/voice/README.zh.md) | 语音模式：说话成为会话的下一条消息，回复逐句朗读，说话即可打断；语音识别与合成使用 OpenRouter | 会话输入框的语音按钮 |
| [`@onenightcarnival/dsh-livechat`](packages/livechat/README.zh.md) | 语音助手：在任意会话的右侧栏与 豆包 SeedRealtime、Gemini Live、Gemini Live Duplex、Qwen-Omni-Realtime、Qwen-Audio-Live、OpenAI GPT Realtime 或 OpenAI GPT-Live 全双工语音通话，可随时打断，豆包、GPT-Live 和 Gemini Live Duplex 支持屏幕共享；通话中说出的任务交给该会话的智能体 | 会话输入框的「语音助手」按钮 |
| [`@onenightcarnival/dsh-evolve`](packages/evolve/README.zh.md) | 演进：智能体创建并修改自己的技能与插件；每次改动进入版本库，经门禁检查后生效，可查看差异、批准、拒绝与回滚 | 会话输入框的「演进」按钮 |
| [`@onenightcarnival/dsh-toolkit`](packages/toolkit/README.zh.md) | 十四个插件的集成包 | 各模块对应入口 |
| [`dsh-browser-extension`](extensions/dsh-browser/README.zh.md) | Chrome / Firefox MV3 扩展，与浏览器桥配对 | 浏览器侧边栏 |

## 运行时兼容性

| Toolkit 版本 | dsh 运行时 |
|---|---|
| 0.11.0+ | `>=0.4.0-rc.1 <0.5.0-0`（构建与测试基线为 `0.4.0-rc.1`） |
| 0.10.2 – 0.10.4 | `>=0.3.0-rc.1 <0.4.0-0`（构建与测试基线为 `0.3.0-rc.3`） |
| 0.10.1 | `0.3.0-rc.2` |
| 0.10.0 | `0.3.0-rc.1` |
| 0.9.8 – 0.9.15 | `0.2.2-rc.5` |
| 0.9.7 | `0.2.2-rc.4` |
| 0.9.6 | `0.2.2-rc.3` |
| 0.9.2 – 0.9.5 | `0.2.2-rc.2` |
| 0.9.0 – 0.9.1 | `0.2.2-rc.1` |
| 0.8.2 | `0.2.1-rc.5` |
| 0.8.1 | `0.2.1-rc.3` |
| 0.8.0 | `0.2.1-rc.2` |
| 0.7.x | `0.2.0-rc.2` |
| 0.6.x | `0.1.7-rc.2` |
| 0.5.x | `0.1.5-rc.2` |

集成包和独立插件共用 `engines.dsh` 范围，支持从 rc.1 起的 0.4.x，包括后续补丁版的预发布版本。0.4.0 的 alpha 版本、0.3.x 与 0.5.0 的预发布版本在范围之外。

## 安装

每个 [Release](https://github.com/Onenightcarnival/dsh-toolkit/releases) 附带：

| 文件 | 用途 |
|---|---|
| `onenightcarnival-dsh-toolkit-<版本>.tgz` | 集成安装十四个插件 |
| `onenightcarnival-dsh-rdb-<版本>.tgz` 等十四个 | 单独安装某一个插件 |
| `dsh-browser-extension-chrome-<版本>.zip` | Chrome 扩展，解压后以未打包扩展加载 |
| `SHA256SUMS.txt` | 校验和 |

安装方式：集成包或独立插件，二者互斥。

集成包同时发布在 npm：[`@onenightcarnival/dsh-toolkit`](https://www.npmjs.com/package/@onenightcarnival/dsh-toolkit)，版本与 Release 相同；独立插件仅以 Release 附件分发。安装时指定与 dsh 运行时对应的版本，见[运行时兼容性](#运行时兼容性)。

**桌面版**：「插件 → 配置中心… → 插件」，按 npm 包名 `@onenightcarnival/dsh-toolkit@<版本>` 安装，或「从 .tgz 安装」选中 tgz；按提示重启。

**dsh 命令行**：

```sh
# npm
dsh plugin --profile web add @onenightcarnival/dsh-toolkit@<版本>
# 或 Release 附件
dsh plugin --profile web add file:./onenightcarnival-dsh-toolkit-<版本>.tgz
dsh web
```

**Chrome 扩展**：zip 解压至固定目录 → `chrome://extensions` →「开发者模式」→「加载已解压的扩展程序」。本机 Chrome 自动发现桥地址，无需输入 token。Firefox 使用源码构建并配置 token，见[浏览器操作](docs/browser.zh.md)。

### 模块配置

模块键、默认值与覆盖示例见[集成包配置](packages/toolkit/README.zh.md#模块配置)。

### 从旧版单包迁移

0.5.0 起包名使用 `@onenightcarnival/` scope。迁移顺序：移除旧的 `dsh-rdb`、`dsh-s3`、`dsh-otel` → 安装对应新包。连接、凭证与设置保存在 `~/.dsh`，迁移后保留。

## 目录

| 路径 | 职责 |
|---|---|
| `packages/{rdb,s3,http,otel,browser-bridge,browser-workspace,subscriptions,config-center,memory,gateway,html,voice,livechat,evolve}` | 十四个独立插件 |
| `packages/toolkit` | 模块配置、宿主挂载、界面挂载与 typert 注册 |
| `extensions/dsh-browser` | Chrome / Firefox MV3 扩展 |
| `benchmark` | 浏览器操作的 Playwright 对照评测 |
| `featured.json` | DeepSeek Harness 桌面端精选页的插件目录：每个包的包名、发布文件名前缀与中英文标题、说明；桌面端按 Release 标签读取 |
| `docs/browser.zh.md` | 浏览器安装、能力、故障排查与安全边界 |
| `scripts/build-plugin.mjs` | 共享 esbuild 构建：宿主与客户端产物 |
| `scripts/version.mjs` | 包、扩展 manifest 与 OTel 版本同步 |
| `scripts/package.mjs` | 发布产物与校验和；`featured.json` 与打包的插件及扩展 zip 不一一对应时失败 |
| `scripts/check-runtime.mjs` | 运行时版本校验 |
| `scripts/smoke-runtime.mjs` | 隔离数据目录中的真实宿主验证 |

## 开发

Node.js `^24.22.3 || >=26.13.1`，pnpm 11。全部命令在仓库根目录执行。

```sh
pnpm install
pnpm run build        # 全部包，按依赖顺序
pnpm run typecheck
pnpm run test
pnpm run lint         # 规则检查，含格式规则
pnpm run format       # 按格式规则改写
pnpm run format:check # 只检查格式，不改写
pnpm run build:native # 编译当前平台的屏幕采集组件并自检
pnpm run package      # dist/：全部 tgz、扩展 zip、SHA256SUMS.txt
pnpm run package:local # dist/local/：供本机测试的集成包

pnpm --filter @onenightcarnival/dsh-rdb run build      # 单个包
pnpm --filter dsh-browser-extension run build:firefox
```

### 代码检查与格式

工具为 oxlint；规则集取自 [deepseek-ai/deepseek-harness 的 `.oxlintrc.json`](https://github.com/deepseek-ai/deepseek-harness/blob/master/.oxlintrc.json)。

| 项目 | 约定 |
|---|---|
| `.oxlintrc.format.json` | 可自动修复的格式规则：2 空格缩进、无分号、单引号、多行尾逗号、箭头函数参数括号、类型成员分隔符 |
| `.oxlintrc.json` | 继承格式规则；TypeScript 使用类型感知规则，JavaScript 使用语法规则；注释以 `Official … not enforced` 开头的规则组列出本仓库未启用的官方规则 |
| 范围 | `packages`、`extensions`、`benchmark`、`scripts` 下的 `.ts`、`.tsx`、`.js`、`.mjs`、`.cjs` |
| 忽略 | `lib/`、`dist/`、`dist-firefox/`、`coverage/`、`node_modules/`、`*.config.ts` |
| 运行时 | `lint` 的类型感知规则读取各包的 `tsconfig.json` 与已安装的依赖；`format` 与 `format:check` 不做类型分析 |
| `lint:fix` | 应用全部规则的安全自动修复 |
| `.git-blame-ignore-revs` | 纯格式提交的列表；`git blame --ignore-revs-file .git-blame-ignore-revs` 跳过这些提交 |

### 构建契约

| 项目 | 约定 |
|---|---|
| 宿主依赖 | `@deepseek-ai/*` 由 dsh 提供；其余依赖按各包构建配置内联 |
| 客户端内联库 | `@deepseek-ai/dsh-util-crypto` 与 `@deepseek-ai/dsh-util-workspace-path` 编译进客户端产物；引用它们的包在 devDependencies 中声明 |
| 技能文件 | `scripts/build-plugin.mjs` 的 `markdownText` 将宿主构建中导入的 `.md` 作为文本载入 |
| 集成包 | 直接编译十四个子包的源码；类型检查覆盖同一组源码 |
| 类型检查范围 | 各包的 `typecheck` 覆盖 TypeScript 源码与 TypeScript 测试；browser-bridge 的测试使用 `tests/tsconfig.json` |
| 下标访问 | 各包的 `tsconfig.json` 启用 `noUncheckedIndexedAccess`；下标与索引签名的读取结果包含 `undefined` |
| 运行时版本 | `pnpm-workspace.yaml` 的 overrides 统一锁定 |

### 测试包

| | 本机测试包 | 预览包 |
|---|---|---|
| 用途 | 在当前设备上验证改动 | 在 Windows 和 macOS 上安装同一个文件，完成发版前验证 |
| 生成 | `pnpm run package:local` | GitHub → Actions → Preview → Run workflow，选择分支 |
| 内容 | 集成包，含当前平台的屏幕采集组件 | 与 Release 相同的全部文件，每个文件单独下载，保留 14 天 |
| 版本 | `<下一补丁版本>-local.<时间>` | `<下一补丁版本>-dev.<运行序号>` |

两种测试包都不创建 tag、Release 或 npm 版本。下载预览包需要登录 GitHub。

屏幕采集组件只能在各自的平台上编译。`pnpm run package` 要求两个组件齐全，缺少时停止；`--partial` 跳过该检查。源码、编译要求与组件位置见[语音助手的开发说明](packages/livechat/README.zh.md#开发)。

### 安装验证

1. 将 `DSH_HOME` 指向临时目录，执行 `dsh plugin --profile web add file:<tgz>`。
2. 执行 `dsh web --no-open --port 0`，使用就绪日志中的 token URL 换取 cookie。每个 token 仅可兑换一次。
3. 携带 cookie 检查 `/api/dsh-toolkit/modules`、`/api/dsh-rdb/profiles`、`/api/dsh-s3/profiles`、`/api/dsh-http/targets`、`/api/dsh-config-center/mcp` 和 `/ext/bridge-config`。

同版本 `file:` 包的安装内容由 pnpm store 缓存；重新验证前先执行 `plugin remove`，再安装。

## 发版

发布版本取自 `v<版本>` tag：

```sh
git tag v<版本>
git push origin v<版本>
```

| 阶段 | 结果 |
|---|---|
| 屏幕采集组件 | 在 Windows 和 macOS 上编译并自检 |
| 版本同步 | `scripts/version.mjs set` 将 tag 版本写入包、扩展 manifest 与 OTel `PLUGIN_VERSION` |
| 验证与构建 | 类型检查 → 构建 → 测试 → 打包，并核对产物清单 |
| 发布 | 全部文件附加到同名 GitHub Release |
| npm | 发布 Release 中的集成包；带预发布后缀的版本使用 dist-tag `next` |

流程定义：[build.yml](.github/workflows/build.yml) 由 [release.yml](.github/workflows/release.yml) 和 [preview.yml](.github/workflows/preview.yml) 共用。产物版本以 tag 为准；仓库版本通过 `pnpm version:set <版本>` 同步。带预发布后缀的 tag 标记为预发布，浏览器 manifest 仅保留数字版本。

npm 发布默认关闭。启用步骤：

1. 在 npm 的 `@onenightcarnival/dsh-toolkit` → Settings → Trusted publishing 添加 GitHub Actions，仓库为 `Onenightcarnival/dsh-toolkit`，工作流文件名为 `release.yml`，允许 `npm publish`。npm 要求在添加后 2 天内完成首次发布。
2. 在 GitHub 仓库的 Settings → Secrets and variables → Actions → Variables 添加 `NPM_PUBLISH`，值为 `true`。

## 许可

MIT。安装包内的 `THIRD_PARTY_LICENSES.txt` 由构建按实际打包的模块生成，列出所含第三方包的许可证。源自其他项目的源码声明：[订阅后端](packages/subscriptions/SOURCE_NOTICES.txt)、[浏览器桥](packages/browser-bridge/SOURCE_NOTICES.txt)、[浏览器扩展](extensions/dsh-browser/SOURCE_NOTICES.txt)、[HTML 预览](packages/html/SOURCE_NOTICES.txt)，同样写入对应安装包的 `THIRD_PARTY_LICENSES.txt`。
