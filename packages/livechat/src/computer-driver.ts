/** Mouse, keyboard and pictures of the user's screen through the desktop helper. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmodSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

/** An action of the computer tool, as the model writes it. */
export interface ComputerAction {
  readonly type: string
  readonly x?: number
  readonly y?: number
  readonly button?: string
  /** Keys of a `keypress`, or keys held during a mouse action. */
  readonly keys?: readonly string[] | null
  readonly text?: string
  readonly scroll_x?: number
  readonly scroll_y?: number
  readonly path?: ReadonlyArray<{ readonly x: number; readonly y: number }>
}

/** A command of the helper. */
export type HelperCommand = { readonly op: string } & Readonly<Record<string, unknown>>

/** A named control, with its accessibility role. */
export interface Control {
  readonly role: string
  readonly name: string
}

export interface ComputerDriver {
  /** What the system lets the helper do; asks the user for what is missing. */
  check(): Promise<{ screen: boolean; input: boolean }>
  /** A JPEG picture of the screen in Base64. */
  screenshot(): Promise<string>
  /** Seconds since the user last touched the mouse or the keyboard. */
  idle(): Promise<number>
  /** The control at a position, or the one with the keyboard focus, and the ones around it, innermost first. */
  inspect(position?: { readonly x: number; readonly y: number }): Promise<readonly Control[]>
  run(commands: readonly HelperCommand[]): Promise<void>
  close(): void
}

const FLAGS: Readonly<Record<string, number>> = { shift: 0x20000, ctrl: 0x40000, alt: 0x80000, cmd: 0x100000 }
const MODIFIERS: Readonly<Record<string, string>> = {
  shift: 'shift', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', cmd: 'cmd', command: 'cmd', meta: 'cmd', super: 'cmd', win: 'cmd',
}
/** Virtual key codes of macOS, by key name. */
const CODES: Readonly<Record<string, number>> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, 1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23,
  '=': 24, 9: 25, 7: 26, '-': 27, 8: 28, 0: 29, ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43,
  '/': 44, n: 45, m: 46, '.': 47, '`': 50, enter: 36, return: 36, tab: 48, space: 49, backspace: 51, esc: 53, escape: 53, delete: 117, del: 117,
  home: 115, end: 119, pageup: 116, pagedown: 121, arrowleft: 123, left: 123, arrowright: 124, right: 124, arrowdown: 125, down: 125, arrowup: 126, up: 126,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111, minus: 27, plus: 24, comma: 43, period: 47, slash: 44,
}

/** Actions with a line break at the end of a text as an Enter key of its own: it submits, while one inside the text breaks the line. */
export function separateEnter(actions: readonly ComputerAction[]): ComputerAction[] {
  return actions.flatMap((action) => {
    const text = action.type === 'type' ? action.text?.replace(/\r\n?/g, '\n') : undefined
    if (text === undefined || !text.endsWith('\n')) return [action]
    return [{ ...action, text: text.replace(/\n+$/, '') }, { type: 'keypress', keys: ['ENTER'] }]
  })
}

/** Key names in the spelling of the tables: `Page_Down` and `PAGEDOWN` are one key. */
export function keyName(key: string): string {
  const name = key === ' ' ? 'space' : key.toLowerCase()
  return name.length === 1 ? name : name.replace(/[\s_-]/g, '')
}

/** Event flags of the modifier keys among `keys`. */
function flagsOf(keys: readonly string[]): number {
  return keys.reduce((flags, key) => flags | (FLAGS[MODIFIERS[keyName(key)] ?? ''] ?? 0), 0)
}

/**
 * Helper commands of one action.
 * @returns the commands; none for an action that only waits or looks.
 * @throws an Error for an action or a key the helper does not have.
 */
