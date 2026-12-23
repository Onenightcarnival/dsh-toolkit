/** Plain text of Markdown, for the places that show or speak a result as a few lines of running text. */

/** A table row made of cell separators only. */
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/
/** A horizontal rule. */
const RULE = /^\s*(?:[-*_]\s*){3,}$/
/** A code fence line, with its optional language. */
const FENCE = /^\s*(?:```|~~~)[^\n]*$/

function plainLine(line: string): string {
  let text = line
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s{0,3}(?:>\s?)+/, '')
    .replace(/^(\s*)[-*+]\s+(?:\[[ xX]\]\s+)?/, '$1· ')
  if (/^\s*\|.*\|\s*$/.test(text)) text = text.trim().replace(/^\|\s*|\s*\|$/g, '').replace(/\s*\|\s*/g, '  ')
  return text
    .replace(/!?\[([^\]\n]*)\]\((?:<[^>\n]*>|[^)\n]*)\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*(?![\w*])/g, '$1')
    .replace(/`+([^`\n]+?)`+/g, '$1')
}

/**
 * Markdown as plain text: headings, emphasis, code marks, quotes, links, rules and table borders lose their marks and
 * keep their words; list items keep a bullet; line breaks stay.
 * @param markdown - Markdown text.
 * @returns the text without Markdown marks.
 */
export function plainText(markdown: string): string {
  return markdown
    .split('\n')
    .filter(line => !FENCE.test(line) && !TABLE_RULE.test(line) && !RULE.test(line))
    .map(plainLine)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const CJK = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff00-\\uffef]'
const WORD_SPACE = new RegExp(`(?<=${CJK}) +(?=${CJK})`, 'gu')

/**
 * A transcript fragment without the spaces a service puts between Chinese or Japanese words.
 * @param text - the fragment.
 * @param before - what the utterance says up to the fragment.
 * @returns the fragment; spaces next to other scripts stay.
 */
export function withoutWordSpaces(text: string, before = ''): string {
  const last = before.slice(-1)
  return (last + text).replace(WORD_SPACE, '').slice(last.length)
}
