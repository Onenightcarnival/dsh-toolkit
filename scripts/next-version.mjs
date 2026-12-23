#!/usr/bin/env node
/**
 * Version of a test package: the repository's next patch with a prerelease label, so that it sorts after the latest
 * release and before the next one.
 *
 *   node scripts/next-version.mjs dev.12     0.10.4 → 0.10.5-dev.12
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * @param label - prerelease label, such as `dev.12`.
 * @returns the version; a repository version that is a prerelease itself keeps its number.
 */
export function nextVersion(label) {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const [, major, minor, patch, prerelease] = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(version)
  return `${major}.${minor}.${prerelease === undefined ? Number(patch) + 1 : patch}-${label}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const label = process.argv[2]
  if (label === undefined || !/^[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$/.test(label)) {
    console.error('usage: node scripts/next-version.mjs <label>')
    process.exit(1)
  }
  console.log(nextVersion(label))
}
