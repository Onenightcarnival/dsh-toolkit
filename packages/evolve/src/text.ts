/** Text helpers: skill frontmatter and semantic version comparison. */

export interface Frontmatter {
  name?: string
  description?: string
  body: string
}

const unquote = (value: string) => {
  const trimmed = value.trim()
  const quoted = /^(["'])(.*)\1$/.exec(trimmed)
  return quoted ? quoted[2] ?? '' : trimmed
}

/**
 * Read `name` and `description` from a skill file's leading `---` block.
 * Only single-line scalar values are read; other keys are ignored.
 * @returns the fields found, with the text after the block as `body`; no block yields only `body`.
 */
export function parseFrontmatter(text: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { body: text }
  const fields: Record<string, string> = {}
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (pair?.[1] && pair[2] !== undefined) fields[pair[1]] = unquote(pair[2])
  }
  return { name: fields.name, description: fields.description, body: text.slice(match[0].length) }
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export const isSemver = (value: unknown): value is string => typeof value === 'string' && SEMVER.test(value)

function comparePrerelease(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  const left = a.split('.'), right = b.split('.')
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i], y = right[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y)
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1
    } else if (xn !== yn) return xn ? -1 : 1
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/**
 * Compare two semantic versions by precedence; build metadata is ignored.
 * @returns negative when `a` precedes `b`, positive when it follows, zero when equal.
 * @throws when either value is not a semantic version.
 */
export function compareSemver(a: string, b: string): number {
  const left = SEMVER.exec(a), right = SEMVER.exec(b)
  if (!left || !right) throw new Error(`not a semantic version: ${left ? b : a}`)
  for (let i = 1; i <= 3; i++) {
    const x = Number(left[i]), y = Number(right[i])
    if (x !== y) return x < y ? -1 : 1
  }
  return comparePrerelease(left[4], right[4])
}
