/** Making a version effective: skills are written to the live skill directory, plugins are packed and installed. */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { packageName, type Files } from './model.ts'
import { stagePage, type PageUpdate } from './reload.ts'
import { readManifest } from './gate.ts'
import { packTarball, writeDirectory } from './pack.ts'

export interface ApplyResult {
  ok: boolean
  unchanged?: boolean
  detail?: string
  /** The host accepted the package but runs it, or serves its client half, only after a restart. */
  restartRequired?: boolean
}

/** The host's package management, reduced to what applying a plugin version needs. */
export interface PluginHost {
  profile?: string
  /** Install a tarball over any installed version of the same package; refuse another name or version. */
  install(spec: string, expected: { name: string; version: string }): Promise<ApplyResult>
  /** An absent package is already removed. */
  remove(name: string): Promise<void>
  /**
   * After an installation the host reported as applied: publish the package's client half and say whether the host
   * serves this content now.
   * @returns `restart` when the content is served only after the host restarts.
   */
  settle?(name: string, files: Files): Promise<'live' | 'restart'>
}

export class Applier {
  /**
   * @param home - the evolve data directory.
   * @param host - absent when the host offers no package management; plugin versions then fail to apply.
   * @param skillsChanged - called after the live skill directory changed.
   */
  constructor(private readonly home: string, private readonly host: PluginHost | undefined, private readonly skillsChanged: () => void) {}

  /** Directory scanned for effective skills: one subdirectory per skill. */
  get skillRoot(): string {
    return join(this.home, 'live', 'skills')
  }

  applySkill(id: string, files: Files): ApplyResult {
    const target = join(this.skillRoot, id), staged = `${target}.next`
    try {
      writeDirectory(staged, files)
      rmSync(target, { recursive: true, force: true })
      renameSync(staged, target)
    } catch (error) {
      rmSync(staged, { recursive: true, force: true })
      return { ok: false, detail: String(error) }
    }
    this.skillsChanged()
    return { ok: true }
  }

  removeSkill(id: string): void {
    rmSync(join(this.skillRoot, id), { recursive: true, force: true })
    this.skillsChanged()
  }

  /** Immutable tarball of one plugin version; the path stays valid for as long as the version is installed. */
  private artifact(id: string, version: string, commit: string, files: Files): string {
    const path = join(this.home, 'artifacts', id, `${version}-${commit.slice(0, 12)}.tgz`)
    if (!existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, packTarball(files))
    }
    return path
  }

  /** Updates and rollbacks publish the same version contents to both runtime locations. */
  async applyPlugin(id: string, files: Files, commit: string, name = packageName(id), previous?: Files): Promise<ApplyResult> {
    if (!this.host) return { ok: false, unchanged: true, detail: 'plugin management is unavailable in this host' }
    const version = readManifest(files)?.version
    if (typeof version !== 'string') return { ok: false, unchanged: true, detail: 'package.json has no version' }
    let page: PageUpdate | undefined
    let changed = false
    let result: ApplyResult
    try {
      const spec = `file:${this.artifact(id, version, commit, files)}`
      if (previous) {
        page = stagePage(this.host.profile, name, files, previous)
        await this.host.remove(name)
        changed = true
        page?.publish()
      }
      changed = true
      result = await this.host.install(spec, { name, version })
      if (result.ok && !result.restartRequired && await this.host.settle?.(name, files) === 'restart') {
        result = { ok: true, restartRequired: true }
      }
    } catch (error) {
      result = { ok: false, unchanged: !changed, detail: String(error) }
    }
    try {
      page?.finish(result.ok)
    } catch (error) {
      return { ok: false, detail: `${result.detail ?? name} (page cleanup: ${String(error)})` }
    }
    return result
  }

  async removePlugin(id: string, name = packageName(id)): Promise<void> {
    await this.host?.remove(name).catch(() => undefined)
  }
}
