/** Making a version effective: skills are written to the live skill directory, plugins are packed and installed. */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { packageName, type Files } from './model.ts'
import { readManifest } from './gate.ts'
import { packTarball, writeDirectory } from './pack.ts'

export interface ApplyResult {
  ok: boolean
  detail?: string
  /** The host accepted the package but runs it, or serves its client half, only after a restart. */
  restartRequired?: boolean
}

/** The host's package management, reduced to what applying a plugin version needs. */
export interface PluginHost {
  /** Install a tarball over any installed version of the same package; refuse another name or version. */
  install(spec: string, expected: { name: string; version: string }): Promise<ApplyResult>
  /** Remove an installed package; an absent package is not an error, and a package the host keeps stays installed. */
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

  /**
   * @param name - package name the version must install as.
   * @param replace - remove the installed package first. The host composes a package's entries anew only when the
   * package arrives, so a change of version replaces in two steps; an installation over a running package leaves the
   * modules the host already loaded and the client half it already serves in place.
   * @returns `restartRequired` when the host accepted the package and still runs or serves the earlier content.
   */
  async applyPlugin(id: string, files: Files, commit: string, name = packageName(id), replace = false): Promise<ApplyResult> {
    if (!this.host) return { ok: false, detail: 'plugin management is unavailable in this host' }
    const version = readManifest(files)?.version
    if (typeof version !== 'string') return { ok: false, detail: 'package.json has no version' }
    try {
      // A package the host could not remove stays in place; the installation then goes over it, and what the host
      // serves afterwards is checked either way.
      if (replace) await this.host.remove(name).catch(() => undefined)
      const result = await this.host.install(`file:${this.artifact(id, version, commit, files)}`, { name, version })
      if (!result.ok || result.restartRequired) return result
      const served = await this.host.settle?.(name, files).catch(() => 'restart' as const)
      return served === 'restart' ? { ok: true, restartRequired: true } : result
    } catch (error) {
      return { ok: false, detail: String(error) }
    }
  }

  async removePlugin(id: string, name = packageName(id)): Promise<void> {
    await this.host?.remove(name).catch(() => undefined)
  }
}
