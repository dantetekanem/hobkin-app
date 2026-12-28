import { inSoundQuietHours, type SoundQuietHours } from '#shared/protocol/ui-settings.ts'
import type { SoundPreviewResult } from 'hobkin/src/cli/sound-preview-contract.mjs'
import { useSettings, type SoundStyle } from '../settings/store.ts'
import { playTones } from './player.ts'
import { mayPlay, tonesOf, type SoundName } from './sounds.ts'

export type { SoundName } from './sounds.ts'

/**
 * Hobkin's sounds share one Web Audio context. Only the setup character can demonstrate sound before
 * the user chooses. Tones live in `sounds.ts`; their player is in `player.ts`.
 */

const page = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }

/** The page's one context, or null before it is needed. A closed one is replaced. */
let context: AudioContext | null = null
/** When each sound last played, on `performance.now()`'s clock. */
const playedAt = new Map<SoundName, number>()

const alert = (name: SoundName) => name === 'chime' || name === 'nudge'

export function isSoundAllowed(
  name: SoundName,
  state: { sound: boolean; soundStyle: SoundStyle; soundQuietHours: SoundQuietHours },
  now: Date | number = Date.now(),
): boolean {
  if (!state.sound || inSoundQuietHours(state.soundQuietHours, now)) return false
  return alert(name) || (state.soundStyle === 'lively' && (typeof document === 'undefined' || (document.visibilityState === 'visible' && document.hasFocus())))
}

interface SoundDetail {
  word?: string
  /** Only the setup character may demonstrate its voice. Recheck ownership after audio resumes. */
  story?: (enabled: boolean) => boolean
}

function allowed(name: SoundName, detail?: SoundDetail, now = Date.now()): boolean {
  const state = useSettings.getState()
  if (!detail?.story) return isSoundAllowed(name, state, now)
  return detail.story(state.sound) && isSoundAllowed(name, { sound: true, soundStyle: 'lively', soundQuietHours: state.soundQuietHours }, now)
}

/**
 * A sound held while the page starts its audio plays only if the start comes this soon after, in milliseconds. That
 * lets through the sound of the press that turns sound on; anything later would land after what it was for.
 */
const ON_TIME_MS = 150

/** The context, made now if there is none. Null where the page has no audio: a server, a test, a Mac with no device. */
function contextNow(): AudioContext | null {
  if (context && context.state !== 'closed') return context
  const Context = page.AudioContext ?? page.webkitAudioContext
  if (typeof Context !== 'function') return null
  context = new Context()
  return context
}

function sound(audio: AudioContext, name: SoundName, detail: SoundDetail | undefined, at: number, now = Date.now()): boolean {
  if (!allowed(name, detail, now)) return false
  const key = alert(name) ? 'chime' : name
  if (!mayPlay(name, at, playedAt.get(key))) return false
  playedAt.set(key, at)
  playTones(audio, tonesOf(name, detail))
  return true
}

/** Explicit preview uses the same policy, cue, player and cooldown as ordinary sounds.
 * A remote request never wakes audio or queues a deferred play. A real press may use
 * the page's normal audio wake mechanism; if it is still suspended, press again. */
export function previewSound(humanPress = false): SoundPreviewResult {
  const state = useSettings.getState()
  const cue = state.soundStyle === 'lively' ? 'hop' : 'chime'
  const wallTime = Date.now()
  if (!state.sound) return { cue, outcome: 'muted', reason: 'disabled' }
  if (inSoundQuietHours(state.soundQuietHours, wallTime)) return { cue, outcome: 'muted', reason: 'quiet-hours' }
  if (!isSoundAllowed(cue, state, wallTime)) return { cue, outcome: 'blocked', reason: 'focus' }
  try {
    const audio = humanPress ? contextNow() : context
    if (!audio || audio.state === 'closed') {
      if (typeof (page.AudioContext ?? page.webkitAudioContext) !== 'function') return { cue, outcome: 'blocked', reason: 'audio-unavailable' }
      return { cue, outcome: 'awaiting-user', reason: 'audio-activation' }
    }
    if (audio.state !== 'running') return { cue, outcome: 'awaiting-user', reason: 'audio-activation' }
    if (!sound(audio, cue, undefined, performance.now(), wallTime)) return { cue, outcome: 'blocked', reason: 'cooldown' }
    return { cue, outcome: 'played', reason: 'scheduled' }
  } catch {
    return { cue, outcome: 'blocked', reason: 'audio-unavailable' }
  }
}

/** Plays a sound if sound is on and the page may play audio. Never throws, and does nothing on a server or in a test. */
export function play(name: SoundName, detail?: SoundDetail): void {
  try {
    if (!allowed(name, detail)) return
    const audio = contextNow()
    if (!audio) return
    const asked = performance.now()
    if (audio.state === 'running') { sound(audio, name, detail, asked); return }
    // The page starts audio suspended until the user does something. Before then nothing plays, and nothing waits to
    // burst out later: only a sound asked for in the very press that starts audio gets through.
    audio
      .resume()
      .then(() => {
        const now = performance.now()
        if (audio.state === 'running' && now - asked <= ON_TIME_MS) sound(audio, name, detail, now)
      })
      .catch(() => {})
  } catch {
    // A page that cannot make a sound stays quiet.
  }
}

/**
 * The Mac's web view lets audio start only inside a press. So with sound on, each pointer or key press makes the context
 * if there is none yet and starts it if it is not running, and the next sound plays.
 */
function wake(): void {
  if (useSettings.getState().sound) resumeAudio()
}

export function wakeStory(story: NonNullable<SoundDetail['story']>): void {
  if (!useSettings.getState().sound && allowed('talk', { story })) resumeAudio()
}

function resumeAudio(): void {
  try {
    const audio = contextNow()
    if (audio && audio.state !== 'running') audio.resume().catch(() => {})
  } catch {
    // A page that cannot make a sound stays quiet.
  }
}

const PRESSES = ['pointerdown', 'keydown'] as const
if (typeof page.addEventListener === 'function') for (const type of PRESSES) page.addEventListener(type, wake, { capture: true, passive: true })

// A hot update runs this file again with a context of its own, so the old one closes and stops listening.
import.meta.hot?.dispose(() => {
  for (const type of PRESSES) page.removeEventListener?.(type, wake, { capture: true })
  void context?.close().catch(() => {})
  context = null
})
