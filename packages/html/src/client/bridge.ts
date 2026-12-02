/**
 * The preview bridge: a script that runs first inside the sandboxed document.
 * It highlights elements under the pointer, reports picked elements, runs
 * in-place text editing, and reports scroll positions. Messages carry
 * `channel: 'dsh-html'`; the bridge accepts commands only from its parent window.
 *
 * Parent → frame: `{ type: 'mode', mode, editable }`, `{ type: 'scroll', x, y }`.
 * Frame → parent: `ready`, `pick`, `edit`, `escape`, `scroll`.
 */

/** Message channel name. */
export const CHANNEL = 'dsh-html'

/** Preview interaction mode. */
export type PreviewMode = 'view' | 'pick' | 'edit'

/** A message the bridge sends. */
export type BridgeMessage =
  | { readonly channel: typeof CHANNEL; readonly type: 'ready' }
  | {
    readonly channel: typeof CHANNEL
    readonly type: 'pick'
    /** Index of the element, or of its nearest ancestor with a source position; null when none has one. */
    readonly node: number | null
    /** Whether the picked element itself has no source position. */
    readonly generated: boolean
    readonly selector: string
    readonly label: string
    readonly text: string
    readonly rendered: string
  }
  | { readonly channel: typeof CHANNEL; readonly type: 'edit'; readonly node: number; readonly before: string; readonly after: string }
  | { readonly channel: typeof CHANNEL; readonly type: 'escape' }
  | { readonly channel: typeof CHANNEL; readonly type: 'scroll'; readonly x: number; readonly y: number }

/**
 * Bridge body; serialized into the document, so it references nothing outside itself.
 * @param attribute - node index attribute name.
 * @param channel - message channel name.
 */
