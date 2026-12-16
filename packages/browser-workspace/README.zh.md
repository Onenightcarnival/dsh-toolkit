# DSH 浏览器工作区

DSH Web 和官方桌面客户端的右侧栏插件。宿主按需启动无头 Chromium，每个会话使用独立的临时浏览上下文。CDP 采集网页画面，DSH 的连接服务选择宿主地址并通过已认证的 WebSocket 传输画面。安装包包含 Playwright Core 和界面资源。

## 安装

适用版本为 DSH 0.3.x（自 0.3.0-rc.1 起）。官方桌面客户端使用 `desktop` 配置，启动器可安装本地插件包。Web 版在安装包目录执行以下命令。安装后在会话右侧栏打开「浏览器工作区」。全家桶已包含此功能。

```sh
dsh plugin --profile web add file:./onenightcarnival-dsh-browser-workspace-0.10.3.tgz
dsh web
```

插件优先使用配置指定的可执行文件，其次查找宿主的 Chrome、Edge 或 Chromium 和 Playwright 缓存。缺少浏览器时首次打开会下载 Chromium 到 Playwright 缓存。离线安装可预先安装浏览器并设置环境变量 `DSH_BROWSER_EXECUTABLE`。Linux 宿主需提供 Chromium 运行库、字体、普通用户及支持 Chromium 沙箱的系统环境。

## 使用

- 地址栏支持 HTTP(S) 网址与关键词搜索。Ctrl+L 聚焦地址栏。开发服务的 localhost 指向 DSH 所在环境。
- 「标注网页」支持点选元素和拖框。裁剪后的 PNG、网址、坐标和备注追加至当前聊天草稿。Esc 退出。
- 「更多」提供查找、打印为 PDF、缩放、设备尺寸、PNG 截图、下载、会话历史、工作区设置、标签和剪贴板操作。下载列表中的文件可保存到本机。设备尺寸以 CSS 像素计。
- 每个会话单独授予 Agent 权限。工具前缀为 `workspace_browser_`，支持 `read`、`navigate`、`activate`、`fill`、`screenshot`。图片投递取决于当前模型的图像输入能力。
- 收起侧栏保留网页。显式关闭工作区、会话空闲超时、插件卸载或 DSH 进程结束时释放临时浏览数据。隔离范围为 Cookie、站点数据和会话权限。浏览器网络连接使用 DSH 宿主网络。

## 配置

Web profile 的 `cordis.patch.yml` 顶层数组支持以下配置。空闲超时单位为秒。

```yaml
- id: browser-workspace
  config:
    autoInstall: true
    maxSessions: 4
    idleTimeout: 3600
    # executablePath: /usr/bin/chromium
```

## 构建

在仓库根目录安装依赖后，在本包目录执行 `pnpm pack --pack-destination dist`。打包前自动构建插件，并将打包依赖及复制的 Playwright Core 的许可证和声明汇总到安装包的 `THIRD_PARTY_LICENSES.txt`。Playwright 原始许可证和第三方声明随包位于 `lib/driver/`。
