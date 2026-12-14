# 自扩展与自演进

[English](README.md)

`@onenightcarnival/dsh-evolve` 让 Agent 自己维护技能与插件：每次改动记录为一个版本，经过门禁后生效，可回滚。

## 托管对象

| 类型 | 内容 | 生效方式 |
|---|---|---|
| `skill` 技能 | `SKILL.md` 及其资源 | 写入技能目录，立即生效 |
| `plugin` 插件 | 一个 npm 包，包名 `@dsh-evolve/<id>` | 提交改动的回合结束后安装，覆盖生效版本；不重启内核 |

`id` 由小写字母、数字和连字符组成；技能的 `id` 等于技能名。

## Agent 工具

| 工具 | 作用 |
|---|---|
| `evolve_list` | 列出托管对象、生效版本、待处理改动数与门禁配置 |
| `evolve_checkout` | 把生效版本写入会话工作目录内的一个空目录；未知 `id` 写入新对象的模板 |
| `evolve_submit` | 把目录内容记录为一条改动并执行门禁；整个目录成为新内容；改动生效或排定生效后删除该目录 |
| `evolve_history` | 读取一个对象的改动记录，最新在前 |
| `evolve_rollback` | 提出让一个历史版本重新生效；经门禁 |

工作副本须位于会话工作目录内，相对路径以该目录为基准，不含符号链接；单文件上限 1 MiB，总计上限 8 MiB、400 个文件。`node_modules` 与 `.git` 不读取。

## 门禁

检查按顺序执行，全部通过后改动生效。

| 检查项 | 内容 | 技能默认 | 插件默认 |
|---|---|---|---|
| `format` 格式校验 | 技能：`SKILL.md` 的 `name` 等于 `id`，`description` 非空且不是模板原文。插件：包名、语义化版本、版本大于生效版本、`engines.dsh`、`dsh.bundle.patch` 指向的文件存在 | 开，不可关 | 开，不可关 |
| `packageCheck` 包自带检查 | 在内容的临时副本中运行 `scripts.check`，60 秒超时；此时未安装依赖。无该脚本时跳过 | 不适用 | 开 |
| `cases` 用例 | 尚未实现；开启时记录为跳过 | 关 | 关 |
| `approval` 人工批准 | 改动进入待处理，批准后生效 | 关 | 开 |

- 插件声明 `preinstall`、`install` 或 `postinstall` 脚本时，固定需要人工批准。
- `scheduledChanges` 为 `approval` 时，定时复盘提交的改动固定需要人工批准。
- 用户发起的改动与回滚不经人工批准。

## 改动记录的状态

| 状态 | 含义 |
|---|---|
| `pending` | 等待人工批准 |
| `scheduled` | 已通过门禁，等提交它的回合结束 |
| `effective` | 已生效；被后续版本取代后保持此状态，界面显示为「历史版本」 |
| `rejected` | 检查未通过，或被用户拒绝 |
| `failed` | 生效失败；上一个生效版本保持不变 |
| `rolled-back` | 曾生效，用户回滚后不再生效 |

- 插件安装失败或条目未激活时，重新安装上一个生效版本；首个版本失败时移除该包。
- 进程重启或本插件重新加载后，停在 `scheduled` 的改动在插件管理可用时生效。
- 本插件重新加载时，新的实例在进行中的状态转移完成后读取数据。

## 数据

位于 `$DSH_HOME/evolve/`，可由配置 `home` 覆盖。

| 路径 | 内容 |
|---|---|
| `repo/` | 裸 git 仓库，保存每条改动的完整内容；可用标准 git 读取 |
| `ledger.jsonl` | 改动记录与对象状态，只追加；同一标识以最后一行为准 |
| `config.json` | 门禁、定时复盘与使用记录的配置 |
| `usage.jsonl` | 使用记录：加载托管技能的对话标识、回合与时间，以及用户停止的回合 |
| `reviews.jsonl` | 每次复盘：对话标识、时间、读取的时间窗口与使用次数 |
| `review.json` | 本插件创建的自动化任务的标识 |
| `review/` | 复盘对话的工作目录 |
| `live/skills/<id>/` | 生效的技能 |
| `artifacts/<id>/<版本>-<提交>.tgz` | 已安装过的插件版本 |

仓库引用：`refs/heads/<kind>/<id>` 指向生效版本，`refs/evolve/<kind>/<id>/v<n>` 指向第 n 版，`refs/evolve/<kind>/<id>/c/<记录>` 指向每条记录的内容。

## 提议卡片

内核提供操作卡片时，本插件注册两个卡片种类，并提供技能 `evolve-proposals` 说明何时、如何出卡片。该技能受内核「个性化推荐」设置控制，关闭后不列出。

| 种类 | 用途 | `details` |
|---|---|---|
| `evolve_create` | 新建托管对象 | `kind`、`id`（尚不存在）、`evidence`（可选，依据） |
| `evolve_improve` | 对已有托管对象的较大改动 | `kind`、`id`（已存在）、`evidence`（可选） |

- 卡片上的操作：「创建」或「改进」，以及「暂不需要」。
- 点「创建」或「改进」后，卡片记为已开始，并向该对话发送一条请求，Agent 随即开始编写；只读权限的对话不能开始。
- 请求未送达时卡片记为未能开始，可再次点击。
- 对象已存在（创建）、不存在（改进）或已暂停时，操作被拒绝，卡片显示原因。

## 定时复盘

