/** Gate checks a change passes before it takes effect. */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ID_PATTERN, SKILL_TEMPLATE_DESCRIPTION, packageName, type Actor, type CheckResult, type Config, type Files, type Kind } from './model.ts'
import { writeDirectory } from './pack.ts'
import { compareSemver, isSemver, parseFrontmatter } from './text.ts'

const decode = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8')
const failed = (detail: string): CheckResult => ({ check: 'format', outcome: 'failed', detail })

/** Parsed package.json of a plugin content, or undefined when absent or not a JSON object. */
export function readManifest(files: Files): Record<string, unknown> | undefined {
  const file = files.get('package.json')
  if (!file) return undefined
  try {
    const parsed: unknown = JSON.parse(decode(file.content))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined

function skillFormat(id: string, files: Files): CheckResult {
  const file = files.get('SKILL.md')
  if (!file) return failed('SKILL.md is missing')
  const { name, description } = parseFrontmatter(decode(file.content))
  if (name !== id) return failed(`frontmatter name must be "${id}"`)
  if (!description) return failed('frontmatter description is missing')
  if (description === SKILL_TEMPLATE_DESCRIPTION) return failed('frontmatter description is still the template text')
  if (description.length > 1024) return failed('frontmatter description exceeds 1024 characters')
  return { check: 'format', outcome: 'passed' }
}

function pluginFormat(name: string, files: Files, effectiveVersion: string | undefined): CheckResult {
  const manifest = readManifest(files)
  if (!manifest) return failed('package.json is missing or not a JSON object')
  if (manifest.name !== name) return failed(`package name must be "${name}"`)
  if (!isSemver(manifest.version)) return failed('package version is not a semantic version')
  if (effectiveVersion !== undefined && compareSemver(manifest.version, effectiveVersion) <= 0) {
    return failed(`package version must be greater than ${effectiveVersion}`)
  }
  if (typeof record(manifest.engines)?.dsh !== 'string') return failed('engines.dsh is missing')
  const patch = record(record(manifest.dsh)?.bundle)?.patch
  if (typeof patch !== 'string') return failed('dsh.bundle.patch is missing')
  if (!files.has(patch.replace(/^\.\//, ''))) return failed(`bundle patch file is missing: ${patch}`)
  return { check: 'format', outcome: 'passed' }
}

/** Whether a plugin's content carries a client half, which the host serves to the browser. */
export function hasClientHalf(files: Files): boolean {
  return record(readManifest(files)?.dsh)?.client !== undefined
}

/** The bundle a plugin's content declares as its client half: the file its `./client` export names. */
export function clientBundle(files: Files): Uint8Array | undefined {
  if (!hasClientHalf(files)) return undefined
  const target: unknown = record(readManifest(files)?.exports)?.['./client']
  const path = typeof target === 'string' ? target : record(target)?.default
  return typeof path === 'string' ? files.get(path.replace(/^\.\//, ''))?.content : undefined
}

/**
 * Structural check of a submitted content.
 * @param effectiveVersion - package version of the effective plugin version, when one exists.
 * @param name - package name a plugin must carry; defaults to the name that follows from the id.
 */
export function formatCheck(kind: Kind, id: string, files: Files, effectiveVersion?: string, name = packageName(id)): CheckResult {
  if (!ID_PATTERN.test(id)) return failed('id must be lowercase letters, digits and hyphens')
  return kind === 'skill' ? skillFormat(id, files) : pluginFormat(name, files, effectiveVersion)
}

/** Whether the package declares its own install-time scripts. */
export function hasInstallScripts(files: Files): boolean {
  const scripts = record(readManifest(files)?.scripts)
  return ['preinstall', 'install', 'postinstall'].some(name => typeof scripts?.[name] === 'string')
}

const CHECK_TIMEOUT_MS = 60_000

/**
 * Run the package's own `scripts.check` in a temporary copy of the content.
 * Dependencies are not installed at this point.
 * @returns `skipped` when the package declares no check script.
 */
export async function packageCheck(files: Files): Promise<CheckResult> {
  const script = record(readManifest(files)?.scripts)?.check
  if (typeof script !== 'string' || !script.trim()) return { check: 'packageCheck', outcome: 'skipped', detail: 'no check script' }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-evolve-check-'))
  try {
    writeDirectory(dir, files)
    const { code, output } = await new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(script, { cwd: dir, shell: true, timeout: CHECK_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      const collect = (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-2000) }
      child.stdout.on('data', collect)
      child.stderr.on('data', collect)
      child.on('error', error => resolve({ code: null, output: String(error) }))
      child.on('close', code => resolve({ code, output }))
    })
    return code === 0
      ? { check: 'packageCheck', outcome: 'passed' }
      : { check: 'packageCheck', outcome: 'failed', detail: output.trim() || `exit code ${String(code)}` }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Whether a change must wait for human approval. */
export function needsApproval(config: Config, kind: Kind, actor: Actor, files: Files): boolean {
  if (actor === 'user') return false
  if (kind === 'plugin' && hasInstallScripts(files)) return true
  if (actor === 'review' && config.scheduledChanges === 'approval') return true
  return config.gate[kind].approval
}
