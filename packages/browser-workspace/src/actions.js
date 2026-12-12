export function httpUrl(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('HTTP(S) URL required')
  return url.href
}
function number(value, min, max) {
  if (!Number.isFinite(value)) throw Error('Invalid coordinate or dimension')
  return Math.min(max, Math.max(min, Math.round(value)))
}

async function selection(page) {
  const read = () => {
    const el = document.activeElement
    if (el instanceof HTMLInputElement && el.type === 'password') return ''
    if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.selectionStart !== null)
      return el.value.slice(el.selectionStart, el.selectionEnd)
    return window.getSelection()?.toString() || ''
  }
  for (const frame of page.frames()) {
    const text = await frame.evaluate(read).catch(() => '')
    if (text) return text.slice(0, 100000)
  }
  return ''
}

export async function perform(tab, a) {
  const { page } = tab
  if (a.agent && a.op !== 'navigate' && !/^https?:/.test(page.url())) throw Error('Agent tools require a web page')
  switch (a.op) {
    case 'find':
      return {
        found: await page.evaluate(({ text, backward }) => window.find(text, false, backward, true), {
          text: String(a.text),
          backward: !!a.backward,
        }),
      }
    case 'pdf':
      return { data: await tab.cdp.send('Page.printToPDF', { printBackground: true }).then(r => r.data) }
    case 'activate':
    case 'fill': {
      const control = page.getByRole(a.role, { name: String(a.label), exact: true })
      if (a.op === 'fill') await control.fill(String(a.text).slice(0, 16000), { timeout: 3500 })
      else await control.click({ timeout: 3500 })
      break
    }
    case 'navigate':
      await page.goto(httpUrl(a.url), { waitUntil: 'commit', timeout: 15000 })
      break
    case 'back':
      await page.goBack({ waitUntil: 'commit', timeout: 15000 })
      break
    case 'forward':
      await page.goForward({ waitUntil: 'commit', timeout: 15000 })
      break
    case 'reload':
      await page.reload({ waitUntil: 'commit', timeout: 15000 })
      break
    case 'click':
      await page.mouse.click(number(a.x, 0, 4096), number(a.y, 0, 4096))
      break
    case 'pointer': {
      await page.mouse.move(number(a.x, 0, 4096), number(a.y, 0, 4096))
      const options = { clickCount: number(a.count ?? 1, 1, 3), button: a.button === 'middle' ? 'middle' : 'left' }
      if (a.phase === 'down') await page.mouse.down(options)
      if (a.phase === 'up') {
        await page.mouse.up(options)
        return { selected: await selection(page) }
      }
      break
    }
    case 'screenshot':
      return { url: page.url(), image: (await page.screenshot({ type: 'png' })).toString('base64') }
    case 'wheel':
      await page.mouse.move(number(a.x, 0, 4096), number(a.y, 0, 4096))
      await page.mouse.wheel(number(a.dx, -3000, 3000), number(a.dy, -3000, 3000))
      break
    case 'text':
      await page.keyboard.insertText(String(a.text).slice(0, 16000))
      break
    case 'key':
      await page.keyboard.press(String(a.key).slice(0, 64))
      break
    case 'inspect':
      return {
        url: page.url(),
        title: await page.title(),
        content: (await page.locator('body').ariaSnapshot({ timeout: 3000 })).slice(0, 20000),
      }
    case 'pick': {
      const element = await page.evaluate(
        ({ x, y }) => {
          const el = document.elementFromPoint(x, y)
          if (!el) return null
          const rect = el.getBoundingClientRect()
          return {
            tag: el.localName,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            label: (
              el.getAttribute('aria-label') ||
              el.innerText ||
              el.getAttribute('placeholder') ||
              el.localName
            ).slice(0, 240),
          }
        },
        { x: number(a.x, 0, 4096), y: number(a.y, 0, 4096) },
      )
      return { url: page.url(), viewport: page.viewportSize(), element }
    }
    default:
      throw Error('Unknown browser action')
  }
  return { url: page.url() }
}
