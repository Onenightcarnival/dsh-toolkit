import { cpSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Both plugin entry points load the Playwright driver relative to lib/index.js. */
export function copyDriver(dir) {
  const manifest = fileURLToPath(import.meta.resolve('playwright-core/package.json'))
  cpSync(dirname(manifest), join(dir, 'lib/driver'), {
    recursive: true,
    filter: source => !source.endsWith('node_modules'),
  })
  return manifest
}
