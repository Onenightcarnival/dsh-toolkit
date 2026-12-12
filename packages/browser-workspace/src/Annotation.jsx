import { useEffect, useRef, useState } from 'react'
import { IconCloseOutlineRegular, IconSendOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

const bounds = (a, b) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
})

function clip(rect, width, height) {
  const x = Math.max(0, Math.min(width - 1, Math.floor(rect.x)))
  const y = Math.max(0, Math.min(height - 1, Math.floor(rect.y)))
  return {
    x,
    y,
    width: Math.max(1, Math.min(width - x, Math.ceil(rect.x + rect.width) - x)),
    height: Math.max(1, Math.min(height - y, Math.ceil(rect.y + rect.height) - y)),
  }
}

async function screenshotFile(image, rect) {
  const canvas = document.createElement('canvas')
  canvas.width = rect.width
  canvas.height = rect.height
  canvas.getContext('2d').drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw Error('PNG unavailable')
  return new File([blob], 'browser-selection.png', { type: 'image/png' })
}

export function Annotation({ sessionId, rpc, t, append, close, mount }) {
  const image = useRef(null)
  const start = useRef(null)
  const sequence = useRef(0)
  const busy = useRef(false)
  const [shot, setShot] = useState(null)
  const [display, setDisplay] = useState(null)
  const [outline, setOutline] = useState(null)
  const [target, setTarget] = useState(null)
  const [comment, setComment] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState('')

  useEffect(() => {
    if (!target) return
    const url = URL.createObjectURL(target.file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [target])

  useEffect(() => {
    const abort = new AbortController()
    async function open() {
      const before = await rpc(sessionId, { op: 'frame' }, abort.signal)
      if (!/^https?:/.test(before.url)) throw Error(t('webOnly'))
      const snap = await rpc(sessionId, { op: 'screenshot', tabId: before.epoch }, abort.signal)
      if (snap.url !== before.url) throw Error(t('changed'))
      const bitmap = new Image()
      bitmap.src = 'data:image/png;base64,' + snap.image
      await bitmap.decode()
      if (!abort.signal.aborted)
        setShot({ src: bitmap.src, url: snap.url, id: before.epoch, width: bitmap.width, height: bitmap.height })
    }
    open().catch((err) => {
      if (!abort.signal.aborted) setError(err.message)
    })
    return () => {
      abort.abort()
      sequence.current++
    }
  }, [sessionId, rpc, t, mount])

  useEffect(() => {
    if (!shot) return
    const host = mount.current
    const canvas = host?.querySelector('canvas')
    if (!canvas) return
    const align = () => {
      const desktop = canvas.getBoundingClientRect()
      const parent = host.parentElement.getBoundingClientRect()
      setDisplay({
        left: desktop.left - parent.left,
        top: desktop.top - parent.top,
        width: desktop.width,
        height: desktop.height,
      })
    }
    const observer = new ResizeObserver(align)
    observer.observe(host)
    observer.observe(canvas)
    align()
    return () => observer.disconnect()
  }, [shot, mount])

  function point(event) {
    const r = image.current.getBoundingClientRect()
    return {
      x: ((event.clientX - r.left) * shot.width) / r.width,
      y: ((event.clientY - r.top) * shot.height) / r.height,
    }
  }
  function pick(at) {
    return rpc(sessionId, { op: 'pick', tabId: shot.id, ...at }).then((data) => {
      if (data.url !== shot.url) throw Error(t('changed'))
      return data.element
    })
  }
  const lastHover = useRef(0)
  function move(event) {
    if (target || busy.current) return
    const at = point(event)
    if (start.current) {
      setOutline(bounds(start.current, at))
      return
    }
    if (performance.now() - lastHover.current < 90) return
    lastHover.current = performance.now()
    const n = ++sequence.current
    pick(at)
      .then((el) => {
        if (n === sequence.current) setOutline(el?.rect || null)
      })
      .catch(() => {})
  }
  async function up(event) {
    if (!start.current || busy.current) return
    let rect = bounds(start.current, point(event))
    const at = point(event)
    start.current = null
    busy.current = true
    const n = ++sequence.current
    try {
      let label = t('region')
      if (rect.width < 4 && rect.height < 4) {
        const el = await pick(at)
        if (!el) throw Error(t('noElement'))
        rect = el.rect
        label = el.label || el.tag
      }
      rect = clip(rect, shot.width, shot.height)
      const file = await screenshotFile(image.current, rect)
      if (sequence.current !== n) return
      setError('')
      setOutline(rect)
      setTarget({ rect, label, file })
    } catch (err) {
      if (sequence.current === n) setError(err.message)
    } finally {
      busy.current = false
    }
  }
  function save(event) {
    event.preventDefault()
    if (!target || saving) return
    setSaving(true)
    try {
      const { x, y, width, height } = target.rect
      const text = [
        shot.url,
        target.label,
        `${shot.width} × ${shot.height} · (${x}, ${y}) ${width} × ${height}`,
        comment.trim(),
      ]
        .filter(Boolean)
        .join('\n')
      if (!append(sessionId, text, target.file)) throw Error(t('failed'))
      close()
    } catch (err) {
      setSaving(false)
      setError(err.message)
    }
  }
  const mark =
    outline && shot
      ? {
          left: (100 * outline.x) / shot.width + '%',
          top: (100 * outline.y) / shot.height + '%',
          width: (100 * outline.width) / shot.width + '%',
          height: (100 * outline.height) / shot.height + '%',
        }
      : null
  return (
    <div className="dsh-bw-annotation">
      {shot && display && (
        <div className="dsh-bw-capture" style={display}>
          <img
            ref={image}
            draggable={false}
            src={shot.src}
            alt={t('pageSnapshot')}
            onPointerDown={(event) => {
              if (event.button !== 0 || target || busy.current) return
              event.preventDefault()
              sequence.current++
              start.current = point(event)
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={() => {
              start.current = null
              setOutline(null)
            }}
          />
          {mark && <i aria-hidden="true" className="dsh-bw-outline" style={mark} />}
        </div>
      )}
      {target ? (
        <form className="dsh-bw-note" onSubmit={save}>
          <header>
            {preview && <img className="dsh-bw-thumb" src={preview} alt="" />}
            <strong>{target.label}</strong>
            <button type="button" className="dsh-bw-icon" aria-label={t('cancel')} title={t('cancel')} onClick={close}>
              <IconCloseOutlineRegular size={15} />
            </button>
          </header>
          <textarea
            autoFocus
            aria-label={t('comment')}
            placeholder={t('comment')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <footer>
            <button type="submit" disabled={saving}>
              <IconSendOutlineRegular size={15} />
              {t('quote')}
            </button>
          </footer>
        </form>
      ) : (
        <div className="dsh-bw-hint" role="status">
          {error || (shot ? t('drawHint') : t('loading'))} <button onClick={close}>Esc</button>
        </div>
      )}
      {target && error && (
        <div className="dsh-bw-hint" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}
