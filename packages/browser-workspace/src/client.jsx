import styles from './workspace.css'
import { BrowserPanel } from './BrowserPanel.jsx'

const ID = '@onenightcarnival/dsh-browser-workspace'
const KIND = 'isolatedBrowser'
const SLOT = 'sidebar.right.pane.tab'
export const inject = ['connection', 'locale', 'slots', 'sidebarRightTabs', 'sidebarRight', 'conversation', 'sessions']

const zh = {
  title: '浏览器工作区',
  back: '后退',
  forward: '前进',
  reload: '刷新',
  address: '搜索或输入网址',
  newTab: '新建网页标签',
  nextTab: '切换到下一个标签',
  guide: '在当前会话的独立 Chromium 中浏览和标注网页',
  annotate: '标注网页',
  agent: '允许 Agent 操作',
  shared: '收回 Agent 控制',
  paste: '粘贴到 Chrome',
  localCopy: '复制到本机',
  clipboard: '剪贴板',
  more: '更多浏览器操作',
  find: '在网页中查找',
  print: '打印为 PDF',
  zoom: '缩放',
  zoomOut: '缩小',
  zoomIn: '放大',
  resetZoom: '恢复 100%',
  devices: '设备工具栏',
  phone: '手机',
  tablet: '平板',
  desktop: '桌面',
  rotate: '旋转',
  auto: '自适应',
  screenshot: '截取屏幕截图',
  downloads: '下载',
  history: '历史记录',
  settings: '浏览器设置',
  closeTab: '关闭标签',
  input: '网页键盘输入',
  openLink: '在新标签打开链接',
  noMatch: '没有匹配项',
  clearHistory: '清空历史记录',
  empty: '暂无下载',
  ready: '保存到本机',
  pending: '下载中',
  failedDownload: '下载失败',
  resetDisplay: '恢复默认显示',
  loading: '正在启动浏览器，首次使用可能需要下载 Chromium…',
  reconnect: '重新连接',
  disconnected: '浏览器连接已中断',
  region: '页面区域',
  pageSnapshot: '标注时的网页',
  drawHint: '点选元素或拖框标注',
  comment: '你希望如何修改？',
  quote: '加入聊天草稿',
  cancel: '取消',
  failed: '当前草稿正忙，请重试。',
  webOnly: '打开一个网页后即可标注。',
  changed: '网页已变化，请重新标注。',
  noElement: '此处没有可引用的元素，可拖框选择区域。',
}
const en = {
  title: 'Browser workspace',
  back: 'Back',
  forward: 'Forward',
  reload: 'Reload',
  address: 'Search or enter a URL',
  newTab: 'New web tab',
  nextTab: 'Next tab',
  guide: 'Browse and annotate in this session’s isolated Chromium',
  annotate: 'Annotate page',
  agent: 'Allow agent control',
  shared: 'Take back control',
  paste: 'Paste into Chrome',
  localCopy: 'Copy to computer',
  clipboard: 'Clipboard',
  more: 'More browser actions',
  find: 'Find in page',
  print: 'Print to PDF',
  zoom: 'Zoom',
  zoomOut: 'Zoom out',
  zoomIn: 'Zoom in',
  resetZoom: 'Reset to 100%',
  devices: 'Device toolbar',
  phone: 'Phone',
  tablet: 'Tablet',
  desktop: 'Desktop',
  rotate: 'Rotate',
  auto: 'Fit to pane',
  screenshot: 'Take screenshot',
  downloads: 'Downloads',
  history: 'History',
  settings: 'Browser settings',
  closeTab: 'Close tab',
  input: 'Page keyboard input',
  openLink: 'Open link in new tab',
  noMatch: 'No matches',
  clearHistory: 'Clear history',
  empty: 'No downloads',
  ready: 'Save locally',
  pending: 'Downloading',
  failedDownload: 'Download failed',
  resetDisplay: 'Reset display',
  loading: 'Starting the browser. Chromium may need to download on first use…',
  reconnect: 'Reconnect',
  disconnected: 'Browser disconnected',
  region: 'Page region',
  pageSnapshot: 'Page at annotation time',
  drawHint: 'Click an element or drag to mark an area',
  comment: 'What would you like to change?',
  quote: 'Add to chat draft',
  cancel: 'Cancel',
  failed: 'The draft is busy. Try again.',
  webOnly: 'Open a web page to annotate it.',
  changed: 'The page changed. Start a new annotation.',
  noElement: 'No element here. Drag to select an area.',
}

async function rpc(session, payload, signal) {
  const response = await fetch('./api/browser-workspace', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: { 'content-type': 'application/json', 'x-dsh-workspace': '1' },
    body: JSON.stringify({ ...payload, session }),
  })
  if (response.ok && payload.op === 'download') return response.blob()
  const data = await response.json()
  if (!response.ok) throw Error(data.error || 'HTTP ' + response.status)
  return data
}

function WorkspaceIcon({ size = 26, className }) {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 24 24" fill="none" stroke="#498DEB" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="M3 9h18M9 9v10.5" />
      <path d="m12.5 12 5.5 2-2.5 1-1 2.5z" fill="#498DEB" stroke="none" />
    </svg>
  )
}

export function apply(ctx) {
  const ns = 'browserWorkspace'
  const openStream = (session, language) => ctx.connection.openWebSocket(
    '/api/browser-workspace/stream?' + new URLSearchParams({ session, language }),
  )
  ctx.effect(() => ctx.locale.register(ns, { zh, en }))
  const t = ctx.locale.bind(ns)
  ctx.effect(() => {
    const tag = document.createElement('style')
    tag.textContent = styles
    document.head.appendChild(tag)
    return () => tag.remove()
  })
  ctx.effect(() =>
    ctx.sidebarRightTabs.register({
      id: ID,
      kind: KIND,
      title: () => t('title'),
      guide: [{ id: 'open', order: 31, icon: WorkspaceIcon, title: () => t('title'), description: () => t('guide') }],
    }),
  )
  const append = (id, prompt, file) => {
    const binding = ctx.sessions.binding(id)
    if (!binding) return false
    const service = ctx.conversation
    const shell = service.input.for(binding.ctx)
    const drafts = service.createDrafts(id, [file], binding.session.getSnapshot().subagent === null)
    let accepted = false
    try {
      if (!shell.addAttachments(drafts.map((draft) => draft.id))) return false
      accepted = service.input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'append' }) === 'applied'
      return accepted
    } finally {
      if (!accepted) {
        for (const draft of drafts) shell.removeAttachment(draft.id)
        service.releaseDraftAttachments(drafts)
      }
    }
  }
  ctx.effect(() =>
    ctx.slots.inject(SLOT, () =>
      ctx.slots.register(
        {
          name: SLOT,
          key: ID,
          locale: ns,
          inject: () => ({ append }),
        },
        (props) => <BrowserPanel key={props.sessionId} {...props} rpc={rpc} openStream={openStream} />,
      ),
    ),
  )
  ctx.effect(() =>
    ctx.sidebarRight.registerCloseHandler(KIND, (id) => {
      void rpc(id, { op: 'close' }).catch(() => {})
    }),
  )
}
