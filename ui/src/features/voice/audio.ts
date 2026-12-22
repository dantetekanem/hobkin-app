import { VOICE_INPUT_RATE, VOICE_OUTPUT_RATE } from '#shared/protocol/voice.ts'
import { connectVoiceSpeaker, type VoiceSpeaker } from './speaker.ts'
import { DUCKED_VOLUME, TalkOver } from './talk-over.ts'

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

/** Root-mean-square amplitude (0..1) of a signed PCM16 mono capture frame, used to hear the user over hobkin. */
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

/** Acoustic reverb + OS output buffer tail after playback stops, where hobkin's last words can still be heard. */
const ECHO_TAIL_SEC = 0.26
/** How long an echo can take to come back through the microphone. */
const ECHO_DELAY_SEC = 0.2
/** hobkin's loudness is kept for each stretch this long, so the echo is compared with what played at that moment. */
const LOUDNESS_STEP_SEC = 0.04
const DUCK_SEC = 0.02
const UNDUCK_SEC = 0.15
const DEFAULT_CAPTURE_WATCHDOG_MS = 1_500
const DEFAULT_STALL_WATCHDOG_MS = 5_000
const DEFAULT_MIC_RECOVERY_RETRY_MS = 350
const WATCHDOG_WINDOW_MS = 60_000
const MAX_WATCHDOG_RECOVERIES = 4
const CONTEXT_RESUME_TIMEOUT_MS = 350
const MAX_FROZEN_QUEUE_AHEAD_SEC = 15
const PLAYBACK_EDGE_SEC = 0.004

function isContextInactive(context: AudioContext | null): boolean {
  const state = context?.state as string | undefined
  return state === 'suspended' || state === 'interrupted'
}

function readAnalyserBands(analyser: AnalyserNode | null, scratch: Uint8Array<ArrayBuffer>): { energy: number; bass: number; mid: number; treble: number } {
  if (!analyser || typeof analyser.getByteFrequencyData !== 'function') return { energy: 0, bass: 0, mid: 0, treble: 0 }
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

function formatMicError(error: unknown, fallback: string): { message: string; retryable: boolean } {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      message: 'Microphone permission was denied. Enable Microphone access for hobkin in macOS System Settings → Privacy & Security.',
      retryable: false,
    }
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return { message: 'No microphone input device was found.', retryable: true }
  }
  return { message: error instanceof Error && error.message ? error.message : fallback, retryable: true }
}

/**
 * Full-duplex Web Audio engine for Hobkin Voice Mode.
 * Captures echo-cancelled microphone audio as 16 kHz PCM16, plays streaming 24 kHz PCM16 responses
 * gaplessly with instant barge-in flushing, recovers across macOS/WKWebView mute, audio interruption,
 * device changes, and capture stalls, and exposes real-time 3-band FFT telemetry for the orb.
 */
export class VoiceAudioEngine {
  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private micSource: MediaStreamAudioSourceNode | null = null
  private inputAnalyser: AnalyserNode | null = null
  private outputAnalyser: AnalyserNode | null = null
  private speaker: VoiceSpeaker | null = null
  private outputGain: GainNode | null = null
  private burstGain: GainNode | null = null
  private workletNode: AudioWorkletNode | null = null
  private fallbackNode: ScriptProcessorNode | null = null
  private silentSink: GainNode | null = null
  private readonly activeSources = new Set<AudioBufferSourceNode>()
  private nextPlayTime = 0
  private echoGateUntil = 0
  private outputLoudness: Array<{ startAt: number; endAt: number; rms: number }> = []
  private paused = false
  private hardwareMuted = false
  private closed = false
  private readonly talkOver = new TalkOver<ArrayBuffer>()
  private ducked = false
  private captureSeq = 0
  private stallCheckedSeq = 0
  private captureWatchdogTimer: ReturnType<typeof setTimeout> | null = null
  private stallWatchdogTimer: ReturnType<typeof setInterval> | null = null
  private watchdogRecoveries: number[] = []
  private recoveryPromise: Promise<boolean> | null = null
  private unlockBound = false
  private deviceChangeBound = false
  private readonly rawRecording: boolean
  private readonly rawStandby: boolean
  private readonly onRawReady?: () => void
  private rawReady = false
  private rawGeneration = 0
  private fallbackStartFrame: number | null = null
  private readonly captureWatchdogMs: number
  private readonly stallWatchdogMs: number
  private readonly micRecoveryRetryMs: number
  private readonly inputScratch = new Uint8Array(new ArrayBuffer(128))
  private readonly outputScratch = new Uint8Array(new ArrayBuffer(128))
  private readonly onPcmChunk: (chunk: ArrayBuffer) => void
  private readonly onPlaybackIdle?: () => void
  private readonly onBargeIn?: () => void
  private readonly onMicEnded?: (reason: string) => void
  private readonly onMicMutedChange?: (muted: boolean) => void

