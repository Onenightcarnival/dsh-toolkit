/**
 * Microphone capture as fixed-size mono frames at the detector's sample rate.
 * The browser's echo cancellation, noise suppression and gain control are on.
 */
import { Framer } from './vad.ts'

/** AudioWorklet processor that forwards each render quantum of its first input channel. */
const WORKLET_NAME = 'dsh-voice-capture'
const WORKLET_SOURCE = `
registerProcessor('${WORKLET_NAME}', class extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) this.port.postMessage(channel.slice(0))
    return true
  }
})
`

export interface CaptureOptions {
  readonly sampleRate: number
  readonly frameSize: number
  /** Receives every captured frame. */
  readonly onFrame: (frame: Float32Array) => void
}

export class MicCapture {
  private stream: MediaStream | undefined
  private context: AudioContext | undefined

  /**
   * Open the microphone and start delivering frames.
   * @param options - frame format and sink.
   * @throws the `getUserMedia` rejection when the microphone is denied or missing, or the worklet load failure.
   */
  async start(options: CaptureOptions): Promise<void> {
    if (this.stream !== undefined) return
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    const context = new AudioContext({ sampleRate: options.sampleRate })
    this.stream = stream
    this.context = context
    try {
      await this.connect(stream, context, options)
    } catch (error) {
      this.stop()
      throw error
    }
  }

  private async connect(stream: MediaStream, context: AudioContext, options: CaptureOptions): Promise<void> {
    const framer = new Framer(options.frameSize)
    const deliver = (samples: Float32Array): void => {
      for (const frame of framer.push(samples)) options.onFrame(frame)
    }
    const source = context.createMediaStreamSource(stream)
    const sink = context.createGain()
    sink.gain.value = 0
    sink.connect(context.destination)
    const node = await workletNode(context, deliver)
    source.connect(node)
    node.connect(sink)
    if (context.state === 'suspended') await context.resume()
  }

  /** Release the microphone. */
  stop(): void {
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    void this.context?.close()
    this.stream = undefined
    this.context = undefined
  }
}

async function workletNode(context: AudioContext, deliver: (samples: Float32Array) => void): Promise<AudioNode> {
  const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }))
  try {
    await context.audioWorklet.addModule(url)
  } finally {
    URL.revokeObjectURL(url)
  }
  const node = new AudioWorkletNode(context, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
  node.port.onmessage = (event: MessageEvent<Float32Array>) => { deliver(event.data) }
  return node
}
