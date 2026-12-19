/** Keep chat's send path independent of the microphone engine and dictation (which itself imports chat). */
import { windowUpdates } from '@/lib/window-updates.ts'
import { soundPhase, stopPlaying } from '@/features/chat/gloss-playback.ts'

export interface AudioDraftClip { readonly id: string; readonly pcm: Blob }
type Sending = { readonly phase: 'sending'; readonly clips: readonly AudioDraftClip[] }
type Draft =
  | { phase: 'idle' }
  | { phase: 'starting'; countdown?: 3 | 2 | 1 }
  | { phase: 'recording'; speak?: boolean }
  | { phase: 'ready'; clips: readonly AudioDraftClip[]; message?: string }
  | Sending
  | { phase: 'error'; message: string }
export const idle: Draft = { phase: 'idle' }
const drafts = new Map<string, Draft>()
const draftHolds = new Map<string, () => void>()
const listeners = new Set<() => void>()
let unloadWindow: Window | undefined

// App-owned updates are queued. A browser/OS-forced unload can only be warned about, not queued.
function warnUnload(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}
function syncUnloadWarning() {
  const busy = [...drafts.values()].some(draft => draft.phase !== 'idle' && draft.phase !== 'error')
  if (busy && !unloadWindow && typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeunload', warnUnload)
    unloadWindow = window
  } else if (!busy && unloadWindow) {
    unloadWindow.removeEventListener('beforeunload', warnUnload)
    unloadWindow = undefined
  }
}

export const snapshot = (target: string) => drafts.get(target) ?? idle
const emit = () => listeners.forEach(listener => listener())
export function publish(target: string, draft: Draft) {
  const keep = draft.phase === 'ready' || draft.phase === 'sending'
  const release = draftHolds.get(target)
  // One hold follows this target from preview to sending and back through any safe retry.
  if (keep && !release) draftHolds.set(target, windowUpdates.hold())
  // A chat redraw does not end playback. Sending, removing, or replacing the playing draft does.
  const previous = drafts.get(target)
  if (previous?.phase === 'ready') {
    const playing = previous.clips.find(clip => soundPhase(`recording:${clip.id}`) !== 'still')
    if (playing && (draft.phase !== 'ready' || !draft.clips.includes(playing))) stopPlaying()
  }
  if (draft.phase === 'idle') drafts.delete(target)
  else drafts.set(target, draft)
  syncUnloadWarning()
  if (!keep && release) {
    draftHolds.delete(target)
    release()
  }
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
  stopPlaying()
  drafts.clear()
  syncUnloadWarning()
  draftHolds.forEach(release => release())
  draftHolds.clear()
  emit()
}

/** Object identity distinguishes retries and identical samples recorded under different owners. */
export function takeAudioNote(target: string): Sending | undefined {
  const draft = snapshot(target)
  if (draft.phase !== 'ready') return
  const sending = { phase: 'sending', clips: draft.clips } as const
  publish(target, sending)
  return sending
}

export function restoreAudioNote(target: string, sending: Sending): void {
  if (snapshot(target) === sending) publish(target, { phase: 'ready', clips: sending.clips })
}

/** Drop the retry copy once the send has settled without a safe retry. */
export function confirmAudioNote(target: string, sending: Sending): void {
  if (snapshot(target) === sending) publish(target, idle)
}
