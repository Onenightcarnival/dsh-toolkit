import { bytesToBase64 } from './base64.ts'

export type ScreenFailure = 'denied' | 'failed' | 'bridge' | 'unavailable'
export type ScreenEnd = (failure?: ScreenFailure) => void

export function captureFailure(error: unknown): ScreenFailure | undefined {
  if (!(error instanceof DOMException)) return 'failed'
  if (error.name === 'AbortError') return undefined
  if (error.name === 'NotAllowedError') return 'denied'
  if (error.name === 'NotSupportedError' || error.name === 'NotFoundError') return 'unavailable'
  return 'failed'
}

export interface ScreenCapture {
  start(frame: (jpeg: string) => void, ended: ScreenEnd): Promise<void>
  stop(): void
}

export function frameSize(width: number, height: number): [number, number] {
  const scale = Math.min(1, 1280 / Math.max(width, height), 720 / Math.min(width, height))
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))]
}

function jpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob?.type === 'image/jpeg' ? resolve(blob) : reject(new Error('JPEG unavailable')), 'image/jpeg', 0.75)
  })
}

/** One user-selected display stream. At most one frame is being encoded. */
export class DisplayCapture implements ScreenCapture {
  private stream?: MediaStream
  private video?: HTMLVideoElement
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false

  /** @param frameRate - most pictures a second. */
  constructor(private readonly frameRate: number) {}

  async start(frame: (jpeg: string) => void, ended: ScreenEnd): Promise<void> {
    const stream = await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { frameRate: { ideal: this.frameRate } } })
    this.stream = stream
    if (this.stopped) { this.stop(); return }
    const track = stream.getVideoTracks()[0]
    if (!track || track.readyState === 'ended') { this.stop(); ended(); return }
    track.onended = () => { this.stop(); ended() }
    const video = this.video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await video.play()
    if (this.stopped) return
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('Canvas unavailable')
    let last = ''
    let sentAt = -Infinity
    const capture = async (): Promise<void> => {
      if (this.stopped) return
      const begun = performance.now()
      try {
        if (!track.muted && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
          const [width, height] = frameSize(video.videoWidth, video.videoHeight)
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width
            canvas.height = height
          }
          ctx.drawImage(video, 0, 0, width, height)
          const blob = await jpeg(canvas)
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (this.stopped) return
          const image = bytesToBase64(bytes)
          if (!track.muted && (image !== last || performance.now() - sentAt >= 5000)) {
            frame(image)
            last = image
            sentAt = performance.now()
          }
        }
        if (!this.stopped) this.timer = setTimeout(() => { void capture() }, Math.max(0, 1000 / this.frameRate - (performance.now() - begun)))
      } catch {
        if (!this.stopped) { this.stop(); ended('failed') }
      }
    }
    void capture()
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    for (const track of this.stream?.getTracks() ?? []) {
      track.onended = null
      track.stop()
    }
    if (this.video) this.video.srcObject = null
    this.video = undefined
    this.stream = undefined
  }
}
