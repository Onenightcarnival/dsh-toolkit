import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { launchBrowser } from './launcher.js'
import { perform, httpUrl } from './actions.js'

function historyState(tab) {
  return tab.cdp.send('Page.getNavigationHistory').then(({ currentIndex, entries }) => ({
    back: currentIndex > 0,
    forward: currentIndex + 1 < entries.length,
  }))
}

function send(workspace, data) {
  const payload = JSON.stringify(data)
  for (const socket of workspace.clients) {
    if (socket.readyState !== 1) continue
    if (data.type === 'frame' && socket.bufferedAmount > 1024 * 1024) {
      socket.latestFrame = payload
      if (!socket.flushTimer)
        socket.flushTimer = setInterval(() => {
          if (socket.readyState !== 1 || socket.bufferedAmount <= 1024 * 1024) {
            clearInterval(socket.flushTimer)
            socket.flushTimer = null
            if (socket.readyState === 1 && socket.latestFrame) socket.send(socket.latestFrame)
            socket.latestFrame = null
          }
        }, 60)
    } else {
      if (data.type === 'frame') socket.latestFrame = null
      socket.send(payload)
    }
  }
}

function publish(ws) {
  const tab = ws.active
  if (!tab || ws.closed) return
  send(ws, {
    type: 'state',
    epoch: tab.id,
    url: tab.page.url(),
    ...tab.history,
    agentAllowed: ws.agentAllowed,
    tabs: [...ws.tabs.values()].map(t => ({ id: t.id, url: t.page.url(), title: t.title })),
    downloads: [...ws.downloads.values()].map(({ id, name, status }) => ({ id, name, status })),
    visits: [...ws.visits].reverse(),
  })
}

async function refresh(ws, tab) {
  if (ws.closed || tab.page.isClosed()) return
  const [history, title] = await Promise.all([historyState(tab), tab.page.title()])
  tab.history = history
  tab.title = title
  publish(ws)
}

async function screencast(ws, tab, enabled) {
  if (!tab?.cdp || tab.page.isClosed() || tab.streaming === enabled) return
  tab.streaming = enabled
  try {
    if (enabled) await tab.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 })
    else await tab.cdp.send('Page.stopScreencast')
  } catch (error) {
    tab.streaming = !enabled
    if (!tab.page.isClosed()) throw error
  }
}

async function activate(ws, tab) {
  const previous = ws.active
  ws.active = tab
  if (previous !== tab) await screencast(ws, previous, false)
  await tab.ready
  if (ws.active !== tab || tab.page.isClosed()) return
  await tab.page.bringToFront()
  await tab.page.setViewportSize(ws.viewport)
  await refresh(ws, tab)
  if (ws.clients.size) {
    await screencast(ws, tab, true)
    const frame = await tab.page.screenshot({ type: 'jpeg', quality: 85, timeout: 5000 })
    if (ws.active === tab) send(ws, { type: 'frame', epoch: tab.id, frame: frame.toString('base64') })
  }
}

function trackPage(ws, page) {
  const tab = { id: randomUUID(), page, title: '', history: {}, streaming: false }
  ws.tabs.set(tab.id, tab)
  tab.ready = ws.context.newCDPSession(page).then((cdp) => {
    tab.cdp = cdp
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      if (tab === ws.active && tab.streaming) send(ws, { type: 'frame', epoch: tab.id, frame: data })
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    })
  })
  const update = () => tab.ready.then(() => refresh(ws, tab)).catch(() => {})
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return
    const url = frame.url()
    if (/^https?:/.test(url)) {
      ws.visits.delete(url)
      ws.visits.add(url)
      if (ws.visits.size > 100) ws.visits.delete(ws.visits.values().next().value)
    }
    update()
  })
  page.on('domcontentloaded', update)
  page.on('load', update)
  page.on('download', async (download) => {
    const id = randomUUID()
    const entry = { id, name: download.suggestedFilename(), download, status: 'pending' }
    ws.downloads.set(id, entry)
    publish(ws)
    entry.status = (await download.failure().catch(() => true)) ? 'failedDownload' : 'ready'
    publish(ws)
  })
  page.on('close', () => {
    ws.tabs.delete(tab.id)
    if (ws.closed) return
    if (ws.active !== tab) {
      publish(ws)
      return
    }
    ws.active = null
    const next = [...ws.tabs.values()].at(-1)
    if (next) void activate(ws, next).catch(() => {})
    else void ws.context.newPage().catch(() => {})
  })
  tab.opened = activate(ws, tab)
  tab.opened.catch(() => {
    if (!ws.closed) send(ws, { type: 'error', message: 'Page unavailable' })
  })
}

async function openTab(ws, url) {
  const page = await ws.context.newPage()
  const target = [...ws.tabs.values()].find(tab => tab.page === page)
  await target.opened
  if (url) await page.goto(httpUrl(url), { waitUntil: 'commit', timeout: 15000 })
  return { url: page.url() }
}

async function createWorkspace(browser, language) {
  const context = await browser.newContext({
    viewport: { width: 900, height: 650 },
    locale: language?.startsWith('zh') ? 'zh-CN' : 'en-US',
    acceptDownloads: true,
    serviceWorkers: 'allow',
  })
  const ws = {
    context,
    closed: false,
    clients: new Set(),
    tabs: new Map(),
    downloads: new Map(),
    visits: new Set(),
    viewport: { width: 900, height: 650 },
    agentAllowed: false,
    queue: Promise.resolve(),
  }
  context.on('page', page => trackPage(ws, page))
  try {
    await openTab(ws)
    return ws
  } catch (error) {
    await context.close()
    throw error
  }
}

