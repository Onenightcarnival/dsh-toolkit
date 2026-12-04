/**
 * The preview bridge: a script that runs first inside the sandboxed document.
 * It highlights elements under the pointer, reports picked and selected
 * elements, runs in-place text editing, applies style, attribute and custom
 * property values before they are saved, and reports scroll positions.
 * Messages carry `channel: 'dsh-html'`; the bridge accepts commands only from
 * its parent window.
 *
 * Parent → frame: `mode`, `scroll`, `select`, `style`, `attribute`, `variable`.
 * Frame → parent: `ready`, `pick`, `edit`, `select`, `history`, `escape`, `scroll`.
 */

/** Message channel name. */
export const CHANNEL = 'dsh-html'

/** Preview interaction mode. */
export type PreviewMode = 'view' | 'pick' | 'edit' | 'style'

/** Computed properties the bridge reports for a selected element. */
export const COMPUTED_PROPERTIES = [
  'color', 'background-color', 'font-size', 'font-weight', 'text-align',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'border-top-left-radius', 'width', 'height',
] as const

/** Text of a text block as rendered: element marks and the text between them. */
export interface CapturedBlock {
  readonly shape: readonly string[]
  readonly runs: readonly string[]
}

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
  | { readonly channel: typeof CHANNEL; readonly type: 'edit'; readonly node: number; readonly before: CapturedBlock; readonly after: CapturedBlock }
  | {
    readonly channel: typeof CHANNEL
    readonly type: 'select'
    /** Index of the selected element; null when the selection is empty or gone. */
    readonly node: number | null
    readonly label: string
    /** The element's `style` attribute. */
    readonly style: string
    /** Computed values keyed by `COMPUTED_PROPERTIES`. */
    readonly computed: Readonly<Record<string, string>>
  }
  | { readonly channel: typeof CHANNEL; readonly type: 'history'; readonly direction: 'undo' | 'redo' }
  | { readonly channel: typeof CHANNEL; readonly type: 'escape' }
  | { readonly channel: typeof CHANNEL; readonly type: 'scroll'; readonly x: number; readonly y: number }

/**
 * Bridge body; serialized into the document, so it references nothing outside itself.
 * @param attribute - node index attribute name.
 * @param channel - message channel name.
 * @param properties - computed property names reported for a selection.
 */
