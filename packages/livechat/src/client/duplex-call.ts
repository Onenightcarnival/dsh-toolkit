/** A full-duplex call: both sides are transcribed side by side, and a shared screen is a video track. */
import type { SessionEvents } from './controller.ts'
import type { MemoryTurn } from './notes.ts'
import { PictureTrack } from './picture-track.ts'
import { Utterances } from './utterances.ts'
import { WebRtcCall, type ServiceEvent, type WebRtcDeps } from './webrtc-call.ts'

/** Limits of the shared screen's video: a still page of text needs little, and speech shares the connection. */
const VIDEO_LIMITS: RTCRtpEncodingParameters = { maxBitrate: 600_000, maxFramerate: 2 }
/** Time an ended call keeps its connection for the service to finish the session. */
export const DRAIN_MS = 2000

/** The memory opens the session. The video track is negotiated with every connection and carries pictures only while the user shares. */
export abstract class DuplexCall<Event extends ServiceEvent> extends WebRtcCall<Event> {
  readonly seedsAtStart = true
  protected readonly utterances: Utterances
  private video?: RTCRtpTransceiver
  private pictures?: PictureTrack

  constructor(events: SessionEvents, deps: WebRtcDeps) {
    super(events, deps)
    this.utterances = new Utterances(events, (ms, run) => deps.later(ms, run))
  }

  /** Tell the service that the user hangs up. */
  protected abstract farewell(): void
  /** Tell the model that the user began or stopped sharing the screen. */
  protected abstract sharing(on: boolean): void

  /** Take the memory the session opens with; refused once the call has started. */
  seed(turns: readonly MemoryTurn[]): boolean {
    if (this.started) return false
    this.memory = turns
    return true
  }

  /** Takes a picture of the shared screen; absent when the call has no video. */
  get sendVideoFrame(): ((image: string) => void) | undefined {
    return PictureTrack.supported() && this.video?.currentDirection === 'sendonly' ? (image) => { this.show(image) } : undefined
  }

  endVideo(): void {
    if (this.pictures === undefined) return
    this.pictures.stop()
    this.pictures = undefined
    void this.video?.sender.replaceTrack(null).catch(() => undefined)
    this.sharing(false)
  }

  override stop(): void {
    this.farewell()
    super.stop()
  }

  protected override prepare(peer: RTCPeerConnection): void {
    this.video = peer.addTransceiver('video', { direction: 'sendonly', sendEncodings: [VIDEO_LIMITS] })
    // A new connection of a running call goes on with the shared screen.
    if (this.pictures !== undefined) void this.video.sender.replaceTrack(this.pictures.track).catch(() => undefined)
  }

  protected override release(peer: RTCPeerConnection): void {
    if (this.started) this.deps.later(DRAIN_MS, () => { peer.close() })
    else peer.close()
  }

  protected ended(): void {
    this.utterances.stop()
    this.pictures?.stop()
    this.pictures = undefined
  }

  private show(image: string): void {
    if (!this.started || this.abort.signal.aborted) return
    if (this.pictures === undefined) {
      const pictures = this.pictures = new PictureTrack()
      void this.video?.sender.replaceTrack(pictures.track).catch(() => undefined)
      this.sharing(true)
    }
    void this.pictures.show(image).catch(() => undefined)
  }
}