async function run(ws, a) {
  if (ws.closed) throw Error('Browser session closed')
  if (a.agent && !ws.agentAllowed) throw Error('Enable agent control in the browser workspace first')
  if (a.op === 'agent') {
    ws.agentAllowed = a.enabled === true
    publish(ws)
    return { agentAllowed: ws.agentAllowed }
  }
  if (a.op === 'newTab') return openTab(ws, a.url)
  if (a.op === 'selectTab' || a.op === 'closeTab') {
    const target = ws.tabs.get(a.id)
    if (!target) throw Error('Tab closed')
    if (a.op === 'selectTab') await activate(ws, target)
    else if (ws.tabs.size === 1) await target.page.goto('about:blank')
    else await target.page.close()
    return {}
  }
  if (a.op === 'clearHistory') {
    ws.visits.clear()
    publish(ws)
    return {}
  }
  const tab = ws.active
  if (!tab || (a.tabId && tab.id !== a.tabId)) throw Error('The active tab changed')
  await tab.ready
  if (a.op === 'frame') return { epoch: tab.id, url: tab.page.url(), viewport: tab.page.viewportSize() }
  if (a.op === 'resize') {
    const width = Math.round(a.width),
      height = Math.round(a.height)
    if (!(width >= 100 && width <= 4096 && height >= 80 && height <= 4096)) throw Error('Invalid viewport')
    ws.viewport = { width, height }
    if (tab.page.viewportSize().width !== width || tab.page.viewportSize().height !== height)
      await tab.page.setViewportSize(ws.viewport)
    return {}
  }
  if (a.op === 'link') {
    const href = await tab.page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('a[href]')?.href, {
      x: a.x,
      y: a.y,
    })
    if (!href) throw Error('No link at this point')
    return openTab(ws, httpUrl(href))
  }
  if (a.op === 'download') {
    const entry = ws.downloads.get(a.id)
    if (!entry || entry.status !== 'ready') throw Error('Download unavailable')
    return { stream: createReadStream(await entry.download.path()), name: entry.name }
  }
  return perform(tab, a)
}

export function createRuntime(config = {}) {
  const entries = new Map()
  const shutdown = new AbortController()
  let browserPromise
  function browser() {
    if (!browserPromise) {
      browserPromise = launchBrowser(config, shutdown.signal)
        .then((instance) => {
          instance.once('disconnected', () => {
            browserPromise = undefined
            for (const id of entries.keys()) void release(id)
          })
          return instance
        })
        .catch((error) => {
          browserPromise = undefined
          throw error
        })
    }
    return browserPromise
  }
  async function release(id) {
    const entry = entries.get(id)
    if (!entry) return
    entries.delete(id)
    const ws = await entry.ready.catch(() => null)
    if (!ws) return
    ws.closed = true
    for (const socket of ws.clients) socket.close()
    await ws.context.close().catch(() => {})
  }
  function acquire(id, language) {
    if (shutdown.signal.aborted) throw Error('Browser service closed')
    if (typeof id !== 'string' || !id || id.length > 512) throw Error('Invalid session')
    let entry = entries.get(id)
    if (!entry) {
      if (entries.size >= (config.maxSessions ?? 4)) throw Error('Browser workspace limit reached')
      entry = { ready: browser().then(b => createWorkspace(b, language)), used: Date.now() }
      entries.set(id, entry)
      entry.ready.catch(() => {
        if (entries.get(id) === entry) entries.delete(id)
      })
    }
    entry.used = Date.now()
    return entry.ready
  }
  const expiry = setInterval(() => {
    for (const [id, entry] of entries) {
      if (Date.now() - entry.used > (config.idleTimeout ?? 3600) * 1000) void release(id)
    }
  }, 60000)
  expiry.unref()
  async function call(a, signal) {
    if (a.op === 'close') {
      await release(a.session)
      return { closed: true }
    }
    if (!entries.has(a.session)) throw Error('Open this session’s browser workspace first')
    const ws = await acquire(a.session)
    if (a.op === 'agent' && !a.enabled) ws.agentAllowed = false
    const task = ws.queue.then(() => {
      signal?.throwIfAborted()
      return run(ws, a)
    })
    ws.queue = task.catch(() => {})
    return task
  }
  async function attach(id, language, socket) {
    const ws = await acquire(id, language)
    if (socket.readyState !== 1 || ws.closed) {
      socket.close()
      return
    }
    ws.clients.add(socket)
    socket.on('close', () => {
      ws.clients.delete(socket)
      if (!ws.clients.size) void screencast(ws, ws.active, false).catch(() => {})
    })
    socket.on('pong', () => {
      const entry = entries.get(id)
      if (entry) entry.used = Date.now()
    })
    const attachTask = ws.queue.then(() => activate(ws, ws.active))
    ws.queue = attachTask.catch(() => {})
    await attachTask
  }
  async function dispose() {
    shutdown.abort()
    clearInterval(expiry)
    await Promise.all([...entries.keys()].map(release))
    const b = await browserPromise?.catch(() => null)
    await b?.close().catch(() => {})
  }
  return { call, attach, dispose }
}
