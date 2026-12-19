/** Keep chat's send path independent of the microphone engine and dictation (which itself imports chat). */
type Sending = { readonly phase: 'sending'; readonly pcm: string }
type Draft = { phase: 'idle' | 'starting' | 'recording' } | { phase: 'ready'; pcm: string } | Sending | { phase: 'error'; message: string }
export const idle: Draft = { phase: 'idle' }
const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()

export const snapshot = (target: string) => drafts.get(target) ?? idle
const emit = () => listeners.forEach(listener => listener())
export function publish(target: string, draft: Draft) {
  if (draft.phase === 'idle') drafts.delete(target)
  else drafts.set(target, draft)
  emit()
}
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function status(draft: Draft) {
  return {
    recording: draft.phase === 'starting' || draft.phase === 'recording',
    ready: draft.phase === 'ready',
    sending: draft.phase === 'sending',
  }
}

export function audioNoteState(target: string) {
  return status(snapshot(target))
}

export function clearAudioNotes() {
  drafts.clear()
  emit()
}

/** Object identity distinguishes retries and identical samples recorded under different owners. */
export function takeAudioNote(target: string): Sending | undefined {
  const draft = snapshot(target)
  if (draft.phase !== 'ready') return
  const sending = { phase: 'sending', pcm: draft.pcm } as const
  publish(target, sending)
  return sending
}

export function restoreAudioNote(target: string, sending: Sending): void {
  if (snapshot(target) === sending) publish(target, { phase: 'ready', pcm: sending.pcm })
}

/** Drop the retry copy once the send has settled without a safe retry. */
export function confirmAudioNote(target: string, sending: Sending): void {
  if (snapshot(target) === sending) publish(target, idle)
}
