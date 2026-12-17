/**
 * Away and resting (spec 052, S9 and S20). The page is away while it is hidden, or once the window has been in the
 * background for a minute with no pointer, wheel or key over it. It rests once nobody has touched the window for thirty
 * seconds by default (configurable in Settings), in front or not: someone may be reading it, but nothing they do needs
 * a loop to move. It moves again at once when it shows, takes focus, or the user moves, clicks, scrolls or types over it.
 * While away or resting, the page's endless loops hold still where they are (holdLoops); everything that runs once
 * (an entrance, a fade, a tooltip
 * opening) runs as usual, so a window someone can still see never looks broken. A loop that starts while the page rests
 * plays two seconds before it rests too, so a change (an agent starts, a question comes) still shows; one that starts
 * away holds at once. `<html data-away>` and `<html data-resting>` mark the two; resting rests the seconds' roll of
 * Home's clocks (home.css).
 */

import { ANIMATION_IDLE } from '#shared/protocol/ui-settings.ts'
import { useSettings } from '../features/settings/store.ts'

/** How long the window stays in the background, with nothing moving over it, before the page is away. */
export const AWAY_AFTER_MS = 60_000
/** Default quiet time before the window’s loops rest. */
export const REST_AFTER_MS = ANIMATION_IDLE.initial * 1000
/** How long a loop that starts while the page rests plays before it rests too. */
export const LATE_LOOP_MS = 400

export interface PageState {
  hidden: boolean
  focused: boolean
  /** When the user last showed up: the window showed, took or left focus, or a pointer, wheel or key over it. */
  quietSince: number
}

/** Whether the page is away at `now`: hidden, or out of focus with a quiet minute behind it. */
export function isAway({ hidden, focused, quietSince }: PageState, now: number): boolean {
  if (hidden) return true
  if (focused) return false
  return now - quietSince >= AWAY_AFTER_MS
}

/** How the page moves at `now`: away, resting after the configured quiet time, or moving. */
type Motion = 'moving' | 'resting' | 'away'

function motionOf(state: PageState, now: number, restAfter: number): Motion {
  if (isAway(state, now)) return 'away'
  return now - state.quietSince >= restAfter ? 'resting' : 'moving'
}

/** The next quiet deadline: rest or away (even if away comes first). Null for never. */
function nextChangeAt(state: PageState, now: number, restAfter: number): number | null {
  if (isAway(state, now)) return null
  const restAt = state.quietSince + restAfter
  const awayAt = state.focused ? Infinity : state.quietSince + AWAY_AFTER_MS
  const at = Math.min(restAt > now ? restAt : Infinity, awayAt)
  return Number.isFinite(at) ? at : null
}

/** What holdLoops reads and changes of an animation: `Animation` in the page, a stand-in in a test. */
export interface Loopable {
  playbackRate: number
  /** 'idle' once its element has gone or its CSS no longer names it. */
  playState: string
  effect: { getTiming(): { iterations?: number } } | null
}

/** An animation that never ends: a CSS animation with an infinite iteration count, or a script one. */
function isLoop(animation: Loopable): boolean {
  return animation.effect?.getTiming().iterations === Infinity
}

// Every loop someone holds, with how many hold it and the speed it had. On globalThis, so a hot update that runs this
// file again shares it with the copy before it, and the page and the covered chat can hold the same loop.
const holder = globalThis as { __hobkinHeldLoops?: Map<Loopable, { holds: number; rate: number }>; __hobkinAwayStop?: () => void; __hobkinAway?: unknown }
const heldLoops = (holder.__hobkinHeldLoops ??= new Map())

function hold(animation: Loopable): void {
  const held = heldLoops.get(animation)
  if (held) {
    held.holds += 1
    return
  }
  heldLoops.set(animation, { holds: 1, rate: animation.playbackRate })
  animation.playbackRate = 0
}

