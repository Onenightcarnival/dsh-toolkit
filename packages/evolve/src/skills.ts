/** Skill provider over the live skill directory: one `<id>/SKILL.md` per effective skill. */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate } from '@deepseek-ai/dsh-skill'
import { parseFrontmatter } from './text.ts'

export const PROVIDER = 'dsh-evolve'
/** Between the host's custom directories (300) and the user's own skills (400). */
const RANK = 350

function readSkill(root: string, id: string): { description: string; content: string; path: string } | undefined {
  const path = join(root, id, 'SKILL.md')
  if (!existsSync(path)) return undefined
  const { name, description, body } = parseFrontmatter(readFileSync(path, 'utf8'))
  return name === id && description ? { description, content: body, path } : undefined
}

/**
 * Register the provider.
 * @param root - the live skill directory; it may not exist yet.
 * @returns a function that invalidates the host's skill catalog after the directory changed.
 */
export function registerSkillProvider(ctx: Context, root: string): () => void {
  let invalidate = (): void => undefined
  ctx.skills.registerProvider((control) => {
    invalidate = control.invalidate
    return {
      name: PROVIDER,
      list: () => {
        const candidates: SkillCandidate[] = []
        for (const entry of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
          if (!entry.isDirectory()) continue
          const skill = readSkill(root, entry.name)
          if (!skill) continue
          const directory = join(root, entry.name)
          candidates.push({
            name: entry.name,
            description: skill.description,
            invocation: { modelInvocable: true, userInvocable: true },
            provider: PROVIDER,
            source: 'custom',
            rank: RANK,
            path: skill.path,
            resourceBase: { kind: 'directory', path: directory.split(sep).join('/') },
            locator: entry.name,
          })
        }
        return Promise.resolve(candidates)
      },
      get: (candidate) => {
        const { rank: _rank, locator: _locator, ...summary } = candidate
        const skill = readSkill(root, candidate.name)
        if (!skill) {
          control.invalidate()
          return Promise.resolve(undefined)
        }
        return Promise.resolve({ ...summary, content: skill.content })
      },
    }
  })
  return () => invalidate()
}
