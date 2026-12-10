import { VOICE_INPUT_RATE, VOICE_OUTPUT_RATE } from '#shared/protocol/voice.ts'

export interface AudioLevels {
  inputEnergy: number
  inputBass: number
  inputMid: number
  inputTreble: number
  outputEnergy: number
  outputBass: number
  outputMid: number
  outputTreble: number
}

export const QUIET_AUDIO_LEVELS: AudioLevels = Object.freeze({
  inputEnergy: 0,
  inputBass: 0,
  inputMid: 0,
  inputTreble: 0,
  outputEnergy: 0,
  outputBass: 0,
  outputMid: 0,
  outputTreble: 0,
})

const globalAudio = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }

/** Downsamples a mono Float32 buffer to 16 kHz signed PCM16 (used when AudioWorklet falls back). */
export function downsampleToPcm16(input: Float32Array, sourceRate: number, targetRate = VOICE_INPUT_RATE): ArrayBuffer {
  const ratio = sourceRate / targetRate
  const length = Math.max(1, Math.floor(input.length / ratio))
  const out = new Int16Array(length)
  for (let i = 0; i < length; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const a = input[idx] ?? 0
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a
    const sample = a + (b - a) * frac
    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
  }
  return out.buffer
}

/** Decodes signed 16-bit little-endian PCM bytes into normalized [-1, 1] Float32 samples. */
export function pcm16BytesToFloat32(bytes: ArrayBuffer): Float32Array {
  const count = Math.floor(bytes.byteLength / 2)
  const view = new DataView(bytes)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    samples[i] = view.getInt16(i * 2, true) / 32768
  }
  return samples
}

/** Root-mean-square amplitude (0..1) of a signed PCM16 mono capture frame, used for instant local barge-in. */
export function pcm16Rms(bytes: ArrayBuffer): number {
  const count = Math.floor(bytes.byteLength / 2)
  if (count === 0) return 0
  const view = new DataView(bytes)
  let sumSq = 0
  for (let i = 0; i < count; i++) {
    const sample = view.getInt16(i * 2, true) / 32768
    sumSq += sample * sample
  }
  return Math.sqrt(sumSq / count)
}

/**
 * Sustained echo-cancelled speech threshold (~160 ms of 40 ms PCM frames) to cut assistant audio
 * immediately on the client without waiting for a server round-trip.
 */
const BARGE_IN_RMS_THRESHOLD = 0.065
const BARGE_IN_SAMPLES = VOICE_INPUT_RATE * 0.16
const BARGE_IN_COOLDOWN_MS = 350
/** Acoustic reverb tail after playback stops where low-level speaker echo is still gated. */
const ECHO_TAIL_SEC = 0.18
const MAX_BARGE_IN_PREROLL_CHUNKS = 6

function readAnalyserBands(analyser: AnalyserNode | null, scratch: Uint8Array<ArrayBuffer>): { energy: number; bass: number; mid: number; treble: number } {
  if (!analyser) return { energy: 0, bass: 0, mid: 0, treble: 0 }
  analyser.getByteFrequencyData(scratch)
  const n = scratch.length
  if (n === 0) return { energy: 0, bass: 0, mid: 0, treble: 0 }
  const bassEnd = Math.max(1, Math.floor(n * 0.16))
  const midEnd = Math.max(bassEnd + 1, Math.floor(n * 0.52))
  let bass = 0
  let mid = 0
  let treble = 0
  for (let i = 0; i < n; i++) {
    const v = scratch[i]! / 255
    if (i < bassEnd) bass += v
    else if (i < midEnd) mid += v
    else treble += v
  }
  bass /= bassEnd
  mid /= midEnd - bassEnd
  treble /= Math.max(1, n - midEnd)
  const energy = Math.min(1, bass * 0.42 + mid * 0.42 + treble * 0.16)
  return { energy, bass, mid, treble }
}