  private onContextStateChange = () => {
    if (this.closed) return
    const state = this.context?.state as string | undefined
    if (this.inputParked) {
      if (this.rawRecording && state !== 'running') this.onMicEnded?.('Microphone interrupted. Turn Mic Ready on again.')
      return
    }
    if (state === 'running') {
      this.removeUnlockListeners()
      this.armCaptureWatchdog()
      return
    }
    if (state === 'suspended' || state === 'interrupted') {
      this.resumeIfSuspended()
    }
  }

  private onUnlockGesture = () => {
    if (this.closed || this.inputParked) {
      this.removeUnlockListeners()
      return
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    this.resumeIfSuspended()
  }

  private onDeviceChange = () => {
    if (this.closed || (this.paused && !this.rawRecording)) return
    if (!this.stream || this.hasEndedTracks() || !this.context || this.context.state === 'closed') {
      void this.recoverMic('Microphone disconnected. Reconnect your microphone and try again.')
      return
    }
    this.resumeIfSuspended()
    this.armCaptureWatchdog()
  }

  private micMuted = () => {
    if (this.closed) return
    const tracks = this.stream?.getAudioTracks() ?? []
    const muted = tracks.length > 0 && tracks.every((track) => (track as MediaStreamTrack & { muted?: boolean }).muted === true)
    if (!muted) return
    this.hardwareMuted = true
    this.talkOver.reset()
    this.setDucked(false)
    this.clearCaptureWatchdog()
    this.clearStallWatchdog()
    this.onMicMutedChange?.(true)
  }

  private micUnmuted = () => {
    if (this.closed) return
    this.hardwareMuted = false
    this.onMicMutedChange?.(false)
    if (this.paused) return
    if (!this.stream || this.hasEndedTracks() || !this.context || this.context.state === 'closed') {
      void this.recoverMic('Microphone disconnected. Reconnect your microphone and try again.')
      return
    }
    this.resumeIfSuspended()
    this.armCaptureWatchdog()
  }

  private micEnded = () => {
    if (this.closed) return
    void this.recoverMic('Microphone disconnected. Reconnect your microphone and try again.')
  }

  constructor(options: {
    onPcmChunk: (chunk: ArrayBuffer) => void
    onPlaybackIdle?: () => void
    onBargeIn?: () => void
    onMicEnded?: (reason: string) => void
    onMicMutedChange?: (muted: boolean) => void
    /** A standalone recording should retain quiet onsets and silence, unlike a duplex voice call. */
    rawRecording?: boolean
    /** Start the raw graph parked; report live input without retaining it. */
    rawStandby?: boolean
    onRawReady?: () => void
    captureWatchdogMs?: number
    stallWatchdogMs?: number
    micRecoveryRetryMs?: number
  }) {
    this.rawStandby = options.rawStandby ?? false
    this.rawRecording = this.rawStandby || options.rawRecording === true
    this.paused = this.rawStandby
    this.onRawReady = options.onRawReady
    this.onPcmChunk = options.onPcmChunk
    this.onPlaybackIdle = options.onPlaybackIdle
    this.onBargeIn = options.onBargeIn
    this.onMicEnded = options.onMicEnded
    this.onMicMutedChange = options.onMicMutedChange
    this.captureWatchdogMs = options.captureWatchdogMs ?? DEFAULT_CAPTURE_WATCHDOG_MS
    this.stallWatchdogMs =
      options.stallWatchdogMs ?? (this.captureWatchdogMs >= 500 ? DEFAULT_STALL_WATCHDOG_MS : 0)
    this.micRecoveryRetryMs = options.micRecoveryRetryMs ?? DEFAULT_MIC_RECOVERY_RETRY_MS
  }

  private get warmingRawInput(): boolean {
    return this.rawStandby && !this.rawReady
  }

  /** A paused standby still needs the clock and input callbacks until real samples arrive. */
  private get inputParked(): boolean {
    return this.paused && !this.warmingRawInput
  }

  private markRawReady(): void {
    if (!this.warmingRawInput || this.closed) return
    this.rawReady = true
    this.onRawReady?.()
  }

  private hasEndedTracks(stream: MediaStream | null = this.stream): boolean {
    if (!stream) return true
    const tracks = stream.getAudioTracks()
    return tracks.length === 0 || tracks.some((track) => track.readyState === 'ended')
  }

  private resumeIfSuspended(): void {
    if (this.closed || this.inputParked) return
    const context = this.context
    if (!context || !isContextInactive(context)) return
    this.ensureUnlockListeners()
    void context.resume().then(() => {
      if (!this.closed && this.context === context && context.state === 'running') {
        this.removeUnlockListeners()
      }
    }).catch(() => {})
  }

  private async resumeContext(timeoutMs = CONTEXT_RESUME_TIMEOUT_MS): Promise<void> {
    const context = this.context
    if (this.closed || this.inputParked || !context || !isContextInactive(context)) return
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const attempt = Promise.resolve(context.resume()).catch(() => {})
      if (timeoutMs > 0) {
        await Promise.race([
          attempt,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs)
            timer.unref?.()
          }),
        ])
      } else {
        await attempt
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
    if (!this.closed && !this.inputParked && this.context === context) {
      if (isContextInactive(context)) this.ensureUnlockListeners()
      else this.removeUnlockListeners()
    }
  }

  private ensureUnlockListeners(): void {
    if (this.unlockBound || this.closed) return
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    this.unlockBound = true
    window.addEventListener('pointerdown', this.onUnlockGesture, { capture: true, passive: true })
    window.addEventListener('keydown', this.onUnlockGesture, { capture: true, passive: true })
    window.addEventListener('focus', this.onUnlockGesture, { passive: true })
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.onUnlockGesture)
    }
  }

  private removeUnlockListeners(): void {
    if (!this.unlockBound) return
    this.unlockBound = false
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pointerdown', this.onUnlockGesture, true)
      window.removeEventListener('keydown', this.onUnlockGesture, true)
      window.removeEventListener('focus', this.onUnlockGesture)
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.onUnlockGesture)
    }
  }

  private bindDeviceChange(): void {
    if (this.deviceChangeBound || this.closed) return
    if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.addEventListener !== 'function') return
    this.deviceChangeBound = true
    navigator.mediaDevices.addEventListener('devicechange', this.onDeviceChange)
  }

  private unbindDeviceChange(): void {
    if (!this.deviceChangeBound) return
    this.deviceChangeBound = false
    if (typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.removeEventListener === 'function') {
      navigator.mediaDevices.removeEventListener('devicechange', this.onDeviceChange)
    }
  }

  private clearCaptureWatchdog(): void {
    if (this.captureWatchdogTimer) {
      clearTimeout(this.captureWatchdogTimer)
      this.captureWatchdogTimer = null
    }
  }

  private clearStallWatchdog(): void {
    if (this.stallWatchdogTimer) {
      clearInterval(this.stallWatchdogTimer)
      this.stallWatchdogTimer = null
    }
  }

  private triggerWatchdogRecovery(): void {
    const now = Date.now()
    this.watchdogRecoveries = this.watchdogRecoveries.filter((at) => now - at < WATCHDOG_WINDOW_MS)
    if (this.watchdogRecoveries.length >= MAX_WATCHDOG_RECOVERIES) return
    this.watchdogRecoveries.push(now)
    void this.recoverMic('Microphone stopped delivering audio. Reconnect your microphone and try again.', { rebuildContext: true })
  }

  private ensureStallWatchdog(): void {
    if (this.stallWatchdogTimer || this.closed || this.paused || this.hardwareMuted || this.stallWatchdogMs <= 0) return
    this.stallCheckedSeq = this.captureSeq
    this.stallWatchdogTimer = setInterval(() => {
      if (this.closed || this.paused || this.hardwareMuted) {
        this.clearStallWatchdog()
        return
      }
      if (this.captureSeq === this.stallCheckedSeq) {
        this.clearStallWatchdog()
        this.triggerWatchdogRecovery()
        return
      }
      this.stallCheckedSeq = this.captureSeq
    }, this.stallWatchdogMs)
    this.stallWatchdogTimer.unref?.()
  }

  private armCaptureWatchdog(): void {
    this.clearCaptureWatchdog()
    if (this.closed || this.paused || this.hardwareMuted || this.captureWatchdogMs <= 0) return
    const armedSeq = this.captureSeq
    this.captureWatchdogTimer = setTimeout(() => {
      this.captureWatchdogTimer = null
      if (this.closed || this.paused || this.hardwareMuted) return
      if (this.captureSeq !== armedSeq) return
      this.triggerWatchdogRecovery()
    }, this.captureWatchdogMs)
    this.captureWatchdogTimer.unref?.()
  }

  private bindStreamTracks(stream: MediaStream): void {
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', this.micEnded)
      track.addEventListener('mute', this.micMuted)
      track.addEventListener('unmute', this.micUnmuted)
    }
    const tracks = stream.getAudioTracks()
    this.hardwareMuted = tracks.length > 0 && tracks.every((track) => (track as MediaStreamTrack & { muted?: boolean }).muted === true)
  }

  private detachAndStopStream(stream: MediaStream | null): void {
    if (!stream) return
    for (const track of stream.getAudioTracks()) {
      track.removeEventListener('ended', this.micEnded)
      track.removeEventListener('mute', this.micMuted)
      track.removeEventListener('unmute', this.micUnmuted)
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        // Track already stopped.
      }
    }
  }

  private async requestMicStream(): Promise<MediaStream> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is unavailable in this window. Rebuild the Mac app to include microphone permission.')
    }
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: !this.rawRecording,
        noiseSuppression: !this.rawRecording,
        autoGainControl: !this.rawRecording,
        channelCount: 1,
      },
      video: false,
    })
  }

  private async loadCaptureWorklet(context: AudioContext): Promise<boolean> {
    try {
      if (!context.audioWorklet?.addModule) return false
      await context.audioWorklet.addModule('/voice-worklet.js?protocol=raw-take-1')
      return true
    } catch { return false }
  }

  private async attachCaptureGraph(context: AudioContext, stream: MediaStream, prepared?: boolean): Promise<void> {
    const micSource = context.createMediaStreamSource(stream)
    const inputAnalyser = context.createAnalyser()
    inputAnalyser.fftSize = 256
    inputAnalyser.smoothingTimeConstant = 0.7
    micSource.connect(inputAnalyser)
    this.micSource = micSource
    this.inputAnalyser = inputAnalyser

    const silentSink = this.silentSink ?? (() => {
      const sink = context.createGain()
      sink.gain.value = 0
      sink.connect(context.destination)
      this.silentSink = sink
      return sink
    })()

    // For a raw note, start the fallback immediately if the worklet is still loading. Never
    // switch processors mid-recording: that can duplicate or drop the beginning of a word.
    const loaded = prepared ?? await this.loadCaptureWorklet(context)
    if (this.closed || this.context !== context) return
    if (loaded) {
      try {
        const worklet = new AudioWorkletNode(context, 'hobkin-voice-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          processorOptions: {
            targetRate: VOICE_INPUT_RATE,
            rawStandby: this.rawStandby,
            recording: !this.paused,
            generation: this.rawGeneration,
          },
        })
        worklet.port.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (this.workletNode !== worklet) return
          if (data instanceof ArrayBuffer) {
            if (!this.rawStandby && this.rawGeneration === 0) this.handleCapturedPcm(data)
          } else if (this.rawRecording && data && typeof data === 'object' && 'type' in data) {
            if (data.type === 'ready') this.markRawReady()
            if (data.type === 'pcm' && 'generation' in data && data.generation === this.rawGeneration &&
              'pcm' in data && data.pcm instanceof ArrayBuffer) this.handleCapturedPcm(data.pcm)
          }
        }
        micSource.connect(worklet)
        worklet.connect(silentSink)
        this.workletNode = worklet
        return
      } catch {
        if (this.closed || this.context !== context) return
        // Fall through to ScriptProcessorNode fallback when AudioWorklet cannot load.
      }
    }

    const processor = context.createScriptProcessor(this.rawRecording ? 512 : 2048, 1, 1)
    processor.onaudioprocess = (event) => {
      if (this.closed || this.fallbackNode !== processor || this.inputParked) return
      const generation = this.rawGeneration
      let mono = event.inputBuffer.getChannelData(0)
      if (this.warmingRawInput && mono.some(sample => sample !== 0)) this.markRawReady()
      if (this.paused || this.closed || generation !== this.rawGeneration) return
      if (this.fallbackStartFrame !== null) {
        // ScriptProcessor double-buffers: playbackTime is two blocks after the input start.
        // Even a delayed callback may straddle Record. Admit only its post-press suffix.
        const inputStart = Math.round(event.playbackTime * context.sampleRate) - 2 * mono.length
        const skip = this.fallbackStartFrame - inputStart
        if (!Number.isFinite(skip) || skip >= mono.length) return
        if (skip > 0) mono = mono.subarray(skip)
      }
      this.handleCapturedPcm(downsampleToPcm16(mono, context.sampleRate, VOICE_INPUT_RATE))
    }
    micSource.connect(processor)
    processor.connect(silentSink)
    this.fallbackNode = processor
  }

  private setupOutputChain(context: AudioContext): void {
    const outputGain = context.createGain()
    outputGain.gain.value = 1
    const burstGain = context.createGain()
    burstGain.gain.value = 1
    const outputAnalyser = context.createAnalyser()
    outputAnalyser.fftSize = 256
    outputAnalyser.smoothingTimeConstant = 0.72
    burstGain.connect(outputGain)
    outputGain.connect(outputAnalyser)
    this.speaker = connectVoiceSpeaker(context, outputAnalyser)
    this.burstGain = burstGain
    this.outputGain = outputGain
    this.outputAnalyser = outputAnalyser
  }

  private teardownAudioGraph(): void {
    this.flushOutput()
    this.speaker?.close()
    this.speaker = null
    try {
      this.workletNode?.disconnect()
      this.fallbackNode?.disconnect()
      this.micSource?.disconnect()
      this.inputAnalyser?.disconnect()
      this.burstGain?.disconnect()
      this.outputGain?.disconnect()
      this.outputAnalyser?.disconnect()
      this.silentSink?.disconnect()
    } catch {
      // Nodes already disconnected.
    }
    this.workletNode = null
    this.fallbackNode = null
    this.micSource = null
    this.inputAnalyser = null
    this.outputAnalyser = null
    this.outputGain = null
    this.burstGain = null
    this.silentSink = null
    if (this.context) {
      this.context.removeEventListener('statechange', this.onContextStateChange)
      if (this.context.state !== 'closed') {
        void this.context.close().catch(() => {})
      }
      this.context = null
    }
  }

  private async recoverMic(failReason: string, options?: { rebuildContext?: boolean }): Promise<boolean> {
    if (this.closed) return false
    // Only a voice call can switch devices automatically. A note must not silently
    // open a replacement microphone or keep showing Ready after losing input.
    if (this.rawRecording) {
      this.stop()
      this.onMicEnded?.(failReason)
      return false
    }
    if (this.recoveryPromise) return this.recoveryPromise
    const run = (async () => {
      this.clearCaptureWatchdog()
      let nextStream: MediaStream | null = null
      let lastError: unknown = null
      const attempts = this.micRecoveryRetryMs > 0 ? 2 : 1
      for (let i = 0; i < attempts; i++) {
        if (this.closed) return false
        try {
          const candidate = await this.requestMicStream()
          if (this.closed) {
            this.detachAndStopStream(candidate)
            return false
          }
          if (this.hasEndedTracks(candidate)) {
            this.detachAndStopStream(candidate)
            lastError = new Error(failReason)
          } else {
            nextStream = candidate
            break
          }
        } catch (error) {
          lastError = error
          const parsed = formatMicError(error, failReason)
          if (!parsed.retryable) break
        }
        if (i + 1 < attempts && this.micRecoveryRetryMs > 0) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, this.micRecoveryRetryMs)
            t.unref?.()
          })
        }
      }

      if (this.closed) {
        this.detachAndStopStream(nextStream)
        return false
      }

      if (!nextStream) {
        const reason = lastError instanceof Error && (lastError.name === 'NotAllowedError' || lastError.name === 'PermissionDeniedError')
          ? formatMicError(lastError, failReason).message
          : failReason
        this.stop()
        this.onMicEnded?.(reason)
        return false
      }

      const oldStream = this.stream
      this.stream = null
      this.detachAndStopStream(oldStream)

      const needsNewContext = Boolean(options?.rebuildContext) || !this.context || this.context.state === 'closed'
      if (needsNewContext) {
        this.teardownAudioGraph()
        const Ctor = globalAudio.AudioContext ?? globalAudio.webkitAudioContext
        if (typeof Ctor !== 'function') {
          this.detachAndStopStream(nextStream)
          this.stop()
          this.onMicEnded?.(failReason)
          return false
        }
        const context = new Ctor()
        this.context = context
        context.addEventListener('statechange', this.onContextStateChange)
        this.stream = nextStream
        this.bindStreamTracks(nextStream)
        try {
          this.setupOutputChain(context)
          await this.attachCaptureGraph(context, nextStream)
        } catch {
          if (!this.closed) {
            this.stop()
            this.onMicEnded?.('Could not restore voice audio. Try starting Voice Mode again.')
          }
          return false
        }
      } else {
        const context = this.context!
        try {
          this.micSource?.disconnect()
        } catch {
          // Already disconnected.
        }
        this.stream = nextStream
        this.bindStreamTracks(nextStream)
        const micSource = context.createMediaStreamSource(nextStream)
        this.micSource = micSource
        if (this.inputAnalyser) micSource.connect(this.inputAnalyser)
        if (this.workletNode) {
          micSource.connect(this.workletNode)
          this.workletNode.port.postMessage({ paused: this.paused })
        } else if (this.fallbackNode) {
          micSource.connect(this.fallbackNode)
        } else {
          await this.attachCaptureGraph(context, nextStream)
        }
      }

      if (this.closed) {
        this.detachAndStopStream(this.stream)
        this.stream = null
        return false
      }

      this.onMicMutedChange?.(this.hardwareMuted)
      if (!this.paused) {
        await this.resumeContext(CONTEXT_RESUME_TIMEOUT_MS)
        if (this.speaker) await this.speaker.ready
        if (this.closed) return false
        this.armCaptureWatchdog()
      }
      return true
    })()

    this.recoveryPromise = run
    try {
      return await run
    } finally {
      if (this.recoveryPromise === run) this.recoveryPromise = null
    }
  }

  /** The loudest hobkin was, at full volume, over the time its echo takes to come back. */
  private recentOutput(nowTime: number): number {
    const since = nowTime - ECHO_DELAY_SEC
    while (this.outputLoudness.length > 0 && this.outputLoudness[0]!.endAt < since) this.outputLoudness.shift()
    let peak = 0
    for (const step of this.outputLoudness) {
      if (step.startAt > nowTime) break
      if (step.rms > peak) peak = step.rms
    }
    return peak
  }

  /** Turns hobkin down while it listens for who is talking, and back up when it was only an echo. */
  private setDucked(ducked: boolean): void {
    if (this.ducked === ducked) return
    this.ducked = ducked
    const gain = this.outputGain?.gain
    if (!gain || !this.context) return
    const now = this.context.currentTime
    const level = gain.value
    gain.cancelScheduledValues(now)
    gain.setValueAtTime(level, now)
    gain.linearRampToValueAtTime(ducked ? DUCKED_VOLUME : 1, now + (ducked ? DUCK_SEC : UNDUCK_SEC))
  }

  private handleCapturedPcm(chunk: ArrayBuffer): void {
    if (this.closed || this.paused) return
    this.captureSeq += 1
    this.clearCaptureWatchdog()
    this.ensureStallWatchdog()
    if (this.rawRecording) return this.onPcmChunk(chunk)
    const context = this.context
    const running = context?.state === 'running'
    const nowTime = context?.currentTime ?? 0
    // The whole scheduled burst counts as playing, its 60ms start cushion included.
    const playing = this.activeSources.size > 0 && running && nowTime < this.nextPlayTime
    const inEchoTail = !playing && running && nowTime < this.echoGateUntil
    const mic = pcm16Rms(chunk)

    // The microphone hears the speakers. Sent on, hobkin's own voice would interrupt it, so these frames wait
    // until talk-over knows they are the user.
    if (playing || inEchoTail) {
      const step = this.talkOver.hear(chunk, mic, this.recentOutput(nowTime), playing)
      if (step.act === 'duck') this.setDucked(true)
      else if (step.act === 'restore') this.setDucked(false)
      else if (step.act === 'open') {
        this.flushOutput()
        if (playing) this.onBargeIn?.()
        for (const frame of step.send) this.onPcmChunk(frame)
      }
      return
    }

    if (this.echoGateUntil > 0) {
      this.echoGateUntil = 0
      this.setDucked(false)
      for (const frame of this.talkOver.end()) this.onPcmChunk(frame)
    }
    this.talkOver.listen(mic)
    this.onPcmChunk(chunk)
  }

  async start(): Promise<void> {
    if (this.closed) return
    const Ctor = globalAudio.AudioContext ?? globalAudio.webkitAudioContext
    if (typeof Ctor !== 'function') throw new Error('Audio playback is unavailable in this window.')
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is unavailable in this window. Rebuild the Mac app to include microphone permission.')
    }

    // Request the authorized raw input before building Web Audio nodes.
    const opening = this.rawRecording ? this.requestMicStream() : undefined
    let context: AudioContext
    let prepared: boolean | undefined
    try {
      context = new Ctor()
      this.context = context
      context.addEventListener('statechange', this.onContextStateChange)
      if (this.rawRecording) {
        this.resumeIfSuspended()
        prepared = false
        void this.loadCaptureWorklet(context).then(loaded => { prepared = loaded })
      }
    } catch (error) {
      void opening?.then(stream => this.detachAndStopStream(stream), () => {})
      this.stop()
      throw error
    }
    let stream: MediaStream
    try {
      stream = await (opening ?? this.requestMicStream())
    } catch (error) {
      this.stop()
      throw new Error(formatMicError(error, 'Could not open microphone.').message)
    }

    if (this.closed) {
      this.detachAndStopStream(stream)
      return
    }

    this.stream = stream
    this.bindStreamTracks(stream)
    // Start the Mac media player only after microphone access has been granted.
    try {
      if (!this.rawRecording) this.setupOutputChain(context)
    } catch (error) {
      this.stop()
      throw error
    }
    this.bindDeviceChange()
    if (this.hasEndedTracks(stream)) {
      const recovered = await this.recoverMic('Microphone disconnected. Reconnect your microphone and try again.')
      if (!recovered) return
      return
    }

    await this.attachCaptureGraph(context, stream, prepared)
    if (this.closed) return

    // Resume AFTER getUserMedia succeeds: in macOS WKWebView, active mic capture unlocks
    // AudioContext even when Voice Mode was opened via a native shortcut IPC channel or reload.
    await this.resumeContext(CONTEXT_RESUME_TIMEOUT_MS)
    if (this.speaker) await this.speaker.ready
    if (this.closed) return
    if (this.hardwareMuted) this.onMicMutedChange?.(true)
    if (!this.paused) this.armCaptureWatchdog()
  }

  /** Arm synchronously, even if the opening request still owns permission or graph setup. */
  async beginRawTake(): Promise<void> {
    if (!this.rawRecording || !this.paused || this.closed || this.context?.state === 'closed' ||
      (this.stream && this.hasEndedTracks()) || this.hardwareMuted) {
      throw Error('Microphone disconnected. Turn Mic Ready on again.')
    }
    this.setPaused(false)
  }

  /** Re-checks AudioContext and mic capture health when returning to the window or resuming. */
  ensureActive(): void {
    if (this.closed || this.paused) return
    if (!this.stream || this.hasEndedTracks() || !this.context || this.context.state === 'closed') {
      void this.recoverMic('Microphone disconnected. Reconnect your microphone and try again.')
      return
    }
    this.resumeIfSuspended()
    this.armCaptureWatchdog()
  }

  setPaused(paused: boolean): void {
    if (this.rawRecording && this.paused === paused) return
    this.paused = paused
    if (this.rawRecording) {
      if (!paused) {
        this.rawGeneration++
        this.fallbackStartFrame = this.fallbackNode && this.context
          ? Math.round(this.context.currentTime * this.context.sampleRate) : null
      }
      this.workletNode?.port.postMessage({ type: 'raw-take', recording: !paused, generation: this.rawGeneration })
    } else this.workletNode?.port.postMessage({ paused })
    this.talkOver.reset()
    this.setDucked(false)
    this.echoGateUntil = 0
    if (paused) {
      this.clearCaptureWatchdog()
      this.clearStallWatchdog()
      this.removeUnlockListeners()
      this.flushOutput()
      return
    }
    if (this.rawRecording && !this.stream) {
      this.resumeIfSuspended()
      return
    }
    // Never disable track.enabled on software pause (toggling it stalls CoreAudio in WKWebView);
    // re-enable defensively in case something else disabled a live track.
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        if (track.readyState !== 'ended' && !track.enabled) track.enabled = true
      }
    }
    if (!this.stream || this.hasEndedTracks() || !this.context || this.context.state === 'closed') {
      void this.recoverMic('Microphone disconnected. Reconnect your microphone and try again.')
      return
    }
    this.resumeIfSuspended()
    this.armCaptureWatchdog()
  }

  enqueuePcm24k(bytes: ArrayBuffer): void {
    const context = this.context
    const outputGain = this.outputGain
    if (!context || !outputGain || this.closed || this.paused || bytes.byteLength < 2) return
    if (isContextInactive(context)) this.resumeIfSuspended()

    const samples = pcm16BytesToFloat32(bytes)
    if (samples.length === 0) return

    let targetGain = this.burstGain
    if (!targetGain) {
      targetGain = context.createGain()
      targetGain.gain.value = 1
      targetGain.connect(outputGain)
      this.burstGain = targetGain
    }

    const buffer = context.createBuffer(1, samples.length, VOICE_OUTPUT_RATE)
    buffer.getChannelData(0).set(samples)

    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(targetGain)

    const now = context.currentTime
    // Prevent runaway queue backlog if the AudioContext is temporarily frozen while suspended/interrupted.
    if (this.nextPlayTime - now > MAX_FROZEN_QUEUE_AHEAD_SEC) return

    // Keep a smooth 60ms cushion when starting a fresh burst; for tiny mid-sentence network jitter
    // (<50ms underrun), recover cleanly with a 15ms cushion so speech does not stutter.
    const minorJitter = this.nextPlayTime > 0 && now >= this.nextPlayTime && now - this.nextPlayTime < 0.05
    const startAt = this.nextPlayTime > now ? this.nextPlayTime : now + (minorJitter ? 0.015 : 0.06)
    // A packet can end on a loud sample. Fade to silence only at the exposed ends of the stream,
    // moving the pending fade out as more audio arrives so normal joins stay at full volume.
    const endAt = startAt + buffer.duration
    const edge = Math.min(PLAYBACK_EDGE_SEC, buffer.duration / 3)
    const gain = targetGain.gain
    if (this.nextPlayTime > now + PLAYBACK_EDGE_SEC) {
      gain.cancelScheduledValues(this.nextPlayTime)
    } else {
      // If the previous fade has already begun, let it finish instead of jumping back to full gain.
      if (startAt > this.nextPlayTime) gain.setValueAtTime(0, startAt)
      gain.linearRampToValueAtTime(1, startAt + edge)
    }
    gain.setValueAtTime(1, endAt - edge)
    gain.linearRampToValueAtTime(0, endAt)
    this.nextPlayTime = endAt
    this.echoGateUntil = this.nextPlayTime + ECHO_TAIL_SEC
    this.keepLoudness(samples, startAt)
    this.activeSources.add(source)
    source.onended = () => {
      this.activeSources.delete(source)
      if (this.activeSources.size === 0 && !this.closed) this.onPlaybackIdle?.()
    }
    source.start(startAt)
  }

  private keepLoudness(samples: Float32Array, startAt: number): void {
    const step = Math.round(VOICE_OUTPUT_RATE * LOUDNESS_STEP_SEC)
    for (let from = 0; from < samples.length; from += step) {
      const to = Math.min(samples.length, from + step)
      let sumSq = 0
      for (let i = from; i < to; i++) sumSq += samples[i]! * samples[i]!
      this.outputLoudness.push({
        startAt: startAt + from / VOICE_OUTPUT_RATE,
        endAt: startAt + to / VOICE_OUTPUT_RATE,
        rms: Math.sqrt(sumSq / (to - from)),
      })
    }
  }

  /** Stops hobkin's voice now. A sentence the user had begun over it still goes out. */
  flushOutput(): void {
    const begun = this.closed ? [] : this.talkOver.end()
    this.talkOver.reset()
    this.echoGateUntil = 0
    this.outputLoudness.length = 0
    const context = this.context
    const outputGain = this.outputGain
    const fadingBurst = this.burstGain
    // Keep a sooner natural fade intact. An interrupt must not raise the volume of a dying burst.
    if (context && fadingBurst) {
      const now = context.currentTime
      if (this.nextPlayTime > now + 0.015) {
        const level = fadingBurst.gain.value
        fadingBurst.gain.cancelScheduledValues(now)
        fadingBurst.gain.setValueAtTime(level, now)
        fadingBurst.gain.linearRampToValueAtTime(0, now + 0.015)
      }
      if (outputGain && context.state !== 'closed') {
        const freshBurst = context.createGain()
        freshBurst.gain.value = 1
        freshBurst.connect(outputGain)
        this.burstGain = freshBurst
      } else {
        this.burstGain = null
      }
      const detachTimer = setTimeout(() => {
        try { fadingBurst.disconnect() } catch { /* Already disconnected. */ }
      }, 30)
      detachTimer.unref?.()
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
    // The next reply starts at full volume, once the one being cut has faded out.
    if (this.ducked && context && outputGain) {
      const now = context.currentTime
      outputGain.gain.cancelScheduledValues(now)
      outputGain.gain.setValueAtTime(outputGain.gain.value, now)
      outputGain.gain.setValueAtTime(1, now + DUCK_SEC)
    }
    this.ducked = false
    for (const frame of begun) this.onPcmChunk(frame)
  }

  sampleLevels(): AudioLevels {
    if (this.closed) return QUIET_AUDIO_LEVELS
    const input = this.paused || this.hardwareMuted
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
    this.clearCaptureWatchdog()
    this.clearStallWatchdog()
    this.removeUnlockListeners()
    this.unbindDeviceChange()
    this.teardownAudioGraph()
    this.detachAndStopStream(this.stream)
    this.stream = null
    this.hardwareMuted = false
  }
}
