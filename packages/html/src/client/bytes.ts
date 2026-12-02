/** UTF-8 decoding of file bytes and base64 encoding of iframe payloads. */

const BASE64_CHUNK_BYTES = 0x8000

/**
 * Decode complete UTF-8 text; a leading byte order mark is dropped.
 * @param data - complete UTF-8 bytes.
 * @returns decoded text; invalid UTF-8 throws.
 */
export function decodeText(data: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(data)
}

/**
 * Base64 of raw bytes.
 * @param bytes - any bytes.
 * @returns base64 text.
 */
export function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES)))
  }
  return btoa(chunks.join(''))
}

/**
 * Base64 of the UTF-8 encoding of a string.
 * @param text - Unicode text.
 * @returns base64 text.
 */
export function encodeText(text: string): string {
  return encodeBase64(new TextEncoder().encode(text))
}
