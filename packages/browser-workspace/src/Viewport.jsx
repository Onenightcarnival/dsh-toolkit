import { useEffect, useRef } from 'react'

export function Viewport({ canvas, keys, send, select, openMenu, command, tabId, layout, t }) {
  const drag = useRef(null)
  const previous = useRef({ time: 0, count: 0 })
  const moving = useRef(null)
  const lastMove = useRef(null)
  const composing = useRef(false)
  function point(event) {
    const rect = canvas.current.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) * canvas.current.width) / rect.width,
      y: ((event.clientY - rect.top) * canvas.current.height) / rect.height,
    }
  }
  function flush() {
    if (moving.current) cancelAnimationFrame(moving.current)
    moving.current = null
    if (lastMove.current) void send({ op: 'pointer', phase: 'move', ...lastMove.current })
    lastMove.current = null
  }
  useEffect(
    () => () => {
      if (moving.current) cancelAnimationFrame(moving.current)
      moving.current = null
      drag.current = null
      lastMove.current = null
    },
    [tabId],
  )
  function down(e) {
    if (e.button > 1 || !tabId) return
    e.preventDefault()
    keys.current.focus({ preventScroll: true })
    const at = point(e)
    if (e.ctrlKey || e.metaKey || e.button === 1) {
      void send({ op: 'link', ...at })
      return
    }
    canvas.current.setPointerCapture(e.pointerId)
    const last = previous.current
    const time = performance.now()
    const count = time - last.time < 420 && Math.hypot(last.x - at.x, last.y - at.y) < 5 ? (last.count % 3) + 1 : 1
    previous.current = { ...at, time, count }
    drag.current = { count, tabId }
    flush()
    void send({ op: 'pointer', phase: 'down', ...at, count })
  }
  function move(e) {
    if (!tabId) return
    lastMove.current = point(e)
    if (!moving.current) moving.current = requestAnimationFrame(flush)
  }
  async function up(e) {
    const click = drag.current
    if (!click) return
    drag.current = null
    flush()
    const result = await send({ op: 'pointer', phase: 'up', ...point(e), ...click })
    select(result?.selected || '')
  }
  function keydown(e) {
    e.stopPropagation()
    if (composing.current || e.nativeEvent.isComposing || e.key === 'Process') return
    if (['Control', 'Alt', 'Shift', 'Meta', 'Dead', 'Unidentified'].includes(e.key)) return
    const mod = e.ctrlKey || e.metaKey
    if (mod) {
      const shortcut = {
        l: 'address',
        f: 'find',
        p: 'print',
        t: 'newTab',
        w: 'closeTab',
        tab: 'nextTab',
        '+': 'zoomIn',
        '=': 'zoomIn',
        '-': 'zoomOut',
        0: 'resetZoom',
      }[e.key.toLowerCase()]
      if (shortcut) {
        e.preventDefault()
        command(shortcut)
        return
      }
      if (['v', 'c'].includes(e.key.toLowerCase())) return
    }
    if (e.key.length === 1 && !mod && !e.altKey) return
    e.preventDefault()
    const parts = [mod && 'Control', e.shiftKey && 'Shift', e.altKey && 'Alt', e.key].filter(Boolean)
    void send({ op: 'key', key: parts.join('+') })
  }
  return (
    <>
      <canvas
        ref={canvas}
        style={layout}
        aria-label={t('title')}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(e) => {
          e.preventDefault()
          if (tabId) openMenu(point(e))
        }}
        onWheel={(e) => {
          e.stopPropagation()
          void send({ op: 'wheel', ...point(e), dx: e.deltaX, dy: e.deltaY })
        }}
      />
      <textarea
        className="dsh-bw-keys"
        ref={keys}
        tabIndex={-1}
        aria-label={t('input')}
        spellCheck={false}
        onKeyDown={keydown}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={(e) => {
          composing.current = false
          if (e.data) void send({ op: 'text', text: e.data })
          e.currentTarget.value = ''
        }}
        onInput={(e) => {
          if (!composing.current && !e.nativeEvent.isComposing) {
            const text = e.currentTarget.value
            e.currentTarget.value = ''
            if (text) void send({ op: 'text', text })
          }
        }}
      />
    </>
  )
}
