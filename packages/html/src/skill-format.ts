/** Skill file format: a frontmatter block with `name` and `description`, then the Markdown body. */

/** One parsed skill. */
export interface BundledSkill {
  readonly name: string
  readonly description: string
  readonly content: string
}

/**
 * Parse a skill file.
 * @param raw - file text with a frontmatter block.
 * @returns name, description and body; a missing field throws.
 */
export function parseSkill(raw: string): BundledSkill {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(raw)
  if (match === null) throw new Error('skill has no frontmatter')
  const field = (key: string): string => {
    const line = new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match[1] as string)
    if (line?.[1] === undefined) throw new Error(`skill frontmatter has no ${key}`)
    return line[1].trim()
  }
  return { name: field('name'), description: field('description'), content: raw.slice(match[0].length).trim() }
}