function bridge(attribute: string, channel: string, properties: readonly string[]): void {
  interface Captured { shape: string[]; runs: string[] }
  interface Overlay { box: HTMLDivElement; tag: HTMLDivElement }
  const parentWindow = window.parent
  let mode = 'view'
  let editable = new Set<number>()
  let hovered: Element | null = null
  let selected: Element | null = null
  let editing: { element: HTMLElement; node: number; before: Captured; html: string } | null = null
  let hoverOverlay: Overlay | null = null
  let selectOverlay: Overlay | null = null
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
  const editableOf = (element: Element): HTMLElement | null => {
    let current: Element | null = element
    while (current !== null) {
      const index = indexOf(current)
      if (index !== null && editable.has(index)) return current instanceof HTMLElement ? current : null
      current = current.parentElement
    }
    return null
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
  const byIndex = (node: unknown): Element | null =>
    typeof node === 'number' && Number.isInteger(node) ? document.querySelector(`[${attribute}="${String(node)}"]`) : null
  const capture = (root: Element): Captured => {
    const shape: string[] = []
    const runs: string[] = ['']
    const walk = (parent: Node): void => {
      for (const child of Array.from(parent.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) runs[runs.length - 1] = (runs[runs.length - 1] ?? '') + (child as Text).data
        else if (child instanceof Element) {
          const index = indexOf(child)
          shape.push(index === null ? '?' : `+${String(index)}`)
          runs.push('')
          walk(child)
          shape.push(index === null ? '?' : `-${String(index)}`)
          runs.push('')
        }
      }
    }
    walk(root)
    return { shape, runs }
  }
  const overlay = (current: Overlay | null): Overlay => {
    if (current !== null && current.box.isConnected) return current
    const box = document.createElement('div')
    const tag = document.createElement('div')
    box.setAttribute('data-dsh-html-overlay', '')
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px solid;border-radius:2px;display:none'
    tag.style.cssText = 'position:absolute;left:-2px;bottom:100%;padding:1px 5px;font:500 11px/16px system-ui,sans-serif;color:#fff;white-space:nowrap;border-radius:2px 2px 0 0;max-width:320px;overflow:hidden;text-overflow:ellipsis'
    box.appendChild(tag)
    document.documentElement.appendChild(box)
    return { box, tag }
  }
  const frame = (target: Overlay, element: Element, color: string, dashed: boolean, fill: boolean, caption: boolean): void => {
    const rect = element.getBoundingClientRect()
    target.box.style.display = 'block'
    target.box.style.left = `${rect.left}px`
    target.box.style.top = `${rect.top}px`
    target.box.style.width = `${Math.max(rect.width, 2)}px`
    target.box.style.height = `${Math.max(rect.height, 2)}px`
    target.box.style.borderColor = color
    target.box.style.borderStyle = dashed ? 'dashed' : 'solid'
    target.box.style.background = fill ? `${color}14` : 'transparent'
    target.tag.style.display = caption ? '' : 'none'
    target.tag.textContent = label(element)
    target.tag.style.background = color
    target.tag.style.top = rect.top < 18 ? '100%' : ''
    target.tag.style.bottom = rect.top < 18 ? '' : '100%'
  }
  const paint = (): void => {
    if (mode === 'style' && selected !== null && selected.isConnected) {
      selectOverlay = overlay(selectOverlay)
      frame(selectOverlay, selected, '#7c3aed', false, false, true)
    } else if (selectOverlay !== null) selectOverlay.box.style.display = 'none'
    const element = editing?.element ?? hovered
    if (mode === 'view' || element === null || !element.isConnected || (mode === 'style' && element === selected)) {
      if (hoverOverlay !== null) hoverOverlay.box.style.display = 'none'
      return
    }
    hoverOverlay = overlay(hoverOverlay)
    if (mode === 'style') {
      frame(hoverOverlay, element, '#7c3aed', true, true, selected === null)
      return
    }
    const ok = mode === 'pick' || editing !== null || (indexOf(element) !== null && editable.has(indexOf(element) as number))
    const color = editing !== null ? '#16a34a' : ok ? (mode === 'pick' ? '#2563eb' : '#16a34a') : '#9ca3af'
    frame(hoverOverlay, element, color, editing !== null, editing === null, true)
  }
  const report = (): void => {
    const element = selected !== null && selected.isConnected ? selected : null
    const computed: Record<string, string> = {}
    if (element !== null) {
      const style = getComputedStyle(element)
      for (const property of properties) computed[property] = style.getPropertyValue(property)
    }
    post({
      type: 'select',
      node: element === null ? null : indexOf(element),
      label: element === null ? '' : label(element),
      style: element?.getAttribute('style') ?? '',
      computed,
    })
  }
  const finish = (commit: boolean): void => {
    const current = editing
    if (current === null) return
    editing = null
    const after = capture(current.element)
    current.element.removeAttribute('contenteditable')
    current.element.removeEventListener('keydown', onEditKey, true)
    current.element.removeEventListener('blur', onBlur, true)
    if (!commit) current.element.innerHTML = current.html
    else if (JSON.stringify(after) !== JSON.stringify(current.before)) post({ type: 'edit', node: current.node, before: current.before, after })
    paint()
  }
  const breakLine = (element: HTMLElement): void => {
    // A line break is character data only where the element keeps line breaks.
    if (!/^(?:pre|pre-wrap|pre-line|break-spaces)$/.test(getComputedStyle(element).whiteSpace)) return
    const selection = getSelection()
    if (selection === null || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    range.deleteContents()
    const text = document.createTextNode('\n')
    range.insertNode(text)
    range.setStartAfter(text)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  const onEditKey = (event: KeyboardEvent): void => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      finish(false)
    } else if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      if (event.shiftKey) breakLine(event.currentTarget as HTMLElement)
      else finish(true)
    }
  }
  const onBlur = (): void => { finish(true) }
  const startEdit = (element: HTMLElement, node: number): void => {
    editing = { element, node, before: capture(element), html: element.innerHTML }
    element.setAttribute('contenteditable', 'plaintext-only')
    element.addEventListener('keydown', onEditKey, true)
    element.addEventListener('blur', onBlur, true)
    element.focus()
    paint()
  }
  const setMode = (next: string, nodes: unknown): void => {
    if (editing !== null) finish(true)
    mode = next === 'pick' || next === 'edit' || next === 'style' ? next : 'view'
    editable = new Set(Array.isArray(nodes) ? nodes.filter((value): value is number => typeof value === 'number') : [])
    document.documentElement.toggleAttribute('data-dsh-html-picking', mode === 'pick' || mode === 'style')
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
        const block = editableOf(element)
        if (block !== null) {
          event.stopImmediatePropagation()
          if (editing !== null) finish(true)
          startEdit(block, indexOf(block) as number)
          return
        }
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      // A cancelled pointer-down moves no focus; the frame takes it so that Escape and undo keys reach the bridge.
      if (type === 'pointerdown') window.focus()
      if (type === 'pointerdown' && editing !== null) finish(true)
      if (mode === 'style' && type === 'click') {
        selected = sourced(element)
        paint()
        report()
        return
      }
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
    const under = elementOf(event)
    const element = mode === 'style' ? sourced(under) : mode === 'edit' && under !== null ? editableOf(under) ?? under : under
    if (element === hovered) return
    hovered = element
    if (editing === null) paint()
  }, true)
  window.addEventListener('keydown', (event) => {
    if (editing !== null) return
    if (mode !== 'view' && event.key === 'Escape') {
      event.preventDefault()
      post({ type: 'escape' })
      return
    }
    const key = event.key.toLowerCase()
    if (!(event.metaKey || event.ctrlKey) || event.altKey || (key !== 'z' && key !== 'y')) return
    const target = event.target
    if (target instanceof HTMLElement && (target.isContentEditable || /^(?:input|textarea|select)$/.test(target.localName))) return
    event.preventDefault()
    post({ type: 'history', direction: key === 'y' || event.shiftKey ? 'redo' : 'undo' })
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
    const data = event.data as {
      channel?: unknown
      type?: unknown
      mode?: unknown
      editable?: unknown
      x?: unknown
      y?: unknown
      node?: unknown
      name?: unknown
      value?: unknown
    } | null
    if (data === null || typeof data !== 'object' || data.channel !== channel) return
    const value = typeof data.value === 'string' ? data.value : null
    if (data.type === 'mode') setMode(String(data.mode), data.editable)
    if (data.type === 'select') {
      selected = byIndex(data.node)
      paint()
      report()
    }
    if (data.type === 'style' || data.type === 'attribute') {
      const element = byIndex(data.node)
      const name = data.type === 'style' ? 'style' : String(data.name)
      if (element !== null && /^(?:style|src|alt|width|height)$/.test(name)) {
        if (value === null || (name === 'style' && value === '')) element.removeAttribute(name)
        else element.setAttribute(name, value)
        paint()
      }
    }
    if (data.type === 'variable' && typeof data.name === 'string' && data.name.startsWith('--')) {
      if (value === null) document.documentElement.style.removeProperty(data.name)
      else document.documentElement.style.setProperty(data.name, value)
      paint()
    }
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
  return `(${bridge.toString()})(${JSON.stringify(attribute)},${JSON.stringify(CHANNEL)},${JSON.stringify(COMPUTED_PROPERTIES)});`
}
