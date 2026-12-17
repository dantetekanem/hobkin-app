import { pcm16Rms } from './audio.ts'

/** One scalar from the current capture. A stalled stream returns to rest rather than displaying stale activity. */
export class DictationMeter {
  private level = 0
  private until = 0

  note(pcm: ArrayBuffer, now = performance.now()): number {
    const rms = pcm16Rms(pcm)
    this.level = Math.min(1, Math.max(0, (rms - 0.008) * 12))
    this.until = now + 140
    return rms
  }

  scale(now = performance.now()): number {
    return 1 + (now < this.until ? this.level * 0.25 : 0)
  }

  clear() { this.level = this.until = 0 }
}
