/** Skills in the user's own skill directory that can be brought under management. */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ID_PATTERN, type Files } from './model.ts'
import { readDirectory } from './pack.ts'
import { parseFrontmatter } from './text.ts'

/** A skill the user may adopt. */
export interface Adoptable {
  id: string
  description: string
}

/** Where a skill of the user's directory lives: `<id>/SKILL.md`, or a flat `<id>.md`. */
function locate(root: string, id: string): { path: string; flat: boolean } | undefined {
  const directory = join(root, id)
  if (existsSync(join(directory, 'SKILL.md'))) return { path: directory, flat: false }
  const file = join(root, `${id}.md`)
  return existsSync(file) ? { path: file, flat: true } : undefined
}

function describe(root: string, id: string): Adoptable | undefined {
  const found = locate(root, id)
  if (!found || !ID_PATTERN.test(id)) return undefined
  try {
    const { name, description } = parseFrontmatter(readFileSync(found.flat ? found.path : join(found.path, 'SKILL.md'), 'utf8'))
    return name === id && description ? { id, description } : undefined
  } catch {
    return undefined
  }
}

/**
 * Skills of the user's directory whose name matches their location and that are not managed yet.
 * @param root - the user's skill directory; it may not exist.
 * @param managed - ids of managed skills.
 */
export function adoptable(root: string, managed: ReadonlySet<string>): Adoptable[] {
  if (!existsSync(root)) return []
  const ids = new Set<string>()
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    if (entry.isDirectory()) ids.add(entry.name)
    else if (entry.isFile() && entry.name.endsWith('.md')) ids.add(entry.name.slice(0, -'.md'.length))
  }
  return [...ids].filter(id => !managed.has(id)).flatMap(id => describe(root, id) ?? []).sort((a, b) => a.id < b.id ? -1 : 1)
}

/**
 * Read one adoptable skill.
 * @returns its content as a managed skill would hold it, and a function that removes the original; undefined when it does not qualify.
 */
export function readAdoptable(root: string, id: string): { files: Files; remove(): void } | undefined {
  const found = locate(root, id)
  if (!found || !describe(root, id)) return undefined
  const files: Files = found.flat
    ? new Map([['SKILL.md', { content: readFileSync(found.path), executable: false }]])
    : readDirectory(found.path)
  return { files, remove: () => { rmSync(found.path, { recursive: true, force: true }) } }
}
