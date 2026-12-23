#!/usr/bin/env node
/**
 * Build the toolkit package for a test on this machine.
 *
 * Output: dist/local/onenightcarnival-dsh-toolkit-<next patch>-local.<time>.tgz, in place of the previous one. Each run
 * has a version of its own, so an installed package is told from the one before. It carries the screen capture helper of
 * this platform, compiled again when its source changed. Complete packages come from the preview and release workflows.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { refreshHelper } from '../packages/livechat/native/build.mjs'
import { missingHelpers } from '../packages/livechat/native/helpers.mjs'
import { nextVersion } from './next-version.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TOOLKIT = join(ROOT, 'packages', 'toolkit')
const OUT_DIR = join(ROOT, 'dist', 'local')
const shell = process.platform === 'win32'

refreshHelper()
execFileSync('pnpm', ['--filter', '@onenightcarnival/dsh-toolkit', 'run', 'build'], { cwd: ROOT, stdio: 'inherit', shell })

const manifest = JSON.parse(readFileSync(join(TOOLKIT, 'package.json'), 'utf8'))
// Time of this machine's clock, as in 20261223165846.
const now = new Date()
const time = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().replace(/\D/g, '').slice(0, 14)
manifest.version = nextVersion(`local.${time}`)
// The workspace's own fields have no meaning outside of it.
delete manifest.devDependencies
delete manifest.scripts

// The version is written to a copy: the repository's files keep theirs.
const stage = mkdtempSync(join(tmpdir(), 'dsh-toolkit-'))
try {
  for (const name of [...manifest.files, 'LICENSE']) cpSync(join(TOOLKIT, name), join(stage, name), { recursive: true })
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })
  execFileSync('pnpm', ['pack', '--pack-destination', shell ? `"${OUT_DIR}"` : OUT_DIR], { cwd: stage, stdio: 'ignore', shell })
} finally {
  rmSync(stage, { recursive: true, force: true })
}

const missing = missingHelpers(join(TOOLKIT, 'lib'))
console.log(`\n${join(OUT_DIR, readdirSync(OUT_DIR)[0])}`)
if (missing.length > 0) console.log(`For this machine only: without ${missing.join(', ')}`)
