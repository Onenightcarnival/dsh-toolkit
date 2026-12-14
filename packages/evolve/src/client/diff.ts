/** Line differences between two texts, grouped into hunks with context. */

export interface DiffLine {
  type: 'same' | 'added' | 'removed'
  text: string
}

/** Above this many lines on either side the texts are shown as fully replaced. */
const MAX_LINES = 1500

const lines = (text: string) => text === '' ? [] : text.replace(/\n$/, '').split('\n')

/**
 * Line-by-line difference by longest common subsequence.
 * @returns every line of both texts in order, marked same, added or removed.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = lines(before), b = lines(after)
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return [...a.map((text): DiffLine => ({ type: 'removed', text })), ...b.map((text): DiffLine => ({ type: 'added', text }))]
  }
  const width = b.length + 1
  const table = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0)
    }
  }
  const result: DiffLine[] = []
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { result.push({ type: 'same', text: a[i] ?? '' }); i++; j++ } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) result.push({ type: 'removed', text: a[i++] ?? '' })
    else result.push({ type: 'added', text: b[j++] ?? '' })
  }
  while (i < a.length) result.push({ type: 'removed', text: a[i++] ?? '' })
  while (j < b.length) result.push({ type: 'added', text: b[j++] ?? '' })
  return result
}

/**
 * Keep changed lines with `context` unchanged lines around them.
 * @returns hunks in order; an empty list when nothing changed.
 */
export function hunks(diff: DiffLine[], context = 2): DiffLine[][] {
  const keep = new Uint8Array(diff.length)
  diff.forEach((line, index) => {
    if (line.type === 'same') return
    for (let k = Math.max(0, index - context); k <= Math.min(diff.length - 1, index + context); k++) keep[k] = 1
  })
  const result: DiffLine[][] = []
  let current: DiffLine[] | undefined
  diff.forEach((line, index) => {
    if (!keep[index]) { current = undefined; return }
    if (!current) { current = []; result.push(current) }
    current.push(line)
  })
  return result
}
