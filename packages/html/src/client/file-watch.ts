/** Change notices for workspace files through the kernel's `file` resources. */
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'

/** The `ctx.resources` surface this module uses. */
export interface ResourcesLike {
  pin(address: string, signal: AbortSignal): void
  source(address: string): {
    getSnapshot(): { readonly status: string; readonly value: unknown }
    subscribe(listener: () => void): () => void
  }
}

/**
 * Report later changes of workspace files: a new `version` of a live file,
 * or a switch between live and failed. The state at subscription is the baseline.
 * @param resources - kernel resource service.
 * @param sessionId - Session that authorizes the reads.
 * @param paths - absolute file paths.
 * @param signal - ends every pin and subscription.
 * @param onChange - receives the path of each changed file.
 */
export function watchFiles(
  resources: ResourcesLike,
  sessionId: string,
  paths: readonly string[],
  signal: AbortSignal,
  onChange: (path: string) => void,
): void {
  if (signal.aborted) return
  for (const path of new Set(paths)) {
    const address = sessionFileAddress(sessionId, path)
    resources.pin(address, signal)
    const source = resources.source(address)
    let seen: string | undefined
    const check = (): void => {
      const { status, value } = source.getSnapshot()
      if (status !== 'live' && status !== 'failed') return
      const version = typeof value === 'object' && value !== null ? (value as { version?: unknown }).version : undefined
      const key = `${status}\u0000${String(version)}`
      if (seen === undefined) seen = key
      else if (key !== seen) {
        seen = key
        onChange(path)
      }
    }
    const unsubscribe = source.subscribe(check)
    check()
    signal.addEventListener('abort', unsubscribe, { once: true })
  }
}
