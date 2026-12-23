#!/usr/bin/env node
/**
 * Input: package and extension builds; `--build` builds them first.
 * `--partial` packs without the screen capture helpers of other platforms; such packages are for tests on this machine.
 * Output: dist/
 *   onenightcarnival-dsh-{rdb,s3,http,otel,bridge-browser,browser-workspace,subscriptions,config-center,memory,gateway,html,voice,livechat,evolve,toolkit}-<v>.tgz
 *   dsh-browser-extension-chrome-<v>.zip (extension entries at archive root)
 *   SHA256SUMS.txt
 * Check: featured.json lists every plugin package and the extension zip, and
 * nothing else; the desktop featured page reads it from the release tag.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { missingHelpers } from '../packages/livechat/native/helpers.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PLUGINS = ['packages/rdb', 'packages/s3', 'packages/http', 'packages/otel', 'packages/browser-bridge', 'packages/browser-workspace', 'packages/subscriptions', 'packages/config-center', 'packages/memory', 'packages/gateway', 'packages/html', 'packages/voice', 'packages/livechat', 'packages/evolve', 'packages/toolkit']
const EXTENSION_DIR = join(ROOT, 'extensions', 'dsh-browser')
const OUT_DIR = join(ROOT, 'dist')
const CATALOG = join(ROOT, 'featured.json')
const shell = process.platform === 'win32'

const args = new Set(process.argv.slice(2))

function run(cmd, cmdArgs, cwd) {
  const result = spawnSync(cmd, cmdArgs, { cwd, stdio: 'inherit', shell })
  if (result.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')} failed with status ${String(result.status)}`)
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** Zip a directory with its entries at the archive root. */
function zipDirectory(dir, target) {
  rmSync(target, { force: true })
  if (shell) {
    const literal = value => `'${value.replaceAll("'", "''")}'`
    const script = `$ProgressPreference = 'SilentlyContinue'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory(${literal(dir)}, ${literal(target)})`
    run('powershell', ['-NoProfile', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], dir)
    return
  }
  run('zip', ['-qr', target, '.'], dir)
}

const catalog = JSON.parse(readFileSync(CATALOG, 'utf8')).packages

/** Exit when featured.json does not name exactly the packed plugins and the extension zip. */
function checkCatalog(artifacts) {
  const problems = []
  const plugins = PLUGINS.map(dir => JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')).name)
  const listed = catalog.filter(entry => entry.kind !== 'file').map(entry => entry.name)
  for (const name of plugins) if (!listed.includes(name)) problems.push(`${name} is not in featured.json`)
  for (const name of listed) if (!plugins.includes(name)) problems.push(`featured.json lists ${name}, which is not packed`)
  const matched = new Set()
  for (const entry of catalog) {
    const file = artifacts.find(name => name.startsWith(`${entry.asset}-`) && name.endsWith(`.${entry.ext}`)
      && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(name.slice(entry.asset.length + 1, -entry.ext.length - 1)))
    if (file === undefined) problems.push(`featured.json entry ${entry.id} has no artifact ${entry.asset}-<version>.${entry.ext}`)
    else matched.add(file)
  }
  for (const name of artifacts) if (!matched.has(name)) problems.push(`${name} has no featured.json entry`)
  if (problems.length > 0) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
}

if (args.has('--build')) run('pnpm', ['run', 'build'], ROOT)

for (const dir of PLUGINS) {
  if (!existsSync(join(ROOT, dir, 'lib', 'index.js'))) {
    console.error(`${dir}/lib/index.js missing; run \`pnpm run build\` first or pass --build`)
    process.exit(1)
  }
}
if (!existsSync(join(EXTENSION_DIR, 'dist', 'manifest.json'))) {
  console.error('extensions/dsh-browser/dist missing; run `pnpm run build` first or pass --build')
  process.exit(1)
}

// A package without a helper reports screen sharing as unavailable on that platform.
for (const dir of ['packages/livechat', 'packages/toolkit']) {
  const missing = missingHelpers(join(ROOT, dir, 'lib'))
  if (missing.length === 0) continue
  if (args.has('--partial')) {
    console.warn(`${dir}: packed without ${missing.join(', ')}`)
    continue
  }
  console.error([
    `${dir}/lib lacks ${missing.join(', ')}.`,
    'The preview and release workflows build complete packages. For a test on this machine run `pnpm run package:local`, or pass --partial.',
  ].join('\n'))
  process.exit(1)
}

mkdirSync(OUT_DIR, { recursive: true })
for (const name of readdirSync(OUT_DIR)) rmSync(join(OUT_DIR, name), { recursive: true, force: true })

for (const dir of PLUGINS) {
  execFileSync('pnpm', ['pack', '--pack-destination', OUT_DIR], { cwd: join(ROOT, dir), stdio: 'inherit', shell })
}

const extensionVersion = JSON.parse(readFileSync(join(EXTENSION_DIR, 'package.json'), 'utf8')).version
const zipName = `dsh-browser-extension-chrome-${extensionVersion}.zip`
zipDirectory(join(EXTENSION_DIR, 'dist'), join(OUT_DIR, zipName))

const names = readdirSync(OUT_DIR).filter(name => name.endsWith('.tgz') || name.endsWith('.zip')).sort()
checkCatalog(names)
writeFileSync(join(OUT_DIR, 'SHA256SUMS.txt'), names.map(name => `${sha256(join(OUT_DIR, name))}  ${name}`).join('\n') + '\n')

for (const name of [...names, 'SHA256SUMS.txt']) {
  console.log(`${name}\t${(statSync(join(OUT_DIR, name)).size / 1024).toFixed(1)} KB`)
}
console.log(`\nArtifacts written to ${OUT_DIR}`)
