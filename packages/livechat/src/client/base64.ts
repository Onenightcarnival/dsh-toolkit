/** Base64 of binary data in the browser. */

/** Bytes converted per `String.fromCharCode` call. */
const CHUNK = 0x8000

/**
 * Encode bytes as base64.
 * @param bytes - binary data.
 * @returns the base64 text.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK))
  }
  return btoa(binary)
}

/**
 * Decode base64 into bytes.
 * @param text - base64 text.
 * @returns the binary data.
 */
export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * Convert float samples to little-endian 16-bit PCM.
 * @param samples - samples in [-1, 1]; values outside are clipped.
 * @returns two bytes per sample.
 */
export function floatToPcm16(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  samples.forEach((sample, index) => {
    const clipped = Math.max(-1, Math.min(1, sample))
    view.setInt16(index * 2, Math.round(clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff), true)
  })
  return bytes
}
