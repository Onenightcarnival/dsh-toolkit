/** Directory and tarball I/O for version contents. */
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES, fail, type Files } from './model.ts'

/** Directories never read from a working copy. */
const SKIPPED = new Set(['node_modules', '.git', '.DS_Store'])

/**
 * Read a directory into version contents.
 * @throws EvolveError `missing` when the directory does not exist; `content` for a symlink, an empty directory or an exceeded limit.
 */
export function readDirectory(root: string, options: { managedPage?: boolean } = {}): Files {
  if (!existsSync(root) || !lstatSync(root).isDirectory()) fail('missing', root)
  const files: Files = new Map()
  let total = 0
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      if (SKIPPED.has(entry.name)) {
        if (options.managedPage && entry.name !== '.DS_Store') fail('content', `unmanaged directory in page: ${entry.name}`)
        continue
      }
      const path = join(dir, entry.name), rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) fail('content', `symbolic link: ${rel}`)
      if (entry.isDirectory()) { walk(path, rel); continue }
      if (!entry.isFile()) continue
      const stat = lstatSync(path)
      if (stat.size > MAX_FILE_BYTES) fail('content', `file too large: ${rel}`)
      total += stat.size
      if (files.size >= MAX_FILES || total > MAX_TOTAL_BYTES) fail('content', 'too many files or bytes')
      files.set(rel, { content: readFileSync(path), executable: (stat.mode & 0o111) !== 0 })
    }
  }
  walk(root, '')
  if (!files.size) fail('content', 'empty directory')
  return files
}

/** Replace `root` with exactly these files. */
export function writeDirectory(root: string, files: Files): void {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
  for (const [path, file] of files) {
    const target = join(root, ...path.split('/'))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.content)
    if (file.executable) chmodSync(target, 0o755)
  }
}

const BLOCK = 512
/** Fixed timestamp, so equal contents produce equal archives. */
const MTIME = 499162500

function field(header: Buffer, offset: number, length: number, value: string): void {
  header.write(value, offset, length, 'utf8')
}

/** Split a path into ustar `name` (100 bytes) and `prefix` (155 bytes) at a slash. */
function splitName(path: string): { name: string; prefix: string } {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: '' }
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
    const prefix = path.slice(0, i), name = path.slice(i + 1)
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix }
  }
  return fail('content', `path too long: ${path}`)
}

function tarHeader(path: string, size: number, executable: boolean): Buffer {
  const header = Buffer.alloc(BLOCK)
  const { name, prefix } = splitName(path)
  field(header, 0, 100, name)
  field(header, 100, 8, `${executable ? '0000755' : '0000644'}\0`)
  field(header, 108, 8, '0000000\0')
  field(header, 116, 8, '0000000\0')
  field(header, 124, 12, `${size.toString(8).padStart(11, '0')}\0`)
  field(header, 136, 12, `${MTIME.toString(8).padStart(11, '0')}\0`)
  header.fill(' ', 148, 156)
  header.write('0', 156)
  field(header, 257, 8, 'ustar\x0000')
  field(header, 345, 155, prefix)
  let sum = 0
  for (const byte of header) sum += byte
  field(header, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `)
  return header
}

/**
 * Build an npm-style package tarball: every file under `package/`, gzip-compressed.
 * @throws EvolveError `content` when a path does not fit the ustar header.
 */
export function packTarball(files: Files): Buffer {
  const blocks: Buffer[] = []
  for (const [path, file] of [...files].sort(([a], [b]) => a < b ? -1 : 1)) {
    blocks.push(tarHeader(`package/${path}`, file.content.length, file.executable), Buffer.from(file.content))
    const padding = (BLOCK - file.content.length % BLOCK) % BLOCK
    if (padding) blocks.push(Buffer.alloc(padding))
  }
  blocks.push(Buffer.alloc(BLOCK * 2))
  return gzipSync(Buffer.concat(blocks), { level: 9 })
}
