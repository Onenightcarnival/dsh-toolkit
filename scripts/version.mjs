#!/usr/bin/env node
/**
 * Shared version for packages, extension manifests and OTel.
 *
 *   node scripts/version.mjs set <version>     synchronize version fields
 *   node scripts/version.mjs check <version>   exit 1 on a mismatch
 *
 * Browser manifests: numeric version only.
 * Release artifacts: version from the pushed tag.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

const FILES = [
  { path: 'package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/rdb/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/memory/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/s3/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/http/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/subscriptions/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/otel/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/otel/src/index.js', field: /^(export const PLUGIN_VERSION = )'([^']*)'/m, quote: '\'' },
  { path: 'packages/browser-bridge/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/browser-workspace/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/config-center/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/gateway/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/html/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/voice/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/livechat/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/evolve/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'packages/toolkit/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'extensions/dsh-browser/package.json', field: /^(\s*"version":\s*)"([^"]*)"/m },
  { path: 'extensions/dsh-browser/manifest.json', field: /^(\s*"version":\s*)"([^"]*)"/m, numericOnly: true },
  { path: 'extensions/dsh-browser/manifest.firefox.json', field: /^(\s*"version":\s*)"([^"]*)"/m, numericOnly: true },
]

const [command, version] = process.argv.slice(2)
if ((command !== 'set' && command !== 'check') || version === undefined || !VERSION_RE.test(version)) {
  console.error('usage: node scripts/version.mjs <set|check> <X.Y.Z[-prerelease]>')
  process.exit(1)
}

// Every file is read and matched before the first one is written.
const entries = FILES.map((file) => {
  const target = join(ROOT, file.path)
  const text = readFileSync(target, 'utf8')
  const match = file.field.exec(text)
  if (match === null) throw new Error(`${file.path}: no version field`)
  return { file, target, text, match }
})

let mismatches = 0
for (const { file, target, text, match } of entries) {
  const expected = file.numericOnly ? version.replace(/-.*$/, '') : version
  if (command === 'set') {
    const quote = file.quote ?? '"'
    writeFileSync(target, text.replace(file.field, `$1${quote}${expected}${quote}`))
    console.log(`${file.path}: ${expected}`)
  } else if (match[2] === expected) {
    console.log(`${file.path}: ${expected}`)
  } else {
    console.error(`${file.path}: ${match[2]} (expected ${expected})`)
    mismatches++
  }
}
if (mismatches > 0) {
  console.error(`\n${mismatches} file(s) do not carry ${version}; run: node scripts/version.mjs set ${version}`)
  process.exit(1)
}
