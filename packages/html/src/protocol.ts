/** Contracts shared by the host route and the client: the text edit endpoint and its limits. */

/** Route of the in-place text edit. */
export const HTML_EDIT_API = '/api/dsh-html/edit'

/** File suffixes the preview and the edit route accept. */
export const HTML_EXTENSIONS = ['html', 'htm'] as const

/** Largest file the edit route rewrites. */
export const MAX_EDIT_FILE_BYTES = 8 * 1024 * 1024

/** Largest replaced or replacing text, in UTF-16 code units. */
export const MAX_EDIT_TEXT = 64 * 1024

/**
 * One text replacement inside an HTML file.
 * Offsets are UTF-16 indexes into the decoded file text without its byte order mark.
 */
export interface HtmlEditRequest {
  /** Absolute path of the HTML file in the host filesystem. */
  readonly path: string
  /** First replaced index. */
  readonly start: number
  /** Index after the last replaced character. */
  readonly end: number
  /** Current source text in `[start, end)`; a mismatch refuses the edit. */
  readonly expected: string
  /** New source text: character data without `<`. */
  readonly replacement: string
}

/** Outcome codes of the edit route. */
export type HtmlEditFailure = 'invalid' | 'conflict' | 'unreadable' | 'unwritable'

/** Response body: `{ ok: true }`, or the failure code and message. */
export type HtmlEditResponse = { readonly ok: true } | { readonly ok: false; readonly code: HtmlEditFailure; readonly error: string }

/**
 * Whether a path names an HTML file by its suffix.
 * @param path - file path or name.
 * @returns true for `.html` and `.htm`, any letter case.
 */
export function isHtmlPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot !== -1 && (HTML_EXTENSIONS as readonly string[]).includes(path.slice(dot + 1).toLowerCase())
}