/**
 * Full-duplex Web Audio engine for Hobkin Voice Mode.
 * Captures echo-cancelled microphone audio as 16 kHz PCM16, plays streaming 24 kHz PCM16 responses
 * gaplessly with instant barge-in flushing, and exposes real-time 3-band FFT telemetry for the orb.
 */
export class VoiceAudioEngine {
  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private micSource: MediaStreamAudioSourceNode | null = null
  private inputAnalyser: AnalyserNode | null = null
  private outputAnalyser: AnalyserNode | null = null
  private outputGain: GainNode | null = null
  private workletNode: AudioWorkletNode | null = null
  private fallbackNode: ScriptProcessorNode | null = null
  private silentSink: GainNode | null = null
  private readonly activeSources = new Set<AudioBufferSourceNode>()
  private playbackStartedAt = 0
  private nextPlayTime = 0
  private echoGateUntil = 0
  private paused = false
  private closed = false
  private speechSamples = 0
  private lastBargeInAt = 0
  private bargeInPreroll: ArrayBuffer[] = []
  private readonly inputScratch = new Uint8Array(new ArrayBuffer(128))
  private readonly outputScratch = new Uint8Array(new ArrayBuffer(128))
  private readonly onPcmChunk: (chunk: ArrayBuffer) => void
  private readonly onPlaybackIdle?: () => void
  private readonly onBargeIn?: () => void
  private readonly onMicEnded?: (reason: string) => void

  private resumeIfSuspended = () => {
    if (!this.closed && !this.paused && this.context?.state === 'suspended') void this.context.resume().catch(() => {})
  }

  private micEnded = () => {
    if (this.closed) return
    this.stop()
    this.onMicEnded?.('Microphone disconnected. Reconnect your microphone and try again.')
  }

  constructor(options: {
    onPcmChunk: (chunk: ArrayBuffer) => void
    onPlaybackIdle?: () => void
    onBargeIn?: () => void
    onMicEnded?: (reason: string) => void
  }) {
    this.onPcmChunk = options.onPcmChunk
    this.onPlaybackIdle = options.onPlaybackIdle
    this.onBargeIn = options.onBargeIn
    this.onMicEnded = options.onMicEnded
  }

  private handleCapturedPcm(chunk: ArrayBuffer): void {
    if (this.closed || this.paused) return
    const context = this.context
    const running = context?.state === 'running'
    const nowTime = context?.currentTime ?? 0
    const playingAudio = this.activeSources.size > 0 && running && nowTime >= this.playbackStartedAt && nowTime < this.nextPlayTime
    const inEchoTail = !playingAudio && running && this.echoGateUntil > 0 && nowTime >= this.playbackStartedAt && nowTime < this.echoGateUntil

    if (playingAudio) {
      if (pcm16Rms(chunk) >= BARGE_IN_RMS_THRESHOLD) {
        this.speechSamples += chunk.byteLength / 2
        this.bargeInPreroll.push(chunk)
        if (this.bargeInPreroll.length > MAX_BARGE_IN_PREROLL_CHUNKS) this.bargeInPreroll.shift()
        const now = Date.now()
        if (this.speechSamples >= BARGE_IN_SAMPLES && now - this.lastBargeInAt >= BARGE_IN_COOLDOWN_MS) {
          const preroll = this.bargeInPreroll.splice(0)
          this.speechSamples = 0
          this.lastBargeInAt = now
          this.flushOutput()
          this.onBargeIn?.()
          for (const frame of preroll) this.onPcmChunk(frame)
        }
      } else {
        this.speechSamples = 0
        this.bargeInPreroll.length = 0
      }
      // Suppress residual speaker echo while WebAudio plays out of the speakers so server-side VAD
      // never hears the assistant's own voice and self-interrupts mid-sentence.
      return
    }

    if (inEchoTail) {
      if (pcm16Rms(chunk) < BARGE_IN_RMS_THRESHOLD) {
        this.speechSamples = 0
        this.bargeInPreroll.length = 0
        return
      }
      this.echoGateUntil = 0
    } else if (this.echoGateUntil > 0 && running && nowTime >= this.echoGateUntil) {
      this.echoGateUntil = 0
    }

    this.speechSamples = 0
    this.bargeInPreroll.length = 0
    this.onPcmChunk(chunk)
  }