内核提供自动化任务与 Agent 预设时可用。

| 项目 | 内容 |
|---|---|
| 任务 | 本插件在「自动化任务」中维护一个每周任务，时区取主机时区；标题随界面语言 |
| 对话 | 每次新建一个对话，工作目录为 `review/`，使用预设 `evolve-review` |
| 预设的工具 | `read`、`write`、`edit`、`evolve_list`、`evolve_checkout`、`evolve_submit`、`evolve_history`、`evolve_review_input`、`evolve_review_session` |
| 身份 | 该预设下的对话提交的改动记为「定时复盘」，按 `scheduledChanges` 经门禁 |
| 输入 | 上次复盘以来的使用记录与改动记录 |
| 结果 | 「演进」页列出每次复盘读取的使用次数与提交的改动 |

| 工具 | 作用 |
|---|---|
| `evolve_review_input` | 开始一次复盘：每个托管对象在时间窗口内的使用回合、被用户停止的次数与改动记录 |
| `evolve_review_session` | 读取使用记录中的一个回合及其后至多 3 个回合：用户消息、回答、工具调用与结果，截断后返回 |

- 关闭定时复盘时删除该任务；在「自动化任务」中删除该任务等同于关闭定时复盘；被暂停的任务保持暂停。
- 「立即复盘」立刻运行一次；距上次运行不足内核规定的间隔时被拒绝。
- 应用未运行时任务不执行。
- 预设 `evolve-review` 出现在内核的预设列表中。

## 使用记录

`signals` 开启时，Agent 加载一个生效中的托管技能即记一条：技能标识、对话标识、回合与时间；该回合被用户停止时另记一条。记录只保存在本机的 `usage.jsonl`，不含对话内容。插件的使用不记录。

## 界面

| 位置 | 内容 |
|---|---|
| 会话输入框的「演进」按钮 | 打开该会话右侧栏的「演进」页；有待处理改动时显示数量 |
| 右侧栏「演进」页 | 待处理改动（门禁结果、差异、批准并生效 / 退回修改 / 拒绝）、托管对象列表、对象的历史与「回滚到这一版」、暂停演进、复盘记录与「立即复盘」 |
| 回答下方的改动通知 | 该回合提交的改动及其状态；「查看改动」打开对应记录，「撤销」回滚到改动前的版本 |
| 回答下方的提议卡片 | 要创建或改进的对象、说明与依据；「创建」或「改进」、「暂不需要」 |
| 设置的「演进」分区 | 技能与插件各自的门禁开关、定时复盘的开关、星期与时间、定时复盘改动的处理方式、使用记录的开关 |

- 「退回修改」把意见写入记录，Agent 经 `evolve_history` 读取。
- 「撤销」仅在该改动仍是生效版本且存在上一版时提供。
- 界面每 3 秒读取一次状态，页面不可见时暂停。

## 接口

`/api/dsh-evolve`，仅接受已认证的本机请求。

| 请求 | 结果 |
|---|---|
| `GET` | 托管对象、待处理改动、配置、定时复盘的状态与最近 10 次复盘 |
| `GET ?object=<kind>/<id>` | 该对象的改动记录 |
| `GET ?session=<会话>` | 该会话提交的改动记录，含所属回合 |
| `GET ?diff=<记录>` | 该记录与其基准版本的文件差异 |
| `POST {action: "approve", record}` | 批准并生效 |
| `POST {action: "reject", record, note?}` | 拒绝 |
| `POST {action: "rollback", kind, id, version}` | 用户回滚，立即生效 |
| `POST {action: "pause", kind, id, paused}` | 暂停或恢复对该对象的改动 |
| `POST {action: "config", config}` | 合并配置，并使自动化任务与之一致 |
| `POST {action: "review"}` | 立即复盘；不可运行时返回 409 与 `pending` 或 `unavailable` |

## 配置

| 键 | 默认 | 含义 |
|---|---|---|
| `enabled` | `true` | `false` 时不挂载 |
| `home` | `$DSH_HOME/evolve` | 数据目录 |

界面与接口修改的配置保存在 `config.json`：

| 键 | 默认 | 含义 |
|---|---|---|
| `gate.skill.approval` | `false` | 技能改动需人工批准 |
| `gate.plugin.packageCheck` | `true` | 运行插件自带检查 |
| `gate.plugin.approval` | `true` | 插件改动需人工批准 |
| `scheduledChanges` | `gate` | 定时复盘的改动：`gate` 按门禁，`approval` 一律需人工批准 |
| `review.enabled` | `true` | 定时复盘 |
| `review.weekday` | `1` | 星期，1 为周一，7 为周日 |
| `review.time` | `09:00` | 本地时间 |
| `signals` | `true` | 使用记录 |
| `language` | `en` | 写入内核的名称所用语言，`zh` 或 `en`；由界面上报 |

## 范围

- 提供版本库、门禁、生效与回滚、Agent 工具、提议卡片、定时复盘、使用记录、本地接口与界面。
- 用例检查、「建议改进」标记、纳入托管与删除对象尚未实现。
- 随 `@onenightcarnival/dsh-toolkit` 集成包提供，模块键 `evolve`；也可作为独立插件安装。

## 开发

```sh
pnpm --filter @onenightcarnival/dsh-evolve run typecheck
pnpm --filter @onenightcarnival/dsh-evolve run test
pnpm --filter @onenightcarnival/dsh-evolve run build
```

版本库的 git 实现随包内联，不依赖系统安装的 git。
