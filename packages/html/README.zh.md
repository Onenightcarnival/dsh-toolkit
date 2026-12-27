# dsh-html

[English](README.md) | **中文**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的 HTML 设计插件。入口：在右侧栏打开 `.html` / `.htm` 文件，预览以「HTML 编辑」显示。装有 [dsh-better-sidebar](#与-dsh-better-sidebar-同用) 时，预览在其编辑器标签页中打开。

## 功能

| 操作 | 行为 |
|---|---|
| 预览 | `.html` / `.htm` 默认以「HTML 编辑」打开；文件及其本地依赖变化后自动重新渲染并恢复滚动位置。工具栏的查看器菜单保留内置的「HTML」与「文本」 |
| 选取元素 | 工具栏「选取元素」。指针下的元素显示蓝框与标签；点击即把该元素作为引用插入当前会话的输入框并聚焦输入框，可连续选取。选取期间页面自身的点击、提交与右键不生效 |
| 编辑文字 | 工具栏「编辑文字」。可直接修改的文字块显示绿框，其余元素显示灰框；点击绿框内文字进入编辑。`Enter` 保存，`Esc` 取消，点击别处保存；`Shift` + `Enter` 仅在保留换行的元素（如 `<pre>`）内换行。见[文字编辑](#文字编辑) |
| 调整样式 | 工具栏「调整样式」。点击元素选中（紫框），面板显示其文字颜色、字号、字重、对齐、背景色、内外边距、圆角与宽高；改动立即显示，松手或回车后写入该元素的 `style` 属性。见[样式与元素](#样式与元素) |
| 调节面板 | 工具栏「调节面板」。列出文档 `:root` 中声明的 CSS 变量：颜色用取色器，长度与数字用滑块，其余用文本框；保存即改写该声明。见[调节面板](#调节面板) |
| 撤销 / 重做 | 工具栏按钮，或焦点在预览内时 `Cmd/Ctrl` + `Z`、`Cmd/Ctrl` + `Shift` + `Z`。逐步回退本预览写入的改动。见[撤销与重做](#撤销与重做) |
| 视口与缩放 | 工具栏菜单。视口：自适应、桌面 1280、平板 768、手机 375；缩放：适应宽度、50% – 150%。设备视口宽于预览区时按「适应宽度」缩小 |
| 导出 | 工具栏菜单：独立 HTML、ZIP（含本地依赖）、打印 / PDF。见[导出](#导出) |
| 页面脚本 | 工具栏菜单「运行页面脚本」，按标签页生效；默认跟随「设置 → 开发者工具」，与内置 HTML 预览的交互式预览一致。两种文档见[预览文档](#预览文档) |
| 技能 | `html-prototype`（界面原型、落地页、组件稿）、`html-slides`（幻灯片）、`html-report`（数据报告、看板）：单个自包含 HTML 文件的写法、可调节变量的声明与按引用修改的约定 |

选取、编辑与调整三种模式互斥，`Esc` 或再次点击按钮退出。提示条与结果提示显示在预览区内，约 3 秒后消失。面板在预览区宽度不足 720px 时位于下方，否则位于右侧。

## 与 dsh-better-sidebar 同用

dsh-better-sidebar 以自己的编辑器标签页打开文件。dsh-html 在其中登记为 HTML 查看器，优先于该侧栏内置的 HTML 查看器。

| 项目 | 行为 |
|---|---|
| 工具栏 | 位于预览上方一行；编辑器标题栏保留路径框与刷新按钮 |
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

执行主机上的文件及其本地依赖从该主机读取；这类文件只预览与引用，不写回。

本地依赖按源文件所在目录的相对路径读取，并订阅其变化。仅处理标记中直接声明的经典脚本（`.js`）、样式表（`.css`）与图片（png、jpg、gif、webp、avif、svg、ico、bmp）；ES module、CSS 中的 `url()` / `@import`、运行时 `fetch` 与 `<base href>` 文档的依赖不处理。上限：64 个依赖、单个 4 MiB、合计 32 MiB；脚本或样式表读取失败时整份预览失败，图片读取失败时跳过该图片。

## 源码对应

文档在渲染前以 parse5 解析源码位置，每个元素带 `data-dsh-node` 序号，引用与全部编辑据此对应到源文件。每次写入只替换改动涉及的源码区间：字节序标记、换行符、文件权限与区间外的全部字节不变；先写同目录临时文件再改名替换。

| 情形 | 行为 |
|---|---|
| 冲突 | 源文件对应区间已不是预览时的内容时拒绝写入，预览按当前文件重新渲染 |
| 不重新载入 | 文字、样式、图片与变量的改动写入后预览保持原页面与滚动位置；元素的删除、复制、移动与撤销、重做会重新渲染 |
| 文档上限 | 超过 8 MiB 的文档不标注源码位置：引用不含行号，全部编辑不可用 |

## 文字编辑

| 项目 | 规则 |
|---|---|
| 文字块 | 有显式结束标签、自身含非空白文字、后代只有闭合的行内元素（`a`、`b`、`strong`、`em`、`i`、`span`、`code`、`br` 等）的元素；嵌套时取最外层 |
| 不可编辑 | 含块级子元素的元素（其内的文字块可编辑）、结束标签省略的元素（如未闭合的 `<li>`）、文字间有注释或源码文本含 `<` 的元素、`script` / `style` / `textarea` / `title` / `template` / `option` / `select` 与 `html` / `head` / `body`、脚本生成或改动过的文字 |
| 行内元素 | 编辑期间保持原样：其标签与属性不写入，只写入各段文字；编辑中增删了行内元素时拒绝写回并重新渲染 |
| 写回范围 | 每段文字只替换改动的最小字符区间；未改动的字符引用（如 `&amp;`、`&nbsp;`）保持原写法。新文字中的 `&`、`<`、`>` 写为字符引用 |
| 文字与源码不一致 | 页面脚本改过的文字拒绝写回，提示后重新渲染 |

## 样式与元素

「调整样式」下选中的元素显示在面板中，标题为其标签、`id` 与前两个 class。

| 控件 | 写入 |
|---|---|
| 文字颜色、背景色 | `color`、`background-color`，值为 `#rrggbb`；「清除」移除该声明 |
| 字号、内外边距、圆角 | `font-size`、`padding-*`、`margin-*`、`border-radius`，单位 `px`；清空即移除该声明 |
| 字重、对齐 | `font-weight`、`text-align` |
| 宽度、高度 | `width`、`height`，接受任意 CSS 长度（如 `240px`、`50%`、`auto`）；清空即移除 |
| 清除内联样式 | 移除整个 `style` 属性 |
| 替换图片（`<img>`） | 所选图片存入原图片所在目录（原 `src` 不是本目录内的相对路径时存入 HTML 文件所在目录），`src` 改为其相对路径；已有同名文件时加序号。支持 png、jpg、gif、webp、avif、svg、ico、bmp，至多 4 MiB |
| 替代文字（`<img>`） | `alt` 属性 |
| 上移 / 下移 | 与相邻的兄弟元素交换位置，两者之间的源码原样保留 |
| 复制元素 | 在元素之后重复其源码；元素独占一行时副本另起一行并沿用缩进 |
| 删除元素 | 移除元素源码；元素独占一行时连同该行的缩进与换行 |

面板显示的初始值来自元素的计算样式；写入的只有被改动的属性。`style` 属性中未改动的声明保持原顺序与原写法。上移、下移、复制、删除不适用于 `html`、`head`、`body` 与结束标签省略的元素；上移、下移还要求相邻兄弟元素有显式结束标签。

## 调节面板

面板列出文档 `<style>` 元素中顶层 `:root` 或 `html` 规则声明的 CSS 自定义属性；同名属性取最后一次声明。`@media` 等 at 规则内的声明、外部样式表中的声明不列出。

| 值 | 控件 |
|---|---|
| 单个颜色：`#rgb`、`#rrggbb`、`#rrggbbaa`、`rgb()`、`rgba()` | 取色器，写回 `#rrggbb` |
| 单个长度：数字加 `px`、`rem`、`em`、`%`、`vh`、`vw`、`pt`、`ch`、`s`、`ms`、`deg` 等 | 滑块与数字框，保留原单位 |
| 单个数字 | 滑块与数字框 |
| 其他 | 文本框；含 `;`、`{`、`}`、`<`、`>` 或换行的值不写入 |

滑块范围为 0（负值时为其 3 倍）到当前值的 3 倍，且不小于该单位的常用上限（`px` 64、`%` 100）。

## 撤销与重做

| 项目 | 规则 |
|---|---|
| 范围 | 本预览写入的每一次改动为一步，至多 100 步；每步恢复该次改动前后的原文 |
| 存储 | 步骤记录在宿主进程内存中，重启后清空；至多 200 条、合计 16 M 字符，超出时丢弃最早的记录 |
| 外部改动 | 撤销区间内的文件内容已变化时拒绝撤销并清空记录；区间外的外部改动不影响撤销 |
| 新改动 | 写入新改动后清空可重做的步骤 |

## 导出

| 目标 | 内容 |
|---|---|
| 独立 HTML | `<名称>.standalone.html`：本地图片改为 `data:` URL，本地样式表改为 `<style>`，本地经典脚本改为内联脚本；文档经浏览器重新序列化 |
| ZIP | `<名称>.zip`：源文件原文与各本地依赖，保持相对路径；位于文件所在目录之外的依赖不包含，并在提示中给出数量 |
| 打印 / PDF | 打开打印对话框，由对话框存为 PDF 或送往打印机；按当前「运行页面脚本」设置渲染。分页与纸张尺寸取文档自身的 `@media print` 与 `@page` |

依赖的识别范围与[预览文档](#预览文档)相同。独立 HTML 与 ZIP 经浏览器下载保存。

## 安装

```sh
dsh plugin --profile web add file:./onenightcarnival-dsh-html-<版本>.tgz
```

发布产物见 [Releases](https://github.com/Onenightcarnival/dsh-toolkit/releases)。独立包与集成包互斥。

## 配置

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | `false` 时不注册接口与技能 |
| `skills` | `true` | `false` 时不注册 `html-*` 技能 |

客户端预览随插件加载；接口未注册时保存失败并提示。

## 接口

| 请求 | 响应 |
|---|---|
| `POST /api/dsh-html/edit`，请求体 `{ path, kind, … }` | `200` `{ ok: true, id, start, end, replacement }`：原文 `[start, end)` 已替换为 `replacement`，`id` 用于撤销与重做 |
| `POST /api/dsh-html/asset`，请求体 `{ path, directory, name, data }` | `200` `{ ok: true, reference }`：图片相对 HTML 文件所在目录的路径 |

失败为 `{ ok: false, code, error }`：`invalid`（`400`，或 `401` / `403` / `405`）、`conflict`（`409`）、`unreadable`（`404`）、`unwritable`（`500`）。

| 边界 | 契约 |
|---|---|
| 访问 | 仅接受本机回环、同源浏览器标记与 GUI 会话 cookie；缺少 cookie 返回 `401`；仅 `POST`；请求体至多 8 MiB |
| 文件 | `path` 为绝对路径，后缀 `.html` / `.htm`，UTF-8，至多 8 MiB；同一文件的编辑依次执行 |
| 下标 | 去掉字节序标记后解码文本的 UTF-16 下标；每个操作的 `expected` 必须等于其区间的当前文本 |
| 新标记 | 接口不接受请求给出的标签：新文本由文件自身的原文、白名单内的属性名与转义后的属性值组成 |

| `kind` | 字段 | 结果 |
|---|---|---|
| `text` | `changes`：1 – 64 个 `{ start, end, expected, replacement }`，升序且不重叠 | 替换字符数据；`expected` 与 `replacement` 均不含 `<`，各至多 65 536 个码元 |
| `attribute` | `start`、`end`、`expected`、`name`、`value` | 设置或移除（`value: null`）一个属性；`name` 限 `style`、`src`、`alt`、`width`、`height`；`expected` 为该属性的原文，或为空表示在此处插入；`src` 须为相对路径 |
| `remove` | `start`、`end`、`expected` | 移除区间 |
| `duplicate` | `start`、`end`、`expected`、`separator` | 在区间后重复其原文，`separator` 只含空白 |
| `swap` | `start`、`firstEnd`、`secondStart`、`end`、`expected` | 交换 `[start, firstEnd)` 与 `[secondStart, end)`，其间文本不变 |
| `undo` / `redo` | `id` | 撤销或重做该次编辑；区间内容已变化时返回 `conflict` |

`remove`、`duplicate`、`swap` 的区间至多 1 048 576 个码元。`asset` 的 `directory` 是不含 `.`、`..` 的相对路径且解析后不得离开 HTML 文件所在目录；`name` 须带图片后缀，路径字符替换为 `-`；`data` 为 base64，解码后至多 4 MiB；不覆盖已有文件。

## 开发

```sh
pnpm install
pnpm --filter @onenightcarnival/dsh-html run build        # lib/index.js（宿主）、lib/client.js（客户端）
pnpm --filter @onenightcarnival/dsh-html run typecheck
pnpm --filter @onenightcarnival/dsh-html run test         # 源码位置、文字块、编辑操作、CSS 变量、ZIP、接口、撤销记录、图片存储与技能文件
pnpm --filter @onenightcarnival/dsh-html pack
```

| 文件 | 职责 |
|---|---|
| `src/protocol.ts` | 接口路径、编辑操作与响应类型、上限、可编辑属性与图片后缀 |
| `src/edit.ts` | 编辑请求校验、区间比对、新文本合成、撤销记录、原子写回 |
| `src/asset.ts` | 图片请求校验、文件名清理、不覆盖的写入 |
| `src/index.ts` | 宿主插件：两个接口与技能注册 |
| `src/skills.ts` / `src/skill-format.ts` / `src/skills/*.md` | 技能文件、frontmatter 解析与注册列表 |
| `src/client/index.tsx` | 客户端插件：预览实现登记、文档主体与工具栏注册、better-sidebar 查看器登记、引用插入、接口请求 |
| `src/client/HtmlEditorBody.tsx` | 预览核心：文档构建、iframe 消息、编辑的发起与落地、撤销步骤、视口与缩放、导出；内核文档主体 |
| `src/client/HtmlEditorAction.tsx` | 工具栏：模式、调节面板、撤销重做与菜单；内核工具栏槽位 |
| `src/client/HtmlPanel.tsx` | 面板：元素样式检查器与变量调节列表 |
| `src/client/SidebarViewer.tsx` / `viewer-path.ts` / `file-watch.ts` | better-sidebar 文件查看器、其路径形式与经内核 `file` 资源的变化订阅 |
| `src/client/bridge.ts` | iframe 内的预览桥：高亮、选取、选中、文字编辑、样式与变量的即时显示、按键与滚动上报 |
| `src/client/source-map.ts` | parse5 源码位置、`data-dsh-node` 标注、文字块、属性位置与兄弟关系 |
| `src/client/operations.ts` / `text-edit.ts` | 由节点表计算编辑操作：文字块、属性、`style` 声明合并、删除、复制与移动 |
| `src/client/css-vars.ts` | `:root` 自定义属性的解析与取值分类 |
| `src/client/quote.ts` | 引用文本与输入框摘要 |
| `src/client/document.ts` / `pack.ts` / `read-relative.ts` / `bytes.ts` | 两种 iframe 文档、本地依赖打包与读取、独立文档、编码 |
| `src/client/export.ts` / `zip.ts` | 独立 HTML、ZIP 归档、下载与打印 |
| `src/client/state.ts` | 按标签页的模式、面板、视口、缩放、选中元素、撤销步骤与滚动位置 |

预览打包与文档引导源自 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`，声明见 [SOURCE_NOTICES.txt](SOURCE_NOTICES.txt)。

## 许可

MIT