  async start(): Promise<void> {
    if (this.closed) return
    const Ctor = globalAudio.AudioContext ?? globalAudio.webkitAudioContext
    if (typeof Ctor !== 'function') throw new Error('Audio playback is unavailable in this window.')
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is unavailable in this window. Rebuild the Mac app to include microphone permission.')
    }

    const context = new Ctor()
    this.context = context
    context.addEventListener('statechange', this.resumeIfSuspended)
    if (context.state === 'suspended') {
      await context.resume().catch(() => {})
      if (this.closed) return
    }

    // Set up output playback chain first so responses can play even while mic initializes.
    const outputGain = context.createGain()
    outputGain.gain.value = 1
    const outputAnalyser = context.createAnalyser()
    outputAnalyser.fftSize = 256
    outputAnalyser.smoothingTimeConstant = 0.72
    outputGain.connect(outputAnalyser)
    outputAnalyser.connect(context.destination)
    this.outputGain = outputGain
    this.outputAnalyser = outputAnalyser

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      })
    } catch (error) {
      this.stop()
      const name = error instanceof Error ? error.name : ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw new Error('Microphone permission was denied. Enable Microphone access for hobkin in macOS System Settings → Privacy & Security.')
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        throw new Error('No microphone input device was found.')
      }
      throw new Error(error instanceof Error ? error.message : 'Could not open microphone.')
    }

    if (this.closed) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    this.stream = stream
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', this.micEnded)
    if (stream.getAudioTracks().some((track) => track.readyState === 'ended')) return this.micEnded()
    const micSource = context.createMediaStreamSource(stream)
    const inputAnalyser = context.createAnalyser()
    inputAnalyser.fftSize = 256
    inputAnalyser.smoothingTimeConstant = 0.7
    micSource.connect(inputAnalyser)
    this.micSource = micSource
    this.inputAnalyser = inputAnalyser

    // Zero-gain sink keeps WebKit processing nodes running without feeding mic back to speakers.
    const silentSink = context.createGain()
    silentSink.gain.value = 0
    silentSink.connect(context.destination)
    this.silentSink = silentSink

    if (typeof context.audioWorklet?.addModule === 'function') {
      try {
        await context.audioWorklet.addModule('/voice-worklet.js')
        if (this.closed) return
        const worklet = new AudioWorkletNode(context, 'hobkin-voice-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          processorOptions: { targetRate: VOICE_INPUT_RATE },
        })
        worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
          if (event.data instanceof ArrayBuffer) {
            this.handleCapturedPcm(event.data)
          }
        }
        micSource.connect(worklet)
        worklet.connect(silentSink)
        this.workletNode = worklet
        return
      } catch {
        if (this.closed) return
        // Fall through to ScriptProcessorNode fallback when AudioWorklet cannot load.
      }
    }

    const processor = context.createScriptProcessor(2048, 1, 1)
    processor.onaudioprocess = (event) => {
      if (this.closed || this.paused) return
      const mono = event.inputBuffer.getChannelData(0)
      this.handleCapturedPcm(downsampleToPcm16(mono, context.sampleRate, VOICE_INPUT_RATE))
    }
    micSource.connect(processor)
    processor.connect(silentSink)
    this.fallbackNode = processor
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = !paused
      }
    }
    this.workletNode?.port.postMessage({ paused })
    if (paused) this.flushOutput()
    else this.resumeIfSuspended()
  }

  enqueuePcm24k(bytes: ArrayBuffer): void {
    const context = this.context
    const outputGain = this.outputGain
    if (!context || !outputGain || this.closed || this.paused || bytes.byteLength < 2) return
    if (context.state === 'suspended') void context.resume().catch(() => {})

    const samples = pcm16BytesToFloat32(bytes)
    if (samples.length === 0) return

    const buffer = context.createBuffer(1, samples.length, VOICE_OUTPUT_RATE)
    buffer.getChannelData(0).set(samples)

    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(outputGain)

    const now = context.currentTime
    // Keep a smooth 60ms cushion when starting a fresh spoken burst so Wi-Fi jitter never causes clicks;
    // contiguous chunks schedule back-to-back sample-accurately on nextPlayTime.
    const startAt = this.nextPlayTime > now ? this.nextPlayTime : now + 0.06
    if (this.nextPlayTime <= now) {
      this.playbackStartedAt = startAt
      this.speechSamples = 0
    }
    this.nextPlayTime = startAt + buffer.duration
    this.echoGateUntil = this.nextPlayTime + ECHO_TAIL_SEC
    this.activeSources.add(source)
    source.onended = () => {
      this.activeSources.delete(source)
      if (this.activeSources.size === 0 && !this.closed) {
        this.speechSamples = 0
        this.onPlaybackIdle?.()
      }
    }
    // Ensure output gain is back at unity if a previous flush ramped it down.
    outputGain.gain.cancelScheduledValues(now)
    outputGain.gain.setValueAtTime(1, now)
    source.start(startAt)
  }

  flushOutput(): void {
    this.speechSamples = 0
    this.bargeInPreroll.length = 0
    this.echoGateUntil = 0
    const context = this.context
    const outputGain = this.outputGain
    if (context && outputGain) {
      const now = context.currentTime
      outputGain.gain.cancelScheduledValues(now)
      outputGain.gain.setValueAtTime(outputGain.gain.value, now)
      outputGain.gain.linearRampToValueAtTime(0, now + 0.015)
    }
    const sources = [...this.activeSources]
    this.activeSources.clear()
    for (const source of sources) {
      try {
        source.onended = null
        source.stop(context ? context.currentTime + 0.018 : 0)
      } catch {
        // Already stopped.
      }
    }
    this.nextPlayTime = 0
  }

  sampleLevels(): AudioLevels {
    if (this.closed) return QUIET_AUDIO_LEVELS
    const input = this.paused
      ? { energy: 0, bass: 0, mid: 0, treble: 0 }
      : readAnalyserBands(this.inputAnalyser, this.inputScratch)
    const output = this.activeSources.size > 0
      ? readAnalyserBands(this.outputAnalyser, this.outputScratch)
      : { energy: 0, bass: 0, mid: 0, treble: 0 }
    return {
      inputEnergy: input.energy,
      inputBass: input.bass,
      inputMid: input.mid,
      inputTreble: input.treble,
      outputEnergy: output.energy,
      outputBass: output.bass,
      outputMid: output.mid,
      outputTreble: output.treble,
    }
  }

  stop(): void {
    if (this.closed) return
    this.closed = true
    this.context?.removeEventListener('statechange', this.resumeIfSuspended)
    this.flushOutput()
    try {
      this.workletNode?.disconnect()
      this.fallbackNode?.disconnect()
      this.micSource?.disconnect()
      this.inputAnalyser?.disconnect()
      this.outputGain?.disconnect()
      this.outputAnalyser?.disconnect()
      this.silentSink?.disconnect()
    } catch {
      // Nodes already disconnected.
    }
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) track.removeEventListener('ended', this.micEnded)
      for (const track of this.stream.getTracks()) track.stop()
      this.stream = null
    }
    if (this.context && this.context.state !== 'closed') {
      void this.context.close().catch(() => {})
    }
    this.context = null
    this.workletNode = null
    this.fallbackNode = null
    this.micSource = null
    this.inputAnalyser = null
    this.outputAnalyser = null
    this.outputGain = null
    this.silentSink = null
  }
}