function letGo(animation: Loopable): void {
  const held = heldLoops.get(animation)
  if (!held) return
  held.holds -= 1
  if (held.holds > 0) return
  heldLoops.delete(animation)
  animation.playbackRate = held.rate
}

/**
 * Holds every endless loop in `scope` still, the ones running now and the ones that start until the returned function
 * lets them go, which plays exactly those again at the speed they had. A loop that starts later holds at once, or after
 * playing `lateMs`. A loop stands still at a playback rate of 0: pausing it through script would take it out of CSS's
 * hands for good (a `:hover` pause would stop working), and a rate leaves its play state to CSS. WebKit also takes a
 * loop whose rate is not 1 off the compositor and gives it no frames while its rate is 0, so a held loop costs nothing
 * (`GraphicsLayerCA`'s `animationCanBeAccelerated`, `WebAnimation::timeToNextTick`). Animations that run once are never
 * touched.
 */
export function holdLoops(scope: EventTarget, animationsNow: () => Iterable<Loopable>, lateMs = 0): () => void {
  const mine = new Set<Loopable>()
  /** Loops that started after the hold began and play until the time beside each, when they hold too. */
  const late = new Map<Loopable, number>()
  let lateTimer: ReturnType<typeof setTimeout> | undefined
  let pruneAt = 64

  const take = (animations: Iterable<Loopable>) => {
    for (const animation of animations) {
      if (mine.has(animation) || !isLoop(animation)) continue
      late.delete(animation)
      mine.add(animation)
      hold(animation)
    }
    // A long time away keeps meeting new loops; the ones whose element went are let go now and then.
    if (mine.size < pruneAt) return
    for (const animation of mine) {
      if (animation.playState !== 'idle') continue
      mine.delete(animation)
      letGo(animation)
    }
    pruneAt = Math.max(64, mine.size * 2)
  }

  const takeDue = () => {
    lateTimer = undefined
    const now = Date.now()
    take([...late].filter(([, at]) => at <= now).map(([animation]) => animation))
    if (late.size > 0) lateTimer = setTimeout(takeDue, Math.min(...late.values()) - now)
  }

  const takeLater = (animations: Iterable<Loopable>) => {
    const at = Date.now() + lateMs
    for (const animation of animations) {
      if (!mine.has(animation) && !late.has(animation) && isLoop(animation)) late.set(animation, at)
    }
    if (late.size > 0 && lateTimer === undefined) lateTimer = setTimeout(takeDue, lateMs)
  }

  // The element an animation starts on, with its pseudo-elements and what is inside it.
  const onStart = (event: Event) => {
    const target = event.target as { getAnimations?: (options?: { subtree: boolean }) => Iterable<Loopable> } | null
    const started = target?.getAnimations?.({ subtree: true }) ?? []
    if (lateMs > 0) takeLater(started)
    else take(started)
  }

  take(animationsNow())
  scope.addEventListener('animationstart', onStart)
  return () => {
    scope.removeEventListener('animationstart', onStart)
    clearTimeout(lateTimer)
    late.clear()
    for (const animation of mine) letGo(animation)
    mine.clear()
  }
}

export interface Page {
  document: EventTarget & {
    visibilityState: DocumentVisibilityState
    hasFocus(): boolean
    getAnimations(): Iterable<Loopable>
    documentElement: { toggleAttribute(name: string, force: boolean): boolean }
  }
  window: EventTarget
}

/** What over the window says the user is there, besides the pointer moving. */
const PRESENCE = ['pointerdown', 'wheel', 'keydown'] as const
const QUIET_LISTENER = { capture: true, passive: true } as const

/**
 * Keeps `data-away` and `data-resting` on the page's root and its loops held while it is away or resting, as it is
 * hidden, shown, sent to the background, brought back, left untouched or used. Returns the stop, which lets every held
 * loop go.
 */
