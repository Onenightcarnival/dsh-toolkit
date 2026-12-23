/** A video track made of single JPEG pictures. */
import { base64ToBytes } from './base64.ts'

/** Chromium's track that takes video frames from script. It works while the page is hidden, unlike a canvas stream. */
interface TrackGenerator extends MediaStreamTrack {
  readonly writable: WritableStream<VideoFrame>
}

type TrackGeneratorConstructor = new (init: { kind: 'video' }) => TrackGenerator

function generator(): TrackGeneratorConstructor | undefined {
  return (globalThis as { MediaStreamTrackGenerator?: TrackGeneratorConstructor }).MediaStreamTrackGenerator
}

/** Time without a new picture after which the latest one is sent again: a still screen gives no new ones, and the receiver samples the stream. */
export const REPEAT_MS = 1000

export class PictureTrack {
  readonly track: MediaStreamTrack
  private readonly writer: WritableStreamDefaultWriter<VideoFrame>
  private readonly timer: ReturnType<typeof setInterval>
  private picture?: ImageBitmap
  /** Pictures taken and the latest one shown: decoding may finish out of order. */
  private taken = 0
  private shown = 0
  private stopped = false
  private writtenAt = 0

  /** Whether the browser can build such a track. */
  static supported(): boolean { return generator() !== undefined }

  constructor() {
    const Generator = generator()
    if (Generator === undefined) throw new Error('this browser cannot build a video track from pictures')
    const track = new Generator({ kind: 'video' })
    // Text has to stay readable: resolution goes before frame rate.
    track.contentHint = 'detail'
    this.track = track
    this.writer = track.writable.getWriter()
    this.timer = setInterval(() => { if (performance.now() - this.writtenAt >= REPEAT_MS) this.write() }, REPEAT_MS / 2)
  }

  /**
   * Show a picture.
   * @param jpeg - the picture in Base64.
   */
  async show(jpeg: string): Promise<void> {
    const order = ++this.taken
    const picture = await createImageBitmap(new Blob([base64ToBytes(jpeg)], { type: 'image/jpeg' }))
    if (this.stopped || order < this.shown) { picture.close(); return }
    this.shown = order
    this.picture?.close()
    this.picture = picture
    this.write()
  }

  stop(): void {
    this.stopped = true
    clearInterval(this.timer)
    this.track.stop()
    this.picture?.close()
    this.picture = undefined
  }

  private write(): void {
    if (this.picture === undefined || (this.writer.desiredSize ?? 0) <= 0) return
    this.writtenAt = performance.now()
    const frame = new VideoFrame(this.picture, { timestamp: Math.round(this.writtenAt * 1000) })
    void this.writer.write(frame).catch(() => { frame.close() })
  }
}
