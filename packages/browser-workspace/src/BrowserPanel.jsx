import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  IconEditOutlineRegular,
  IconEllipsisOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { Annotation } from './Annotation.jsx'
import { BrowserMenu, levels } from './BrowserMenu.jsx'
import { Viewport } from './Viewport.jsx'

function save(blob, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

function addressUrl(value) {
  if (/^https?:\/\//i.test(value)) return value
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])([:/?#]|$)/i.test(value)) return 'http://' + value
  if (/^[^\s/]+\.[^\s/]+(?:[/?#]\S*)?$/.test(value)) return 'https://' + value
  return 'https://www.google.com/search?q=' + encodeURIComponent(value)
}

export function BrowserPanel({ sessionId, t, useTabInfo, rpc, append, openStream }) {
  const visible = useTabInfo().tab.visible
  const surface = useRef(null),
    mount = useRef(null),
    canvas = useRef(null),
    keys = useRef(null)
  const addressBox = useRef(null),
    trigger = useRef(null),
    menu = useRef(null)
  const queue = useRef(Promise.resolve())
  const stream = useRef(null)
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [state, setState] = useState(null)
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [more, setMore] = useState(false)
  const [annotating, setAnnotating] = useState(false)
  const [panel, setPanel] = useState('')
  const [selected, setSelected] = useState('')
  const [query, setQuery] = useState('')
  const [notFound, setNotFound] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [device, setDevice] = useState(null)
  const [zoom, setZoom] = useState(100)
  const [link, setLink] = useState(null)
  const ready = status === 'ready'
  const active = state?.epoch
  const width = device?.width || Math.max(100, Math.min(4096, Math.round((size.width * 100) / zoom)))
  const height = device?.height || Math.max(80, Math.min(4096, Math.round((size.height * 100) / zoom)))
  const scale = Math.min(size.width / width, size.height / height)
  const layout = { width: width * scale, height: height * scale }
  function focus() {
    keys.current?.focus({ preventScroll: true })
  }
  function finish() {
    setAnnotating(false)
    setPanel('')
    setLink(null)
    focus()
  }
  function select(text) {
    setSelected(text)
    if (keys.current) {
      keys.current.value = text
      if (text) keys.current.select()
    }
  }
  function send(payload) {
    const socket = stream.current
    if (!ready || !socket) return Promise.resolve(null)
    const request = () => stream.current === socket ? rpc(sessionId, { tabId: active, ...payload }) : null
    const task = queue.current.then(request)
    queue.current = task.catch((err) => {
      if (stream.current === socket) setError(err.message)
      return null
    })
    return queue.current
  }
  useEffect(() => {
    if (!visible) return
    let disposed = false
    let current
    let latest
    let drawing = false
    setStatus('loading')
    setError('')
    setMore(false)
    setPanel('')
    setAnnotating(false)
    setState(null)
    setLink(null)
    let socket
    try {
      socket = openStream(sessionId, document.documentElement.lang || navigator.language)
    } catch (err) {
      setStatus('disconnected')
      setError(err.message)
      return
    }
    async function paint() {
      if (drawing) return
      drawing = true
      try {
        while (latest && !disposed) {
          const data = latest
          latest = null
          const image = new Image()
          image.src = 'data:image/jpeg;base64,' + data.frame
          await image.decode()
          const dest = canvas.current
          if (disposed || !dest || current !== data.epoch) continue
          if (dest.width !== image.width) dest.width = image.width
          if (dest.height !== image.height) dest.height = image.height
          dest.getContext('2d').drawImage(image, 0, 0)
        }
      } catch (err) {
        if (!disposed) setError(err.message)
      } finally {
        drawing = false
      }
    }
    socket.addEventListener('message', (event) => {
      if (disposed) return
      const data = JSON.parse(event.data)
      if (data.type === 'error') {
        setError(data.message)
        return
      }
      if (data.type === 'state') {
        if (current !== data.epoch) {
          current = data.epoch
          latest = null
          const el = canvas.current
          el?.getContext('2d').clearRect(0, 0, el.width, el.height)
          setAnnotating(false)
          select('')
        }
        stream.current = socket
        setState(data)
        setStatus('ready')
      }
      if (data.type === 'frame' && data.epoch === current) {
        latest = data
        void paint()
      }
    })
    socket.addEventListener('close', () => {
      if (disposed) return
      stream.current = null
      setStatus('disconnected')
    })
    return () => {
      disposed = true
      stream.current = null
      socket.close()
    }
  }, [visible, retry, sessionId, openStream])
  useLayoutEffect(() => {
    if (!visible) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setSize({ width, height })
    })
    observer.observe(surface.current)
    return () => observer.disconnect()
  }, [visible])
  useEffect(() => {
    if (!visible || !ready || !size.width || !active) return
    const timer = setTimeout(() => void send({ op: 'resize', width, height }), 80)
    return () => clearTimeout(timer)
  }, [active, visible, ready, width, height])
  useEffect(() => {
    if (!editing) setAddress(state?.url === 'about:blank' ? '' : state?.url || '')
  }, [state?.url, editing, active])
  useEffect(() => {
    if (!visible) return
    const escape = (e) => {
      if (e.key !== 'Escape' || !(more || annotating || panel || link)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (more) {
        setMore(false)
        trigger.current?.focus()
      } else finish()
    }
    const dismiss = (e) => {
      if (!menu.current?.contains(e.target) && !trigger.current?.contains(e.target)) setMore(false)
    }
    document.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('keydown', escape, true)
    }
  }, [visible, more, annotating, panel, link])
  async function navigate(op, url) {
    setEditing(false)
    setError('')
    finish()
    setMore(false)
    const result = await send({ op, url })
    if (result?.url) setAddress(result.url === 'about:blank' ? '' : result.url)
  }
  function changeZoom(direction) {
    setZoom((value) => (direction === 0 ? 100 : levels[levels.indexOf(value) + direction] || value))
  }
  function preview(next) {
    setDevice(next)
    setMore(false)
    finish()
  }
  async function run(name) {
    setMore(false)
    setError('')
    setLink(null)
    try {
      switch (name) {
        case 'address':
          addressBox.current?.focus()
          addressBox.current?.select()
          break
        case 'agent':
        case 'shared':
          await send({ op: 'agent', enabled: !state.agentAllowed })
          break
        case 'localCopy':
          await navigator.clipboard.writeText(selected)
          break
        case 'paste':
          await send({ op: 'text', text: await navigator.clipboard.readText() })
          focus()
          break
        case 'find':
        case 'downloads':
        case 'history':
        case 'settings':
          setPanel(name)
          setNotFound(false)
          break
        case 'screenshot':
        case 'print': {
          const pdf = name === 'print'
          const result = await send({ op: pdf ? 'pdf' : 'screenshot' })
          if (!result) return
          const bytes = Uint8Array.from(atob(pdf ? result.data : result.image), (c) => c.charCodeAt(0))
          save(
            new Blob([bytes], { type: pdf ? 'application/pdf' : 'image/png' }),
            'browser-' + Date.now() + (pdf ? '.pdf' : '.png'),
          )
          break
        }
        case 'newTab':
          await navigate('newTab')
          addressBox.current?.focus()
          break
        case 'closeTab':
          await send({ op: name, id: active })
          break
        case 'nextTab': {
          const index = state.tabs.findIndex((tab) => tab.id === active)
          await send({ op: 'selectTab', id: state.tabs[(index + 1) % state.tabs.length].id })
          break
        }
        case 'zoomIn':
          changeZoom(1)
          break
        case 'zoomOut':
          changeZoom(-1)
          break
        case 'resetZoom':
          changeZoom(0)
          break
      }
    } catch (err) {
      setError(err.message)
    }
  }
  async function find(backward) {
    if (!query) return
    const data = await send({ op: 'find', text: query, backward })
    setNotFound(data && !data.found)
  }
  async function download(item) {
    const file = await send({ op: 'download', id: item.id })
    if (file) save(file, item.name)
  }
  const locked = !ready || annotating
  return (
    <section className="dsh-bw">
      <div className="dsh-bw-actions" role="group" aria-label={t('title')}>
        <button
          className="dsh-bw-icon"
          disabled={locked || !state?.back}
          aria-label={t('back')}
          title={t('back')}
          onClick={() => navigate('back')}
        >
          <IconChevronLeftOutlineRegular size={17} />
        </button>
        <button
          className="dsh-bw-icon"
          disabled={locked || !state?.forward}
          aria-label={t('forward')}
          title={t('forward')}
          onClick={() => navigate('forward')}
        >
          <IconChevronRightOutlineRegular size={17} />
        </button>
        <button
          className="dsh-bw-icon"
          disabled={locked}
          aria-label={t('reload')}
          title={t('reload')}
          onClick={() => navigate('reload')}
        >
          <IconRefreshOutlineRegular size={16} />
        </button>
        <button
          className="dsh-bw-mark-button"
          disabled={!ready}
          aria-pressed={annotating}
          aria-label={t('annotate')}
          title={t('annotate')}
          onClick={() => {
            setPanel('')
            setMore(false)
            if (annotating) finish()
            else setAnnotating(true)
          }}
        >
          <IconEditOutlineRegular size={16} />
          <span>{t('annotate')}</span>
        </button>
        <form
          className="dsh-bw-location"
          onSubmit={(e) => {
            e.preventDefault()
            if (address.trim()) void navigate('navigate', addressUrl(address.trim()))
          }}
        >
          <input
            ref={addressBox}
            value={address}
            disabled={locked}
            aria-label={t('address')}
            placeholder={t('address')}
            autoComplete="off"
            spellCheck={false}
            onFocus={(e) => {
              setEditing(true)
              e.target.select()
            }}
            onBlur={() => setEditing(false)}
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') focus()
            }}
          />
        </form>
        <button
          ref={trigger}
          className="dsh-bw-icon"
          aria-expanded={more}
          aria-label={t('more')}
          title={t('more')}
          disabled={!ready}
          onClick={() => {
            setMore(!more)
            setPanel('')
          }}
        >
          <IconEllipsisOutlineRegular size={17} />
        </button>
        {more && (
          <div ref={menu} className="dsh-bw-menu" role="group" aria-label={t('more')}>
            <BrowserMenu
              t={t}
              disabled={locked}
              agent={state.agentAllowed}
              copied={selected}
              zoom={zoom}
              changeZoom={changeZoom}
              device={device}
              setDevice={preview}
              run={run}
            />
          </div>
        )}
      </div>
      {status !== 'ready' && (
        <div className="dsh-bw-message" role="status">
          {t(status)}{' '}
          {status === 'disconnected' && <button onClick={() => setRetry((n) => n + 1)}>{t('reconnect')}</button>}
        </div>
      )}
      {error && (
        <div className="dsh-bw-message" role="alert">
          {error}
          <button onClick={() => setError('')}>×</button>
        </div>
      )}
      {ready && state.tabs.length > 1 && (
        <nav className="dsh-bw-tabs">
          {state.tabs.map((tab) => (
            <div key={tab.id}>
              <button
                aria-current={tab.id === active ? 'page' : undefined}
                title={tab.url}
                onClick={() => send({ op: 'selectTab', id: tab.id })}
              >
                {tab.title || (tab.url === 'about:blank' ? t('newTab') : tab.url)}
              </button>
              <button aria-label={t('closeTab')} onClick={() => send({ op: 'closeTab', id: tab.id })}>
                ×
              </button>
            </div>
          ))}
        </nav>
      )}
      <div className="dsh-bw-surface" ref={surface}>
        {device && (
          <div className="dsh-bw-device-status">
            <span>
              {t(device.name)} · {device.width} × {device.height}
            </span>
            <button onClick={() => preview({ ...device, width: device.height, height: device.width })}>
              {t('rotate')}
            </button>
            <button onClick={() => preview(null)}>{t('auto')}</button>
          </div>
        )}
        <div
          className="dsh-bw-native"
          ref={mount}
          onPointerDown={() => {
            setLink(null)
            setPanel('')
          }}
        >
          <Viewport
            canvas={canvas}
            keys={keys}
            send={send}
            select={select}
            openMenu={setLink}
            command={run}
            tabId={ready ? active : null}
            layout={layout}
            t={t}
          />
        </div>
        {link && (
          <div className="dsh-bw-popover">
            <button
              onClick={() => {
                void send({ op: 'link', ...link })
                setLink(null)
              }}
            >
              {t('openLink')}
            </button>
            {selected && <button onClick={() => run('localCopy')}>{t('localCopy')}</button>}
          </div>
        )}
        {panel && (
          <div className="dsh-bw-popover">
            <header>
              <strong>{t(panel)}</strong>
              <button onClick={finish}>×</button>
            </header>
            {panel === 'find' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void find(false)
                }}
              >
                <input value={query} onChange={(e) => setQuery(e.target.value)} autoFocus aria-label={t('find')} />
                <button type="button" onClick={() => find(true)}>
                  ↑
                </button>
                <button>↓</button>
                {notFound && <span>{t('noMatch')}</span>}
              </form>
            )}
            {panel === 'history' && (
              <>
                {state.visits.map((url) => (
                  <button key={url} onClick={() => navigate('navigate', url)}>
                    {url}
                  </button>
                ))}
                <button onClick={() => send({ op: 'clearHistory' })}>{t('clearHistory')}</button>
              </>
            )}
            {panel === 'downloads' && (
              <>
                {!state.downloads.length && <span>{t('empty')}</span>}
                {state.downloads.map((item) => (
                  <button key={item.id} disabled={item.status !== 'ready'} onClick={() => download(item)}>
                    {item.name} · {t(item.status)}
                  </button>
                ))}
              </>
            )}
            {panel === 'settings' && (
              <>
                <button aria-pressed={state.agentAllowed} onClick={() => run('agent')}>
                  {t(state.agentAllowed ? 'shared' : 'agent')}
                </button>
                <button
                  onClick={() => {
                    setZoom(100)
                    preview(null)
                  }}
                >
                  {t('resetDisplay')}
                </button>
                <button onClick={() => run('history')}>{t('history')}</button>
                <button onClick={() => run('downloads')}>{t('downloads')}</button>
              </>
            )}
          </div>
        )}
        {visible && annotating && ready && (
          <Annotation sessionId={sessionId} rpc={rpc} t={t} append={append} close={finish} mount={mount} />
        )}
      </div>
    </section>
  )
}
