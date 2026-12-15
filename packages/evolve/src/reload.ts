import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { clientBundle, hasClientHalf, readManifest } from './gate.ts'
import { PAGE_PREFIX, type Files } from './model.ts'
import { readDirectory, writeDirectory } from './pack.ts'

export interface PageUpdate {
  publish(): void
  finish(accepted: boolean): void
}

/** Only the kernel's original, package-owned page directory can be a second runtime location. */
export function stagePage(profile: string | undefined, name: string, files: Files, previous: Files): PageUpdate | undefined {
  if (!profile || !name.startsWith(PAGE_PREFIX)) return undefined
  const uuid = name.slice(PAGE_PREFIX.length)
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(uuid)) return undefined
  const parent = join(profile, 'created-plugins'), target = join(parent, uuid)
  if (!existsSync(target)) return undefined
  if (!lstatSync(parent).isDirectory() || !lstatSync(target).isDirectory()) throw new Error('invalid page directory')
  const original = readDirectory(target, { managedPage: true })
  if (readManifest(original)?.name !== name || readManifest(files)?.name !== name) throw new Error('page package name mismatch')
  for (const path of files.keys()) {
    if (path.split('/').some(part => !part || part === '.' || part === '..' || part === 'node_modules' || part === '.git' || /[\\:]/.test(part))) {
      throw new Error(`invalid page file: ${path}`)
    }
  }
  // Untracked files belong to the user. Only versioned files may disappear on rollback.
  const contents = new Map(files)
  for (const [path, file] of original) {
    if (!previous.has(path) && !contents.has(path)) contents.set(path, file)
  }
  const current = lstatSync(target)
  const temp = mkdtempSync(join(parent, '.evolve-'))
  const old = join(temp, 'previous'), next = join(temp, 'next')
  try {
    writeDirectory(next, contents)
  } catch (error) {
    rmSync(temp, { recursive: true, force: true })
    throw error
  }
  let published = false
  return {
    publish() {
      const stat = lstatSync(target)
      if (!lstatSync(parent).isDirectory() || !stat.isDirectory() || stat.ino !== current.ino || stat.dev !== current.dev) throw new Error('page directory changed')
      renameSync(target, old)
      try {
        renameSync(next, target)
        published = true
      } catch (error) {
        renameSync(old, target)
        throw error
      }
    },
    finish(accepted) {
      if (published && !accepted) {
        renameSync(target, next)
        renameSync(old, target)
      }
      if (!accepted && existsSync(old)) return
      rmSync(temp, { recursive: true, force: true })
    },
  }
}

export interface HotReload {
  runExclusive<T>(operation: () => Promise<T>): Promise<T>
  reconcileProfile(requiredIds: string[]): Promise<{ restartReason?: string; pending: readonly unknown[] }>
}

export interface ClientModules {
  rebuilt(id: string): string | undefined
  artifactBaseline(id: string): { path: string } | undefined
  graph(): { entries: ReadonlyArray<{ id: string; rev: string }> }
}

/** Package operations hold their own HMR lock. Reconciliation runs after the install has returned. */
export async function reload(hmr: HotReload | undefined, ids: string[]): Promise<'live' | 'restart'> {
  if (!hmr) return 'restart'
  const result = await hmr.runExclusive(() => hmr.reconcileProfile(ids))
  return result.restartReason !== undefined || result.pending.length > 0 ? 'restart' : 'live'
}

/** A registration of an installed package, with the Loader entry running it. */
export interface BundleRow {
  rowId: string
  entryId?: unknown
}

/** The host's state of one Loader entry. */
export interface InventoryEntry {
  entryId: unknown
  enabled?: boolean
  fiberPhase: string | null
  diagnostic?: string
}

/**
 * Every registration of the package runs, except those the profile switched off.
 * @param entries - the host's Loader entries; without them only the presence of each registration is checked.
 * @throws the entry's diagnostic, or the id of the registration that does not run.
 */
export function verifyRows(rows: readonly BundleRow[], entries: readonly InventoryEntry[] | undefined): void {
  for (const row of rows) {
    const entry = entries?.find(item => item.entryId === row.entryId)
    if (entry?.enabled === false) continue
    if (!row.entryId || (entries && entry?.fiberPhase !== 'active')) {
      throw new Error(entry?.diagnostic ?? `inactive plugin entry: ${row.rowId}`)
    }
  }
}

export function verifyClient(modules: ClientModules | undefined, name: string, files: Files): void {
  if (!modules || !hasClientHalf(files)) return
  const expected = clientBundle(files)
  const revision = modules.rebuilt(name)
  const served = modules.artifactBaseline(name)?.path
  if (!expected || !revision || !served || !Buffer.from(expected).equals(readFileSync(served))
    || !modules.graph().entries.some(entry => entry.id === name && entry.rev === revision)) {
    throw new Error(`client bundle was not published: ${name}`)
  }
}
