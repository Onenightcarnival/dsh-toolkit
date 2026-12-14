/**
 * Pages the kernel creates from its personalized page cards.
 * Such a page is a plugin package named `@dsh-local/view-<uuid>`, installed by the kernel on the user's click.
 * Once installed it is taken under management under that name, so its later changes are versioned and gated.
 */
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { ID_PATTERN, PAGE_PREFIX, type Files } from './model.ts'
import { readDirectory } from './pack.ts'

/** Managed id of a page package: the part of its name after the scope; undefined for any other package. */
export function pageId(name: string): string | undefined {
  if (!name.startsWith(PAGE_PREFIX)) return undefined
  const id = name.slice(name.indexOf('/') + 1)
  return ID_PATTERN.test(id) ? id : undefined
}

function text(files: Files, path: string): string | undefined {
  const file = files.get(path)
  return file ? new TextDecoder().decode(file.content) : undefined
}

/** Display name of a page: the title of its locale file in the preferred language, else its package description. */
function titleOf(files: Files, language: 'zh' | 'en'): string {
  const read = (path: string): unknown => {
    try { return JSON.parse(text(files, path) ?? 'null') } catch { return null }
  }
  for (const candidate of [language, language === 'zh' ? 'en' : 'zh']) {
    const title = (read(`locale/${candidate}.json`) as { meta?: { title?: unknown } } | null)?.meta?.title
    if (typeof title === 'string' && title.trim()) return title.trim()
  }
  const description = (read('package.json') as { description?: unknown } | null)?.description
  return typeof description === 'string' ? description.trim() : ''
}

/**
 * Read an installed page package.
 * @param spec - what was installed; a page is installed from an absolute directory.
 * @param modules - the profile's `node_modules`, the fallback place to read the package from.
 * @returns its content and display name; undefined when the package cannot be read.
 */
export function readPage(name: string, spec: string, modules: string | undefined, language: 'zh' | 'en'): { files: Files; title: string } | undefined {
  const candidates = [isAbsolute(spec) ? spec : undefined, modules && join(modules, name)]
  for (const candidate of candidates) {
    if (!candidate || !existsSync(candidate)) continue
    try {
      const files = readDirectory(realpathSync(candidate))
      return { files, title: titleOf(files, language) }
    } catch { /* The next place is tried. */ }
  }
  return undefined
}
