/**
 * AudioWorklet processor for Hobkin Voice Mode.
 * Captures mono Float32 mic samples at the device sample rate, downsamples linearly to 16 kHz,
 * and posts 40 ms signed 16-bit little-endian PCM frames (640 samples = 1280 bytes) to the main thread.
 */
class HobkinVoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const settings = options?.processorOptions ?? {}
    this.targetRate = settings.targetRate || 16000
    this.chunkSamples = 640 // 40ms at 16kHz
    this.rawStandby = settings.rawStandby === true
    this.notifyReady = this.rawStandby
    this.generation = settings.generation ?? 0
    this.reset(settings.recording === false)
    this.port.onmessage = ({ data }) => {
      if (data?.type === 'raw-take') {
        this.generation = data.generation
        this.reset(!data.recording)
      } else if (typeof data?.paused === 'boolean') {
        this.reset(data.paused)
      }
    }
  }

  reset(paused) {
    this.paused = paused
    this.out = paused ? null : new Int16Array(this.chunkSamples)
    this.outIndex = 0
    this.phase = 0
    this.lastSample = 0
    this.hasLastSample = false
  }

  process(inputs) {
    if (this.paused && !this.notifyReady) return true
    const input = inputs[0]
    if (!input || !input[0] || input[0].length === 0) return true
    const channel = input[0]
    if (this.notifyReady && channel.some(sample => sample !== 0)) {
      this.notifyReady = false
      this.port.postMessage({ type: 'ready' })
    }
    if (this.paused) return true
    const ratio = sampleRate / this.targetRate

    if (ratio <= 1.0001 && ratio >= 0.9999) {
      for (let i = 0; i < channel.length; i++) {
        this.pushSample(channel[i])
      }
    } else if (ratio >= 2) {
      // Box-average anti-aliasing across each decimation window to prevent 8-24kHz foldback noise.
      let pos = this.phase
      while (pos < channel.length) {
        const start = Math.floor(pos)
        const end = Math.min(channel.length, Math.max(start + 1, Math.floor(pos + ratio)))
        let sum = 0
        let count = 0
        for (let i = start; i < end; i++) {
          sum += channel[i]
          count++
        }
        this.pushSample(count > 0 ? sum / count : channel[Math.min(start, channel.length - 1)])
        pos += ratio
      }
      this.phase = pos - channel.length
      this.lastSample = channel[channel.length - 1]
      this.hasLastSample = true
    } else {
      let pos = this.phase
      while (pos < channel.length) {
        if (pos < 0 && this.hasLastSample) {
          const frac = pos + 1
          this.pushSample(this.lastSample + (channel[0] - this.lastSample) * frac)
        } else {
          const idx = Math.max(0, Math.floor(pos))
          const frac = pos - idx
          const a = channel[idx]
          const b = idx + 1 < channel.length ? channel[idx + 1] : a
          this.pushSample(a + (b - a) * frac)
        }
        pos += ratio
      }
      this.phase = pos - channel.length
      this.lastSample = channel[channel.length - 1]
      this.hasLastSample = true
    }
    return true
  }

  pushSample(sample) {
    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample
    this.out[this.outIndex++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
    if (this.outIndex >= this.chunkSamples) {
      const pcm = this.out.buffer
      const message = this.rawStandby || this.generation > 0 ? { type: 'pcm', generation: this.generation, pcm } : pcm
      this.port.postMessage(message, [pcm])
      this.out = new Int16Array(this.chunkSamples)
      this.outIndex = 0
    }
  }
}

registerProcessor('hobkin-voice-capture', HobkinVoiceCaptureProcessor)
