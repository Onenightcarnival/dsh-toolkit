# dsh-html

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的 HTML 设计插件。入口：在右侧栏打开 `.html` / `.htm` 文件，预览以「HTML 编辑」显示。装有 [dsh-better-sidebar](#与-dsh-better-sidebar-同用) 时，预览在其编辑器标签页中打开。

## 功能

| 操作 | 行为 |
|---|---|
| 预览 | `.html` / `.htm` 默认以「HTML 编辑」打开；文件及其本地依赖变化后自动重新渲染并恢复滚动位置。工具栏的查看器菜单保留内置的「HTML」与「文本」 |
| 选取元素 | 工具栏「选取元素」。指针下的元素显示蓝框与标签；点击即把该元素作为引用插入当前会话的输入框并聚焦输入框，可连续选取。选取期间页面自身的点击、提交与右键不生效。`Esc` 或再次点击按钮退出 |
| 编辑文字 | 工具栏「编辑文字」。可直接修改的文字显示绿框，其余元素显示灰框；点击绿框内文字进入编辑。`Enter` 保存，`Shift` + `Enter` 换行，`Esc` 取消，点击别处保存。保存即写回源文件，见[文字编辑](#文字编辑) |
| 页面脚本 | 工具栏「运行页面脚本」开关，按标签页生效；默认跟随「设置 → 开发者工具」，与内置 HTML 预览的交互式预览一致。两种文档见[预览文档](#预览文档) |
| 技能 | `html-prototype`（界面原型、落地页、组件稿）、`html-slides`（幻灯片）、`html-report`（数据报告、看板）：单个自包含 HTML 文件的写法与按引用修改的约定 |

提示条与结果提示显示在预览区内，约 3 秒后消失。

## 与 dsh-better-sidebar 同用

dsh-better-sidebar 以自己的编辑器标签页打开文件。dsh-html 在其中登记为 HTML 查看器，优先于该侧栏内置的 HTML 查看器。

| 项目 | 行为 |
|---|---|
| 工具栏 | 选取、编辑与页面脚本开关位于预览上方一行；编辑器标题栏保留路径框与刷新按钮 |
| 变化 | 文件及其本地依赖变化后自动重新渲染 |
| 内置 HTML 查看器 | 在该侧栏设置（Side card）中关闭「HTML 编辑」即恢复 |
| 文件大小 | 超过该侧栏的可编辑大小时，预览提示文件过大 |

## 引用格式

每次选取在输入框插入一个引用，按输入框内已有的元素引用依次编号。输入框内显示文件名、行号、标签与元素文字；发送的消息以 Markdown 引用块携带以下内容：

````text
## HTML Element 1
File: site/index.html
Lines: 20
Selector: body > main.hero > button.primary
Source:
```html
<button class="primary">立即开始</button>
```
````

| 字段 | 内容 |
|---|---|
| `File` | 会话工作区内的文件路径 |
| `Lines` | 元素在源文件中的起止行 |
| `Selector` | 渲染后文档中的 CSS 选择器：唯一 `id` 截止，至多 5 级，带前两个 class 与同类序号 |
| `Source` | 元素的源码；超过 2 000 字符时保留首尾、中间以 `…` 省略 |

页面脚本在运行时生成的元素没有自己的源码位置。其引用改为 `Created at runtime by a script; rendered HTML:` 加渲染后的 HTML（至多 2 000 字符），并附最近的有源码位置的祖先元素的行号与开始标签。

## 预览文档

两种文档都运行在 `sandbox="allow-scripts"` 的不透明来源 iframe 中，无法访问宿主页面；首个脚本是插件的预览桥。

| 项目 | 停止页面脚本 | 运行页面脚本 |
|---|---|---|
| 页面脚本与内联事件 | 移除（DOMPurify） | 执行 |
| 网络 | CSP 全部禁止；仅 `data:` 图片、字体与媒体 | 允许 |
| 本地样式表 `<link rel="stylesheet">` | 以 `<style>` 内联 | 在沙箱内以 blob URL 加载 |
| 本地脚本 `<script src>` | 不加载 | 在沙箱内以 blob URL 加载 |
| 本地图片 `<img src>` | 以 `data:` URL 内联 | 以 `data:` URL 内联 |
| 链接 `href`、`<iframe>`、`<object>`、`<embed>` | 移除 | 保留 |

本地依赖按源文件所在目录的相对路径读取，并订阅其变化。仅处理标记中直接声明的经典脚本（`.js`）、样式表（`.css`）与图片（png、jpg、gif、webp、avif、svg、ico、bmp）；ES module、CSS 中的 `url()` / `@import`、运行时 `fetch` 与 `<base href>` 文档的依赖不处理。上限：64 个依赖、单个 4 MiB、合计 32 MiB；脚本或样式表读取失败时整份预览失败，图片读取失败时跳过该图片。

## 文字编辑

文档在渲染前以 parse5 解析源码位置，每个元素带 `data-dsh-node` 序号，引用与编辑据此对应到源文件。

| 项目 | 规则 |
|---|---|
| 可编辑元素 | 有显式结束标签、唯一子节点是非空文本、源码文本不含 `<`；不含 `script`、`style`、`textarea`、`title`、`template`、`option`、`select` 等原始文本或表单元素，以及 `html`、`head`、`body` |
| 不可编辑 | 文字与子元素混排的元素、结束标签省略的元素（如 `<li>` 未闭合）、脚本生成或改动过的文字、超过 8 MiB 的文档（此时引用也不含行号） |
| 写回范围 | 只替换改动的最小字符区间；未改动的字符引用（如 `&amp;`、`&nbsp;`）保持原写法。新文字中的 `&`、`<`、`>` 写为字符引用 |
| 文件保持 | 字节序标记、换行符、文件权限与区间外的全部字节不变；先写同目录临时文件再改名替换 |
| 冲突 | 源文件对应区间已不是预览时的内容时拒绝写入，预览按当前文件重新渲染 |
| 文字与源码不一致 | 页面脚本改过的文字拒绝写回，提示后重新渲染 |

## 安装

```sh
dsh plugin --profile web add file:./onenightcarnival-dsh-html-<版本>.tgz
```

发布产物见 [Releases](https://github.com/Onenightcarnival/dsh-toolkit/releases)。独立包与集成包互斥。

## 配置

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | `false` 时不注册编辑接口与技能 |
| `skills` | `true` | `false` 时不注册 `html-*` 技能 |

客户端预览随插件加载；编辑接口未注册时保存失败并提示。

## 接口

| 请求 | 响应 |
|---|---|
| `POST /api/dsh-html/edit`，请求体 `{ path, start, end, expected, replacement }` | `200` `{ ok: true }`；失败为 `{ ok: false, code, error }`：`invalid`（`400`，或 `401` / `403` / `405`）、`conflict`（`409`）、`unreadable`（`404`）、`unwritable`（`500`） |

| 边界 | 契约 |
|---|---|
| 访问 | 仅接受本机回环、同源浏览器标记与 GUI 会话 cookie；缺少 cookie 返回 `401`；仅 `POST` |
| 文件 | `path` 为绝对路径，后缀 `.html` / `.htm`，UTF-8，至多 8 MiB |
| 区间 | `start`、`end` 为去掉字节序标记后解码文本的 UTF-16 下标；`expected` 必须等于该区间的当前文本 |
| 文字 | `expected` 与 `replacement` 均不含 `<`，各至多 65 536 个 UTF-16 码元；接口只能改写字符数据，不能加入或改动标签 |

## 开发

```sh
pnpm install
pnpm --filter @onenightcarnival/dsh-html run build        # lib/index.js（宿主）、lib/client.js（客户端）
pnpm --filter @onenightcarnival/dsh-html run typecheck
pnpm --filter @onenightcarnival/dsh-html run test         # 源码位置、文字替换、引用格式、编辑接口与技能文件
pnpm --filter @onenightcarnival/dsh-html pack
```

| 文件 | 职责 |
|---|---|
| `src/protocol.ts` | 编辑接口的路径、请求与响应类型、上限、HTML 后缀判断 |
| `src/edit.ts` | 编辑请求校验、区间比对、原子写回 |
| `src/index.ts` | 宿主插件：编辑接口与技能注册 |
| `src/skills.ts` / `src/skill-format.ts` / `src/skills/*.md` | 技能文件、frontmatter 解析与注册列表 |
| `src/client/index.tsx` | 客户端插件：预览实现登记、文档主体与工具栏注册、better-sidebar 查看器登记、引用插入、编辑请求 |
| `src/client/HtmlEditorBody.tsx` | 预览核心：文档构建、iframe 消息、选取与编辑处理、提示；内核文档主体 |
| `src/client/HtmlEditorAction.tsx` | 选取、编辑与页面脚本开关；内核工具栏槽位 |
| `src/client/SidebarViewer.tsx` / `viewer-path.ts` / `file-watch.ts` | better-sidebar 文件查看器、其路径形式与经内核 `file` 资源的变化订阅 |
| `src/client/bridge.ts` | iframe 内的预览桥：高亮、选取、文字编辑、滚动上报 |
| `src/client/source-map.ts` | parse5 源码位置与 `data-dsh-node` 标注 |
| `src/client/text-edit.ts` | 文字改动到源码区间的映射 |
| `src/client/quote.ts` | 引用文本与输入框摘要 |
| `src/client/document.ts` / `pack.ts` / `read-relative.ts` / `bytes.ts` | 两种 iframe 文档、本地依赖打包与读取、编码 |
| `src/client/state.ts` | 按标签页的模式、脚本开关与滚动位置 |

预览打包与文档引导源自 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`，声明见 [SOURCE_NOTICES.txt](SOURCE_NOTICES.txt)。

## 许可

MIT
