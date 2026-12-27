/** Relative dependency reads bound to the previewed file's Session and directory. */
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { ReadRelative, RelativeFile } from './pack.ts'

/** A Remote result: the value, or the failure the host declares. */
export type RemoteResultLike<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message: string; readonly details: Record<string, unknown> } }

/** Bytes of a dependency and the absolute path the host resolved. */
export interface RelatedFile extends RelativeFile {
  readonly absolutePath: string
}

/**
 * Read one dependency relative to the addressed HTML file through the host.
 * @param sessionId - Session whose workspace resolves the file.
 * @param relativePath - decoded dependency path.
 * @param baseFile - the HTML file's path, as the tab address carries it.
 * @param signal - cancellation.
 * @param hostId - execution host that holds the file; absent for this machine.
 * @returns the complete-byte result, including declared failures.
 */
export type ReadRelated = (sessionId: string, relativePath: string, baseFile: string, signal: AbortSignal, hostId?: string) => Promise<RemoteResultLike<RelatedFile>>

/** Session, execution host and path named by a session-scoped file address. */
export interface SessionFile {
  readonly sessionId: string
  /** Execution host that holds the file; absent for this machine. */
  readonly hostId?: string
  readonly path: string
}

/**
 * The Session, execution host and path one `dsh-resource://file/session/…` address names.
 * @param address - tab resource address.
 * @returns the parts; other addresses throw.
 */
export function sessionFileOf(address: string): SessionFile {
  const parsed = parseFileAddress(address)
  if (parsed?.scope !== 'session') throw new Error(`dsh-html: not a session file address "${address}"`)
  return { sessionId: parsed.sessionId, path: parsed.path, ...(parsed.hostId === undefined ? {} : { hostId: parsed.hostId }) }
}

/**
 * Bind dependency reads to one HTML file.
 * @param readRelated - workspace reader.
 * @param sessionId - Session whose workspace resolves the files.
 * @param baseFile - the HTML file's path.
 * @param lifetime - preview lifetime.
 * @param onDependency - receives the absolute path of every dependency read or attempted.
 * @returns a reader that strips the query and fragment and decodes one relative path.
 */
export function createReadRelative(
  readRelated: ReadRelated,
  sessionId: string,
  baseFile: string,
  lifetime: AbortSignal,
  onDependency: (absolutePath: string) => void,
): ReadRelative {
  return async (reference, signal) => {
    const suffix = reference.search(/[?#]/u)
    const path = decodeURIComponent(suffix === -1 ? reference : reference.slice(0, suffix))
    if (path.length === 0 || /^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(path) || path.includes('\0') || path.includes('\\')) {
      throw new Error('HTML dependency must use a relative file path')
    }
    const combined = AbortSignal.any([lifetime, signal])
    combined.throwIfAborted()
    const result = await readRelated(sessionId, path, baseFile, combined)
    combined.throwIfAborted()
    if (!result.ok) {
      const failed = result.error.details.path
      if (typeof failed === 'string') onDependency(failed)
      throw new Error(result.error.message)
    }
    onDependency(result.value.absolutePath)
    return result.value
  }
}
