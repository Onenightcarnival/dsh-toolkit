/** Stand-ins for the browser side of a WebRTC call. */
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { SessionEvents, SessionLike } from '../src/client/controller.ts'
import type { WebRtcDeps } from '../src/client/webrtc-call.ts'
import type { MemoryTurn } from '../src/protocol.ts'

export const UDP = 'a=candidate:1 1 udp 2130706431 20.0.0.1 3478 typ host'
export const TCP = 'a=candidate:2 1 tcp 1671430143 20.0.0.2 443 typ host tcptype passive'
export const ANSWER = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', UDP, TCP, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', ''].join('\r\n')

/** An event the call sent. */
export interface Sent {
  type: string
  content?: string
  item?: { type: string; role?: string; call_id?: string; output?: string; content?: Array<{ type: string; text: string }> }
}

export class Peer {
  connectionState = 'new'
  localDescription = { sdp: 'v=0 offer' }
  remote?: string
  closed = false
  attached?: unknown
  /** Tracks the video sender was given, in order. */
  video: unknown[] = []
  /** Frame rate limit of the offered video. */
  frameRate?: number
  /** What the answer made of the offered video. */
  videoDirection = 'sendonly'
  sent: Sent[] = []
  onconnectionstatechange?: () => void
  channel = this.eventChannel()
  ondatachannel?: (event: { channel: Peer['channel'] }) => void

  /** An event channel that is not open yet; it notes what the call sends. */
  eventChannel(label = '') {
    return {
      label,
      binaryType: '',
      readyState: 'connecting',
      onopen: undefined as (() => void) | undefined,
      onmessage: undefined as ((event: { data: string | ArrayBuffer }) => void) | undefined,
      onclose: undefined as (() => void) | undefined,
      send: (data: string) => { this.sent.push(JSON.parse(data) as Sent) },
    }
  }

  open(): void {
    if (this.channel.readyState === 'open') return
    this.channel.readyState = 'open'
    this.channel.onopen?.()
  }

  createDataChannel(label: string) {
    this.channel.label = label
    return this.channel
  }

  addTransceiver(kind: string, options: { direction: string; sendEncodings?: RTCRtpEncodingParameters[] }) {
    if (kind === 'video') {
      assert.equal(options.direction, 'sendonly')
      this.frameRate = options.sendEncodings?.[0]?.maxFramerate
      const direction = (): string => this.videoDirection
      return { get currentDirection() { return direction() }, sender: { replaceTrack: async (value: unknown) => { this.video.push(value) } } }
    }
    assert.deepEqual([kind, options.direction], ['audio', 'sendrecv'])
    return { sender: { replaceTrack: async (value: unknown) => { this.attached = value } } }
  }

  createOffer() { return this.localDescription }
  setLocalDescription() {}
  setRemoteDescription(description: { sdp: string }) { this.remote = description.sdp }
  close() { this.closed = true }
  emit(type: string, fields: Record<string, unknown> = {}) {
    this.open()
    this.channel.onmessage?.({ data: JSON.stringify({ type, ...fields }) })
  }
}

export interface Harness<Session> {
  session: Session
  log: string[]
  peers: Peer[]
  track: { enabled: boolean; stopped: boolean }
  audio: { muted: boolean }
  tcp: { preferred: boolean; remembered: number }
  /** Memory each SDP exchange carried. */
  memory: Array<readonly MemoryTurn[]>
  /** Session name each SDP exchange carried. */
  calls: Array<string | undefined>
  /** Run the timers set for at most `ms`. */
  elapse(ms: number): Promise<void>
  /** Start the call and bring it live. */
  live(): Promise<Peer>
}

/**
 * A call on stand-ins for the browser's microphone, audio element and peer connection.
 * @param started - event that tells that the session exists; undefined when the open data channel does.
 * @param create - the session under test.
 */
export function harness<Session extends SessionLike>(t: TestContext, started: string | undefined, create: (events: SessionEvents, deps: WebRtcDeps) => Session): Harness<Session> {
  const track = { enabled: true, stopped: false, stop() { this.stopped = true } }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  const audio = { muted: false }
  const peers: Peer[] = []
  class Tracked extends Peer {
    constructor() {
      super()
      peers.push(this)
    }
  }
  for (const [key, value] of Object.entries({
    navigator: { mediaDevices: { getUserMedia: async () => stream } }, RTCPeerConnection: Tracked,
    Audio: function Audio() { return Object.assign(audio, { srcObject: undefined, pause() {}, async play() {} }) },
    MediaStream: function MediaStream() { /* A stand-in that holds nothing. */ },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const log: string[] = []
  const events: SessionEvents = {
    onState: (state, reason) => { log.push(reason ?? state) },
    onAudio: () => assert.fail('RTP audio uses a media track'),
    onMicrophoneError: reason => assert.fail(reason),
    onSpeaking: (speaking) => { log.push(speaking ? 'speaking' : 'quiet') },
    onTurnComplete: () => { log.push('turn') },
    onFunctionCall: (call) => { log.push(`call:${call.id}:${call.name}:${JSON.stringify(call.args)}`) },
    onInterrupted: () => { log.push('interrupt') },
    onUserUtterance: (text) => { log.push(`user:${text}`) },
    onUtteranceEnd: (role) => { log.push(`end:${role}`) },
    onTranscript: (role, text) => { log.push(`${role}:${text}`) },
  }
  const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
  const tcp = { preferred: false, remembered: 0 }
  const memory: Array<readonly MemoryTurn[]> = []
  const calls: Array<string | undefined> = []
  const session = create(events, {
    answer: async (sdp, _signal, turns, call) => {
      assert.equal(sdp, 'v=0 offer')
      memory.push(turns)
      calls.push(call)
      return { sdp: ANSWER, call: 'session-1' }
    },
    tcpOnly: () => tcp.preferred,
    rememberTcp: () => { tcp.remembered += 1 },
    later: (ms, run) => {
      const timer = { ms, run, cancelled: false }
      timers.push(timer)
      return () => { timer.cancelled = true }
    },
  })
  t.after(() => { session.stop() })
  const elapse = async (ms: number): Promise<void> => {
    for (const timer of timers.splice(0)) {
      if (timer.cancelled) continue
      if (timer.ms <= ms) timer.run()
      else timers.push(timer)
    }
    await setImmediate()
  }
  const live = async (): Promise<Peer> => {
    session.start()
    await setImmediate()
    const peer = peers.at(-1) as Peer
    peer.connectionState = 'connected'
    if (started === undefined) peer.open()
    else peer.emit(started)
    await setImmediate()
    return peer
  }
  return { session, log, peers, track, audio, tcp, memory, calls, elapse, live }
}

/** Stand-ins for the browser's video track from script; returns the pictures it was given. */
export function videoStandIns(t: TestContext): string[] {
  const pictures: string[] = []
  class Generator {
    contentHint = ''
    stopped = false
    writable = { getWriter: () => ({ desiredSize: 1, write: async (frame: { source: string }) => { pictures.push(frame.source) } }) }
    stop(): void { this.stopped = true }
  }
  for (const [key, value] of Object.entries({
    MediaStreamTrackGenerator: Generator,
    VideoFrame: class { source: string; constructor(picture: { source: string }) { this.source = picture.source } close(): void { /* Nothing held. */ } },
    createImageBitmap: async (blob: Blob) => ({ source: await blob.text(), close: () => undefined }),
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => { Reflect.deleteProperty(globalThis, key) })
  }
  return pictures
}
