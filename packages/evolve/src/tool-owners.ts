/**
 * Which managed plugin registered which tool.
 * The host records no owner for a tool, so ownership is inferred: tool names that appear while a managed plugin
 * is being installed belong to it. The result is kept in `tools.json` under the data directory.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export class ToolOwners {
  private readonly path: string
  private readonly byPlugin: Record<string, string[]>

  /**
   * @param home - the evolve data directory.
   * @param names - names of the tools registered in the host right now; undefined when they cannot be listed.
   * @param settle - time to let registrations finish after an installation, in milliseconds.
   */
  constructor(home: string, private readonly names: () => string[] | undefined, private readonly settle = 500) {
    this.path = join(home, 'tools.json')
    let stored: unknown
    try { stored = JSON.parse(readFileSync(this.path, 'utf8')) } catch { stored = {} }
    this.byPlugin = Object.fromEntries(Object.entries(stored as Record<string, unknown>)
      .filter((entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every(name => typeof name === 'string')))
  }

  private save(): void {
    writeFileSync(this.path, `${JSON.stringify(this.byPlugin, null, 2)}\n`)
  }

  /** Managed plugin that registered a tool, when one did. */
  owner(tool: string): string | undefined {
    return Object.keys(this.byPlugin).find(plugin => this.byPlugin[plugin]?.includes(tool))
  }

  /**
   * Run an installation of a managed plugin and attribute the tools it adds.
   * Tools the plugin already owned do not count as present before, so a new version keeps or changes its set.
   * @param installed - whether the result of `install` means the plugin is now loaded.
   */
  async track<T>(plugin: string, install: () => Promise<T>, installed: (result: T) => boolean): Promise<T> {
    const own = new Set(this.byPlugin[plugin] ?? [])
    const before = this.names()?.filter(name => !own.has(name))
    const result = await install()
    if (before === undefined || !installed(result)) return result
    await new Promise<void>((resolve) => { setTimeout(resolve, this.settle) })
    const after = this.names()
    if (after === undefined) return result
    const known = new Set(before)
    this.byPlugin[plugin] = after.filter(name => !known.has(name))
    this.save()
    return result
  }

  /** Drop a plugin's tools, after it was removed. */
  forget(plugin: string): void {
    if (!(plugin in this.byPlugin)) return
    Reflect.deleteProperty(this.byPlugin, plugin)
    this.save()
  }
}
