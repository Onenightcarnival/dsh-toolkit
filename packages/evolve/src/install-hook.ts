/**
 * Observes every installation and removal the host's plugin manager performs.
 * The host offers no extension point there, so the two methods are wrapped on the manager's prototype: each call
 * goes to the original unchanged, and its result is reported afterwards. A call is never refused, delayed or altered,
 * and a failing observer cannot fail it. Detaching puts the original methods back.
 */

/** What an installation call returned, as far as an observer reads it. */
export interface InstallOutcome {
  application?: string
  /** Package the installation added. */
  bundle?: string
}

export interface InstallObserver {
  /** An installation finished. `own` marks one this plugin started itself. */
  installed(spec: string, outcome: InstallOutcome, own: boolean): void | Promise<void>
  /** A removal finished. */
  removed(name: string, own: boolean): void | Promise<void>
}

export interface InstallHook {
  /** Whether both methods are wrapped. */
  readonly attached: boolean
  /** Why the hook is not attached. */
  readonly reason?: string
  /**
   * Run an installation or removal this plugin starts itself; observers see it marked as own.
   * @param key - the installation's spec, or the removed package's name.
   */
  own<T>(key: string, run: () => Promise<T>): Promise<T>
  detach(): void
}

type Method = (this: unknown, ...args: unknown[]) => unknown
const METHODS = ['installBundle', 'removeBundle'] as const

/** The object in the prototype chain that defines a method. */
function ownerOf(target: object, method: string): Record<string, unknown> | undefined {
  for (let current: object | null = Object.getPrototypeOf(target) as object | null; current; current = Object.getPrototypeOf(current) as object | null) {
    if (Object.hasOwn(current, method)) return current as Record<string, unknown>
  }
  return undefined
}

/**
 * Wrap the manager's installation and removal.
 * @param manager - the host's plugin manager service.
 * @param warn - receives errors thrown by the observer.
 * @returns the hook; `attached` is false, with the reason, when the manager does not have both methods.
 */
export function hookInstalls(manager: object, observer: InstallObserver, warn: (message: string, error: unknown) => void): InstallHook {
  const mine = new Set<string>()
  const hook = {
    own: async <T>(key: string, run: () => Promise<T>): Promise<T> => {
      mine.add(key)
      try { return await run() } finally { mine.delete(key) }
    },
  }
  const owners = METHODS.map(method => [method, ownerOf(manager, method)] as const)
  const missing = owners.find(([method, owner]) => typeof owner?.[method] !== 'function')
  if (missing) return { ...hook, attached: false, reason: `the plugin manager has no ${missing[0]} method`, detach: () => undefined }

  const report = (run: () => void | Promise<void>): void => {
    void Promise.resolve().then(run).catch((error: unknown) => { warn('evolve: an install observer failed', error) })
  }
  const restore: (() => void)[] = []
  for (const [method, owner] of owners) {
    if (!owner) continue
    const original = owner[method] as Method
    const wrapped: Method = function (this: unknown, ...args: unknown[]) {
      const own = mine.has(String(args[0]))
      const result = original.apply(this, args)
      // The caller gets the original promise; the observer runs beside it.
      void Promise.resolve(result).then((outcome) => {
        const reported = (typeof outcome === 'object' && outcome !== null ? outcome : {}) as InstallOutcome
        if (method === 'installBundle') report(() => observer.installed(String(args[0]), reported, own))
        else if (reported.application !== 'failed') report(() => observer.removed(String(args[0]), own))
      }, () => undefined)
      return result
    }
    owner[method] = wrapped
    restore.push(() => { if (owner[method] === wrapped) owner[method] = original })
  }
  return { ...hook, attached: true, detach: () => { for (const undo of restore) undo() } }
}
