/**
 * AudioWorklet processor for Hobkin Voice Mode.
 * Captures mono Float32 mic samples at the device sample rate, downsamples linearly to 16 kHz,
 * and posts 40 ms signed 16-bit little-endian PCM frames (640 samples = 1280 bytes) to the main thread.
 */
class HobkinVoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.targetRate = (options && options.processorOptions && options.processorOptions.targetRate) || 16000
    this.chunkSamples = 640 // 40ms at 16kHz
    this.out = new Int16Array(this.chunkSamples)
    this.outIndex = 0
    this.phase = 0
    this.lastSample = 0
    this.hasLastSample = false
    this.paused = false
    this.port.onmessage = (event) => {
      if (event.data && typeof event.data.paused === 'boolean') {
        this.paused = event.data.paused
        this.outIndex = 0
        this.phase = 0
        this.lastSample = 0
        this.hasLastSample = false
      }
    }
  }

  process(inputs) {
    if (this.paused) return true
    const input = inputs[0]
    if (!input || !input[0] || input[0].length === 0) return true
    const channel = input[0]
    const ratio = sampleRate / this.targetRate

    if (ratio <= 1.0001 && ratio >= 0.9999) {
      for (let i = 0; i < channel.length; i++) {
        this.pushSample(channel[i])
      }
    } else {
      let pos = this.phase
      while (pos < channel.length) {
        const idx = Math.floor(pos)
        const frac = pos - idx
        const a = idx === 0 && pos < 1 && this.hasLastSample ? this.lastSample : channel[idx]
        const b = idx + 1 < channel.length ? channel[idx + 1] : channel[idx]
        this.pushSample(a + (b - a) * frac)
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
      const transfer = this.out
      this.port.postMessage(transfer.buffer, [transfer.buffer])
      this.out = new Int16Array(this.chunkSamples)
      this.outIndex = 0
    }
  }
}

registerProcessor('hobkin-voice-capture', HobkinVoiceCaptureProcessor)
