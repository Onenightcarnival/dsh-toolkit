/** Image files stored next to an HTML file, for image replacement in the preview. */

import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { HtmlEditError } from './edit.ts'
import { IMAGE_EXTENSIONS, isHtmlPath, MAX_ASSET_BYTES, type HtmlAssetRequest } from './protocol.ts'

const MAX_DIRECTORY = 200
const MAX_NAME = 120
const MAX_SUFFIX = 99
const UNSAFE = /[\0-\u001f\u007f/\\:*?"<>|]/u
const UNSAFE_ALL = new RegExp(UNSAFE.source, 'gu')

function invalid(reason: string): never {
  throw new HtmlEditError('invalid', reason)
}

/**
 * A safe file name with an image suffix.
 * @param name - requested name.
 * @returns stem and suffix; other suffixes throw `invalid`.
 */
export function assetName(name: string): { stem: string; extension: string } {
  const clean = name.replace(UNSAFE_ALL, '-').replace(/^[.\s]+|[.\s]+$/gu, '')
  const dot = clean.lastIndexOf('.')
  const extension = dot === -1 ? '' : clean.slice(dot + 1).toLowerCase()
  if (!(IMAGE_EXTENSIONS as readonly string[]).includes(extension)) return invalid('name must have an image suffix')
  const stem = clean.slice(0, dot).replace(/[.\s]+$/gu, '').slice(0, MAX_NAME)
  return { stem: stem === '' ? 'image' : stem, extension }
}

/**
 * Read an asset request from a parsed JSON body.
 * @param body - parsed request body.
 * @returns the request and its decoded bytes; malformed fields throw `invalid`.
 */
export function parseAssetRequest(body: Record<string, unknown> | null): HtmlAssetRequest & { bytes: Buffer } {
  if (body === null) return invalid('body must be a JSON object')
  const { path, directory, name, data } = body
  if (typeof path !== 'string' || !isAbsolute(path) || !isHtmlPath(path)) return invalid('path must be an absolute .html or .htm path')
  if (typeof directory !== 'string' || directory.length > MAX_DIRECTORY) return invalid('directory must be a short relative path')
  const segments = directory === '' ? [] : directory.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || UNSAFE.test(segment))) {
    return invalid('directory must be a relative path without "." or ".." segments')
  }
  if (typeof name !== 'string' || typeof data !== 'string') return invalid('name and data must be strings')
  if (!/^[A-Za-z\d+/]*={0,2}$/u.test(data)) return invalid('data must be base64')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length === 0 || bytes.length > MAX_ASSET_BYTES) return invalid('image is empty or exceeds the size limit')
  return { path, directory, name, data, bytes }
}

/**
 * Store an image under the HTML file's directory without replacing a file.
 * @param request - validated request with decoded bytes.
 * @returns the stored file's `/`-separated path relative to the HTML file's directory.
 */
export async function storeAsset(request: HtmlAssetRequest & { bytes: Buffer }): Promise<string> {
  const { stem, extension } = assetName(request.name)
  const root = dirname(request.path)
  const target = request.directory === '' ? root : join(root, ...request.directory.split('/'))
  try {
    await mkdir(target, { recursive: true })
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)])
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) return invalid('directory leaves the HTML file directory')
    for (let suffix = 0; suffix <= MAX_SUFFIX; suffix++) {
      const file = `${stem}${suffix === 0 ? '' : `-${String(suffix)}`}.${extension}`
      try {
        await writeFile(join(target, file), request.bytes, { flag: 'wx' })
        return request.directory === '' ? file : `${request.directory}/${file}`
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  } catch (error) {
    if (error instanceof HtmlEditError) throw error
    throw new HtmlEditError('unwritable', error instanceof Error ? error.message : String(error))
  }
  throw new HtmlEditError('unwritable', 'no free file name')
}
