import { nativeSpeechCapture } from '@/lib/host/client.ts'
import { inMacWindow } from '@/lib/native.ts'
import { windowUpdates } from '@/lib/window-updates.ts'

export interface SpeechProtection {
  ready: Promise<void>
  close(): void
}

/** Pin the window synchronously. Local notes may buffer provisional frames during native admission. */
export function protectSpeech(): SpeechProtection {
  const releaseWindow = windowUpdates.hold()
  if (!inMacWindow()) return { ready: Promise.resolve(), close: releaseWindow }
  const id = crypto.randomUUID()
  const ready = nativeSpeechCapture(id, true)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    // A cancelled permission request may still be on the wire; release in order even when the acknowledgement failed.
    void ready.then(() => {}, () => {}).then(async () => { await nativeSpeechCapture(id, false) }).catch(() => {}).finally(releaseWindow)
  }
  void ready.catch(close)
  return { ready, close }
}
