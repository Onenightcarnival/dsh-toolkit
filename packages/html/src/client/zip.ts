/** A ZIP archive writer: stored (uncompressed) entries with UTF-8 names. */

/** One archive entry. */
export interface ZipEntry {
  /** `/`-separated path inside the archive. */
  readonly path: string
  readonly data: Uint8Array
}

const TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = (value & 1) === 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  return value >>> 0
})

/**
 * CRC-32 of bytes.
 * @param data - input bytes.
 * @returns the checksum as an unsigned 32-bit integer.
 */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of data) crc = (TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Build an archive.
 * @param entries - files; later entries with an earlier path are dropped.
 * @param now - modification time of every entry.
 * @returns the archive bytes.
 */
export function zip(entries: readonly ZipEntry[], now = new Date()): Uint8Array {
  const encoder = new TextEncoder()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = (Math.max(now.getFullYear() - 1980, 0) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const seen = new Set<string>()
  const parts: Uint8Array[] = []
  const directory: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    if (seen.has(entry.path)) continue
    seen.add(entry.path)
    const name = encoder.encode(entry.path)
    const checksum = crc32(entry.data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800, true)
    local.setUint16(8, 0, true)
    local.setUint16(10, time, true)
    local.setUint16(12, date, true)
    local.setUint32(14, checksum, true)
    local.setUint32(18, entry.data.byteLength, true)
    local.setUint32(22, entry.data.byteLength, true)
    local.setUint16(26, name.byteLength, true)
    local.setUint16(28, 0, true)
    const central = new DataView(new ArrayBuffer(46))
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    central.setUint16(6, 20, true)
    central.setUint16(8, 0x0800, true)
    central.setUint16(10, 0, true)
    central.setUint16(12, time, true)
    central.setUint16(14, date, true)
    central.setUint32(16, checksum, true)
    central.setUint32(20, entry.data.byteLength, true)
    central.setUint32(24, entry.data.byteLength, true)
    central.setUint16(28, name.byteLength, true)
    central.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), name, entry.data)
    directory.push(new Uint8Array(central.buffer), name)
    offset += 30 + name.byteLength + entry.data.byteLength
  }
  const size = directory.reduce((total, part) => total + part.byteLength, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, seen.size, true)
  end.setUint16(10, seen.size, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  const archive = new Uint8Array(offset + size + 22)
  let cursor = 0
  for (const part of [...parts, ...directory, new Uint8Array(end.buffer)]) {
    archive.set(part, cursor)
    cursor += part.byteLength
  }
  return archive
}
