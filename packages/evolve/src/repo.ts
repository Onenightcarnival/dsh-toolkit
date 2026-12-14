/**
 * Version contents as git objects in a bare repository.
 *
 * Refs:
 * - `refs/heads/<kind>/<id>`: the effective version.
 * - `refs/evolve/<kind>/<id>/v<n>`: version n.
 * - `refs/evolve/<kind>/<id>/c/<record>`: the content of every record, effective or not.
 */
import fs from 'node:fs'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import git from 'isomorphic-git'
import type { Actor, Files, Kind } from './model.ts'

const AUTHOR: Record<Actor, string> = { agent: 'agent', review: 'scheduled review', user: 'user' }
const EMAIL = 'evolve@dsh.invalid'

interface TreeEntry { mode: string; path: string; oid: string; type: 'blob' | 'tree' | 'commit' }

export const headRef = (kind: Kind, id: string) => `refs/heads/${kind}/${id}`
export const versionRef = (kind: Kind, id: string, version: number) => `refs/evolve/${kind}/${id}/v${version}`
export const recordRef = (kind: Kind, id: string, record: string) => `refs/evolve/${kind}/${id}/c/${record}`

export class Repo {
  private constructor(readonly gitdir: string) {}

  /** Open the repository at `gitdir`, creating it when absent. */
  static async open(gitdir: string): Promise<Repo> {
    if (!existsSync(join(gitdir, 'HEAD'))) {
      mkdirSync(gitdir, { recursive: true })
      await git.init({ fs, dir: gitdir, bare: true, defaultBranch: 'main' })
    }
    return new Repo(gitdir)
  }

  private async writeTree(files: [string, { content: Uint8Array; executable: boolean }][]): Promise<string> {
    const entries: TreeEntry[] = []
    const directories = new Map<string, [string, { content: Uint8Array; executable: boolean }][]>()
    for (const [path, file] of files) {
      const slash = path.indexOf('/')
      if (slash === -1) {
        const oid = await git.writeBlob({ fs, gitdir: this.gitdir, blob: file.content })
        entries.push({ mode: file.executable ? '100755' : '100644', path, oid, type: 'blob' })
        continue
      }
      const name = path.slice(0, slash)
      const children = directories.get(name) ?? []
      children.push([path.slice(slash + 1), file])
      directories.set(name, children)
    }
    for (const [name, children] of directories) {
      entries.push({ mode: '040000', path: name, oid: await this.writeTree(children), type: 'tree' })
    }
    return git.writeTree({ fs, gitdir: this.gitdir, tree: entries })
  }

  /**
   * Store one complete content as a commit.
   * @param parent - commit of the version the content was written against, if any.
   * @returns the commit id.
   */
  async commit(files: Files, options: { parent?: string; message: string; actor: Actor; time: Date }): Promise<string> {
    const tree = await this.writeTree([...files])
    const who = { name: AUTHOR[options.actor], email: EMAIL, timestamp: Math.floor(options.time.getTime() / 1000), timezoneOffset: 0 }
    return git.writeCommit({
      fs,
      gitdir: this.gitdir,
      commit: { message: `${options.message}\n`, tree, parent: options.parent ? [options.parent] : [], author: who, committer: who },
    })
  }

  private async readTree(oid: string, prefix: string, out: Files): Promise<void> {
    const { tree } = await git.readTree({ fs, gitdir: this.gitdir, oid })
    for (const entry of tree) {
      const path = prefix ? `${prefix}/${entry.path}` : entry.path
      if (entry.type === 'tree') await this.readTree(entry.oid, path, out)
      else if (entry.type === 'blob') {
        const { blob } = await git.readBlob({ fs, gitdir: this.gitdir, oid: entry.oid })
        out.set(path, { content: blob, executable: entry.mode === '100755' })
      }
    }
  }

  /** Read the complete content of a commit. */
  async read(commit: string): Promise<Files> {
    const { commit: object } = await git.readCommit({ fs, gitdir: this.gitdir, oid: commit })
    const files: Files = new Map()
    await this.readTree(object.tree, '', files)
    return files
  }

  async setRef(ref: string, commit: string): Promise<void> {
    await git.writeRef({ fs, gitdir: this.gitdir, ref, value: commit, force: true })
  }

  async deleteRef(ref: string): Promise<void> {
    await git.deleteRef({ fs, gitdir: this.gitdir, ref }).catch(() => undefined)
  }
}

/** Paths whose bytes differ between two contents, each marked added, removed or modified. */
export function changedPaths(before: Files | undefined, after: Files): { path: string; change: 'added' | 'removed' | 'modified' }[] {
  const result: { path: string; change: 'added' | 'removed' | 'modified' }[] = []
  for (const [path, file] of after) {
    const old = before?.get(path)
    if (!old) result.push({ path, change: 'added' })
    else if (old.executable !== file.executable || Buffer.compare(old.content, file.content) !== 0) result.push({ path, change: 'modified' })
  }
  for (const path of before?.keys() ?? []) if (!after.has(path)) result.push({ path, change: 'removed' })
  return result.sort((a, b) => a.path < b.path ? -1 : 1)
}