function bridge(attribute: string, channel: string): void {
  const parentWindow = window.parent
  let mode = 'view'
  let editable = new Set<number>()
  let hovered: Element | null = null
  let editing: { element: HTMLElement; node: number; before: string } | null = null
  let box: HTMLDivElement | null = null
  let tag: HTMLDivElement | null = null
  let scrollFrame = 0

  const post = (message: Record<string, unknown>): void => { parentWindow.postMessage({ channel, ...message }, '*') }
  const indexOf = (element: Element): number | null => {
    const value = element.getAttribute(attribute)
    return value === null || !/^\d+$/.test(value) ? null : Number(value)
  }
  const sourced = (element: Element | null): Element | null => {
    let current = element
    while (current !== null && indexOf(current) === null) current = current.parentElement
    return current
  }
  const elementOf = (event: Event): Element | null => {
    const target = event.target
    if (target instanceof Element) return target
    return target instanceof Node ? target.parentElement : null
  }
  const label = (element: Element): string => {
    const id = element.id === '' ? '' : `#${element.id}`
    const classes = Array.from(element.classList).slice(0, 2).map(name => `.${name}`).join('')
    return element.localName + id + classes
  }
  const selector = (element: Element): string => {
    const steps: string[] = []
    let current: Element | null = element
    while (current !== null && current !== document.documentElement && steps.length < 5) {
      if (current.id !== '' && document.querySelectorAll(`#${CSS.escape(current.id)}`).length === 1) {
        steps.unshift(`#${CSS.escape(current.id)}`)
        break
      }
      let step = current.localName
      const classes = Array.from(current.classList).slice(0, 2)
      if (classes.length > 0) step += classes.map(name => `.${CSS.escape(name)}`).join('')
      const parent: Element | null = current.parentElement
      if (parent !== null) {
        const same = Array.from(parent.children).filter(child => child.localName === current?.localName)
        if (same.length > 1) step += `:nth-of-type(${same.indexOf(current) + 1})`
      }
      steps.unshift(step)
      current = parent
    }
    return steps.join(' > ')
  }
  const ensureOverlay = (): void => {
    if (box !== null && box.isConnected) return
    box = document.createElement('div')
    tag = document.createElement('div')
    box.setAttribute('data-dsh-html-overlay', '')
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px solid;border-radius:2px;display:none'
    tag.style.cssText = 'position:absolute;left:-2px;bottom:100%;padding:1px 5px;font:500 11px/16px system-ui,sans-serif;color:#fff;white-space:nowrap;border-radius:2px 2px 0 0;max-width:320px;overflow:hidden;text-overflow:ellipsis'
    box.appendChild(tag)
    document.documentElement.appendChild(box)
  }
  const paint = (): void => {
    const element = editing?.element ?? hovered
    if (mode === 'view' || element === null || !element.isConnected) {
      if (box !== null) box.style.display = 'none'
      return
    }
    ensureOverlay()
    const ok = mode === 'pick' || editing !== null || (indexOf(element) !== null && editable.has(indexOf(element) as number))
    const color = editing !== null ? '#16a34a' : ok ? (mode === 'pick' ? '#2563eb' : '#16a34a') : '#9ca3af'
    const rect = element.getBoundingClientRect()
    const overlay = box as HTMLDivElement
    overlay.style.display = 'block'
    overlay.style.left = `${rect.left}px`
    overlay.style.top = `${rect.top}px`
    overlay.style.width = `${Math.max(rect.width, 2)}px`
    overlay.style.height = `${Math.max(rect.height, 2)}px`
    overlay.style.borderColor = color
    overlay.style.borderStyle = editing !== null ? 'dashed' : 'solid'
    overlay.style.background = editing !== null ? 'transparent' : `${color}14`
    const caption = tag as HTMLDivElement
    caption.textContent = label(element)
    caption.style.background = color
    caption.style.top = rect.top < 18 ? '100%' : ''
    caption.style.bottom = rect.top < 18 ? '' : '100%'
  }
  const finish = (commit: boolean): void => {
    const current = editing
    if (current === null) return
    editing = null
    const after = current.element.textContent ?? ''
    current.element.removeAttribute('contenteditable')
    current.element.removeEventListener('keydown', onEditKey, true)
    current.element.removeEventListener('blur', onBlur, true)
    if (!commit) current.element.textContent = current.before
    else if (after !== current.before) post({ type: 'edit', node: current.node, before: current.before, after })
    paint()
  }
  const onEditKey = (event: KeyboardEvent): void => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      finish(false)
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      finish(true)
    }
  }
  const onBlur = (): void => { finish(true) }
  const startEdit = (element: HTMLElement, node: number): void => {
    editing = { element, node, before: element.textContent ?? '' }
    element.setAttribute('contenteditable', 'plaintext-only')
    element.addEventListener('keydown', onEditKey, true)
    element.addEventListener('blur', onBlur, true)
    element.focus()
    paint()
  }
  const setMode = (next: string, nodes: unknown): void => {
    if (editing !== null) finish(true)
    mode = next === 'pick' || next === 'edit' ? next : 'view'
    editable = new Set(Array.isArray(nodes) ? nodes.filter((value): value is number => typeof value === 'number') : [])
    document.documentElement.toggleAttribute('data-dsh-html-picking', mode === 'pick')
    hovered = null
    paint()
  }

  const style = document.createElement('style')
  style.textContent = 'html[data-dsh-html-picking],html[data-dsh-html-picking] *{cursor:crosshair!important}'
  ;(document.head ?? document.documentElement).appendChild(style)

  const blocked = ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'contextmenu', 'submit']
  for (const type of blocked) {
    window.addEventListener(type, (event) => {
      if (mode === 'view') return
      const element = elementOf(event)
      if (editing !== null && element !== null && editing.element.contains(element)) {
        event.stopImmediatePropagation()
        return
      }
      // Editing starts on pointerdown without preventing it, so the caret lands where the pointer went down.
      if (mode === 'edit' && type === 'pointerdown' && element !== null) {
        const node = indexOf(element)
        if (node !== null && editable.has(node) && element instanceof HTMLElement) {
          event.stopImmediatePropagation()
          if (editing !== null) finish(true)
          startEdit(element, node)
          return
        }
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (type === 'pointerdown' && editing !== null) finish(true)
      if (mode !== 'pick' || type !== 'click' || element === null) return
      const anchor = sourced(element)
      post({
        type: 'pick',
        node: anchor === null ? null : indexOf(anchor),
        generated: anchor !== element,
        selector: selector(element),
        label: label(element),
        text: ((element instanceof HTMLElement ? element.innerText : element.textContent) ?? '').trim().replace(/\s+/g, ' ').slice(0, 200),
        rendered: anchor === element ? '' : element.outerHTML.slice(0, 2000),
      })
    }, true)
  }
  window.addEventListener('pointermove', (event) => {
    if (mode === 'view') return
    const element = elementOf(event)
    if (element === hovered) return
    hovered = element
    if (editing === null) paint()
  }, true)
  window.addEventListener('keydown', (event) => {
    if (mode !== 'view' && editing === null && event.key === 'Escape') {
      event.preventDefault()
      post({ type: 'escape' })
    }
  }, true)
  window.addEventListener('scroll', () => {
    paint()
    if (scrollFrame !== 0) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0
      post({ type: 'scroll', x: window.scrollX, y: window.scrollY })
    })
  }, true)
  window.addEventListener('resize', paint)
  window.addEventListener('message', (event) => {
    if (event.source !== parentWindow) return
    const data = event.data as { channel?: unknown; type?: unknown; mode?: unknown; editable?: unknown; x?: unknown; y?: unknown } | null
    if (data === null || typeof data !== 'object' || data.channel !== channel) return
    if (data.type === 'mode') setMode(String(data.mode), data.editable)
    if (data.type === 'scroll' && typeof data.x === 'number' && typeof data.y === 'number') {
      const x = data.x
      const y = data.y
      const restore = (): void => { window.scrollTo(x, y) }
      restore()
      if (document.readyState !== 'complete') window.addEventListener('load', restore, { once: true })
    }
  })
  post({ type: 'ready' })
}

/**
 * The bridge as script text.
 * @param attribute - node index attribute name.
 * @returns a self-invoking script.
 */
export function bridgeScript(attribute: string): string {
  return `(${bridge.toString()})(${JSON.stringify(attribute)},${JSON.stringify(CHANNEL)});`
}
