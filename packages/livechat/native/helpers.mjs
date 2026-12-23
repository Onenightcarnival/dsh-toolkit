/**
 * The screen capture helpers of the desktop clients. A helper is compiled on its own platform into `native/bin`, see
 * ./build.mjs; plugin builds copy the ones found there.
 */
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** File name of each platform's helper; the host starts it by this name. */
export const HELPERS = { win32: 'dsh-screen-win32-x64.exe', darwin: 'dsh-screen-darwin' }

/** Where the compiled helpers lie. */
export const HELPER_DIR = fileURLToPath(new URL('bin', import.meta.url))

/** The helpers a directory lacks. */
export function missingHelpers(dir) {
  return Object.values(HELPERS).filter(name => !existsSync(join(dir, name)))
}

/**
 * Put the compiled helpers next to a host build and name the ones that are not compiled.
 * @param dir - package directory whose `lib` holds the build.
 */
export function copyHelpers(dir) {
  const missing = missingHelpers(HELPER_DIR)
  for (const name of Object.values(HELPERS)) {
    const target = join(dir, 'lib', name)
    if (missing.includes(name)) rmSync(target, { force: true })
    else copyFileSync(join(HELPER_DIR, name), target)
  }
  if (missing.length > 0) console.warn(`Without screen capture helper: ${missing.join(', ')}`)
}