export function commandsOf(action: ComputerAction): HelperCommand[] {
  const { type, x = 0, y = 0 } = action
  const keys = action.keys ?? []
  const flags = flagsOf(keys)
  switch (type) {
    case 'click': return [{ op: 'click', x, y, flags, count: 1, button: action.button === 'right' ? 'right' : action.button === 'wheel' || action.button === 'middle' ? 'middle' : 'left' }]
    case 'double_click': return [{ op: 'click', x, y, flags, count: 2, button: 'left' }]
    case 'move': return [{ op: 'move', x, y, flags }]
    case 'scroll': return [{ op: 'scroll', x, y, flags, dx: Math.round(action.scroll_x ?? 0), dy: Math.round(action.scroll_y ?? 0) }]
    case 'drag':
      if ((action.path?.length ?? 0) < 2) throw new Error('a drag needs two positions')
      return [{ op: 'drag', path: action.path, flags }]
    case 'type': return action.text ? [{ op: 'type', text: action.text }] : []
    case 'keypress': return keys.filter(key => MODIFIERS[keyName(key)] === undefined).map((key) => {
      const code = CODES[keyName(key)]
      if (code === undefined) throw new Error(`unknown key: ${key}`)
      // A plus sign is typed with Shift.
      return { op: 'key', code, flags: keyName(key) === 'plus' || key === '+' ? flags | (FLAGS.shift ?? 0) : flags }
    })
    case 'wait':
    case 'screenshot': return []
    default: throw new Error(`unknown action: ${type}`)
  }
}

const HELPER = fileURLToPath(new URL('./dsh-screen-darwin', import.meta.url))

/** Whether this computer can be operated: macOS with its helper. */
export function computerAvailable(): boolean {
  return process.platform === 'darwin' && existsSync(HELPER)
}

function launch(): ChildProcessWithoutNullStreams {
  chmodSync(HELPER, 0o755)
  return spawn(HELPER, ['--control'], { shell: false, stdio: 'pipe', env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR } })
}

/** The helper process of one run; commands are answered in order. */
export class HelperDriver implements ComputerDriver {
  private readonly waiting: Array<{ resolve: (reply: Record<string, unknown>) => void; reject: (error: Error) => void }> = []
  private readonly child: ChildProcessWithoutNullStreams
  private closed = false

  /** @param onEscape - the user pressed Esc. */
  constructor(onEscape: () => void, start = launch) {
    const child = this.child = start()
    const lost = (): void => { this.fail(new Error('the computer control helper ended')) }
    child.once('error', lost)
    child.once('close', lost)
    child.stdin.on('error', lost)
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', (line) => {
      let reply: Record<string, unknown>
      try { reply = JSON.parse(line) as Record<string, unknown> } catch { return }
      if (reply.event === 'escape') { onEscape(); return }
      this.waiting.shift()?.resolve(reply)
    })
  }

  async check(): Promise<{ screen: boolean; input: boolean }> {
    const { screen, input } = await this.ask({ op: 'check', prompt: true })
    return { screen: Boolean(screen), input: Boolean(input) }
  }

  async screenshot(): Promise<string> { return String((await this.ask({ op: 'screenshot' })).jpeg) }

  async idle(): Promise<number> { return Number((await this.ask({ op: 'idle' })).seconds) }

  async inspect(position?: { readonly x: number; readonly y: number }): Promise<readonly Control[]> { return (await this.ask({ op: 'inspect', ...position })).controls as Control[] }

  async run(commands: readonly HelperCommand[]): Promise<void> { for (const command of commands) await this.ask(command) }

  close(): void {
    this.fail(new Error('the run has ended'))
    this.child.stdin.end()
    this.child.kill()
  }

  private fail(error: Error): void {
    this.closed = true
    for (const { reject } of this.waiting.splice(0)) reject(error)
  }

  private async ask(command: HelperCommand): Promise<Record<string, unknown>> {
    if (this.closed) throw new Error('the computer control helper ended')
    const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
      this.waiting.push({ resolve, reject })
      this.child.stdin.write(JSON.stringify(command) + '\n')
    })
    if (reply.ok !== true) throw new Error(typeof reply.error === 'string' ? reply.error : 'the computer control helper failed')
    return reply
  }
}
