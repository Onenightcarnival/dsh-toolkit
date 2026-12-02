/** Path forms of a file better-sidebar hands a viewer. */

const ABSOLUTE = /^(?:\/|[a-z]:[\\/]|\\\\)/iu

/**
 * The absolute path of a viewer path.
 * @param path - path better-sidebar hands the viewer.
 * @param cwd - Session working directory.
 * @returns the absolute path, or undefined when neither is absolute.
 */
export function absoluteOf(path: string, cwd: string | undefined): string | undefined {
  if (ABSOLUTE.test(path)) return path
  if (cwd === undefined || !ABSOLUTE.test(cwd)) return undefined
  return `${cwd.replace(/[\\/]+$/u, '')}/${path}`
}

/**
 * The path a quote names: relative inside the working directory, otherwise as given.
 * @param path - absolute or relative file path.
 * @param cwd - Session working directory.
 * @returns the quoted path.
 */
export function quotePathOf(path: string, cwd: string | undefined): string {
  if (cwd === undefined) return path
  const root = cwd.replace(/[\\/]+$/u, '')
  const next = path.charAt(root.length)
  return root.length > 0 && path.startsWith(root) && (next === '/' || next === '\\') ? path.slice(root.length + 1).replaceAll('\\', '/') : path
}