export function watchAway({ document, window }: Page): () => void {
  const root = document.documentElement
  const state: PageState = {
    hidden: document.visibilityState === 'hidden',
    focused: document.hasFocus(),
    quietSince: Date.now(),
  }
  let motion: Motion = 'moving'
  let release: (() => void) | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  const apply = () => {
    const now = Date.now()
    const restAfter = useSettings.getState().animationIdleSeconds * 1000
    const next = motionOf(state, now, restAfter)
    if (next !== motion) {
      release?.()
      release = next === 'moving' ? null : holdLoops(document, () => document.getAnimations(), next === 'resting' ? LATE_LOOP_MS : 0)
      // Each mark is written only when it changes: `lib/clock.ts` also marks the page away as the window leaves the front.
      if ((next === 'away') !== (motion === 'away')) root.toggleAttribute('data-away', next === 'away')
      if ((next === 'resting') !== (motion === 'resting')) root.toggleAttribute('data-resting', next === 'resting')
      motion = next
    }

    // Look again when, left untouched, it would rest or go away.
    clearTimeout(timer)
    const at = nextChangeAt(state, now, restAfter)
    timer = at === null ? undefined : setTimeout(apply, at - now)
  }

  // Called for every pointer move over the window, so it only notes the time unless the page is resting or away.
  const onPresence = () => {
    state.quietSince = Date.now()
    if (motion !== 'moving') apply()
  }
  // A move to where the pointer already was is WebKit's own: it sends one after the page or a box scrolls under a still
  // pointer (`EventHandler::dispatchFakeMouseMoveEventSoon`), as the chat does each time it follows a new line.
  let pointerX = Number.NaN
  let pointerY = Number.NaN
  const onPointerMove = (event: Event) => {
    const { screenX, screenY } = event as MouseEvent
    if (screenX === pointerX && screenY === pointerY) return
    pointerX = screenX
    pointerY = screenY
    onPresence()
  }
  // The window's own focus and blur, never an element's.
  const onBlur = (event: Event) => {
    if (event.target !== window) return
    state.focused = false
    state.quietSince = Date.now()
    apply()
  }
  const onFocus = (event: Event) => {
    if (event.target !== window) return
    state.focused = true
    state.quietSince = Date.now()
    apply()
  }
  // Showing again is coming back: its quiet seconds, and a window in the background its quiet minute, start over.
  const onVisibility = () => {
    state.hidden = document.visibilityState === 'hidden'
    state.focused = document.hasFocus()
    if (!state.hidden) state.quietSince = Date.now()
    apply()
  }

  for (const type of PRESENCE) window.addEventListener(type, onPresence, QUIET_LISTENER)
  window.addEventListener('pointermove', onPointerMove, QUIET_LISTENER)
  window.addEventListener('blur', onBlur)
  window.addEventListener('focus', onFocus)
  document.addEventListener('visibilitychange', onVisibility)
  const stopSettings = useSettings.subscribe((current, before) => {
    if (current.animationIdleSeconds !== before.animationIdleSeconds) apply()
  })
  apply()
  return () => {
    for (const type of PRESENCE) window.removeEventListener(type, onPresence, QUIET_LISTENER)
    window.removeEventListener('pointermove', onPointerMove, QUIET_LISTENER)
    window.removeEventListener('blur', onBlur)
    window.removeEventListener('focus', onFocus)
    document.removeEventListener('visibilitychange', onVisibility)
    stopSettings()
    clearTimeout(timer)
    release?.()
    root.toggleAttribute('data-away', false)
    root.toggleAttribute('data-resting', false)
  }
}

/** Starts watching the page, after stopping a watcher an earlier copy of this file started (a hot update). */
export function startAway(page: Page): void {
  holder.__hobkinAwayStop?.()
  // Clean up any pre-rename watcher left in the shared key without throwing if clock.ts stored a boolean there.
  if (typeof holder.__hobkinAway === 'function') {
    ;(holder.__hobkinAway as () => void)()
    holder.__hobkinAway = undefined
  }
  holder.__hobkinAwayStop = watchAway(page)
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') startAway({ document, window })
