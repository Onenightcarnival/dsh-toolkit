/** Contracts shared by the host routes and the client: edit operations, image files and their limits. */

/** Route of the in-place edit. */
export const HTML_EDIT_API = '/api/dsh-html/edit'

/** Route that stores an image file next to an HTML file. */
export const HTML_ASSET_API = '/api/dsh-html/asset'

/** File suffixes the preview and the edit route accept. */
export const HTML_EXTENSIONS = ['html', 'htm'] as const

/** Largest file the edit route rewrites. */
export const MAX_EDIT_FILE_BYTES = 8 * 1024 * 1024

/** Largest replaced or replacing character data of one text change, in UTF-16 code units. */
export const MAX_EDIT_TEXT = 64 * 1024

/** Largest source span of an element operation, in UTF-16 code units. */
export const MAX_EDIT_SPAN = 1024 * 1024

/** Largest stored image file. */
export const MAX_ASSET_BYTES = 4 * 1024 * 1024

/** Attributes the edit route sets or removes. */
export const EDIT_ATTRIBUTES = ['style', 'src', 'alt', 'width', 'height'] as const

/** One attribute the edit route sets or removes. */
export type EditAttribute = typeof EDIT_ATTRIBUTES[number]

/** Image suffixes the asset route stores. */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp'] as const

/**
 * One character data replacement.
 * Offsets are UTF-16 indexes into the decoded file text without its byte order mark.
 */
export interface TextChange {
  /** First replaced index. */
  readonly start: number
  /** Index after the last replaced character. */
  readonly end: number
  /** Current source text in `[start, end)`. */
  readonly expected: string
  /** New source text: character data without `<`. */
  readonly replacement: string
}

/**
 * One edit. Every operation names the current source text of the span it
 * touches; a mismatch refuses the edit. The host composes all new markup from
 * the file's own text, a whitelisted attribute name and an escaped value.
 */
export type HtmlEditOperation =
  /** Replace character data in ascending, non-overlapping ranges. */
  | { readonly kind: 'text'; readonly changes: readonly TextChange[] }
  /**
   * Set or remove one attribute. `[start, end)` covers the existing attribute,
   * or is empty at the insertion point inside the start tag. `value: null` removes it.
   */
  | { readonly kind: 'attribute'; readonly start: number; readonly end: number; readonly expected: string; readonly name: EditAttribute; readonly value: string | null }
  /** Remove the span. */
  | { readonly kind: 'remove'; readonly start: number; readonly end: number; readonly expected: string }
  /** Repeat the span after itself, separated by whitespace. */
  | { readonly kind: 'duplicate'; readonly start: number; readonly end: number; readonly expected: string; readonly separator: string }
  /** Exchange `[start, firstEnd)` and `[secondStart, end)`; the text between them stays. */
  | { readonly kind: 'swap'; readonly start: number; readonly firstEnd: number; readonly secondStart: number; readonly end: number; readonly expected: string }
  /** Revert an applied edit of this host process. */
  | { readonly kind: 'undo'; readonly id: string }
  /** Apply a reverted edit again. */
  | { readonly kind: 'redo'; readonly id: string }

/** Edit request body: the absolute path of the HTML file and one operation. */
export type HtmlEditRequest = { readonly path: string } & HtmlEditOperation

/** Outcome codes of the routes. */
export type HtmlEditFailure = 'invalid' | 'conflict' | 'unreadable' | 'unwritable'

/** A refused request. */
export interface HtmlFailure {
  readonly ok: false
  readonly code: HtmlEditFailure
  readonly error: string
}

/** An applied edit: `[start, end)` of the previous text became `replacement`. */
export interface HtmlEditApplied {
  readonly ok: true
  /** Journal id for `undo` and `redo`. */
  readonly id: string
  readonly start: number
  readonly end: number
  readonly replacement: string
}

/** Edit response body. */
export type HtmlEditResponse = HtmlEditApplied | HtmlFailure

/** Asset request body: an image stored in `directory` under the HTML file's directory. */
export interface HtmlAssetRequest {
  /** Absolute path of the HTML file. */
  readonly path: string
  /** Directory relative to the HTML file's directory, `/`-separated; empty for the same directory. */
  readonly directory: string
  /** File name; the host replaces unsafe characters and avoids existing names. */
  readonly name: string
  /** File bytes as base64. */
  readonly data: string
}

/** Asset response body: the stored file's path relative to the HTML file's directory. */
export type HtmlAssetResponse = { readonly ok: true; readonly reference: string } | HtmlFailure

/**
 * Whether a path names an HTML file by its suffix.
 * @param path - file path or name.
 * @returns true for `.html` and `.htm`, any letter case.
 */
export function isHtmlPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot !== -1 && (HTML_EXTENSIONS as readonly string[]).includes(path.slice(dot + 1).toLowerCase())
}
