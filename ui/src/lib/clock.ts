/**
 * The window's clocks. Everything that shows the time at one pace (every second, every half minute) shares one timer,
 * so its texts move together in one draw instead of each on its own timer. A pace runs only while something shows it
 * and the window is in sight and in front: hidden, or behind another app, nothing ticks and the page is marked
 * `data-away`, which rests its CSS animations (globals.css). While the window is visible but untouched (`data-resting`),
 * fast clocks slow to `RESTING_MIN_PACE_MS` to avoid unnecessary 1 Hz translucent repaints, snapping back at once on return.
 */

interface Pace {
  /** The time this pace last read. */
  now: number
  listeners: Set<() => void>
  timer: ReturnType<typeof setInterval> | null
  intervalMs: number | null
}

/** Slowest interval fast clocks (<= 1s) drop to while `<html data-resting>` is set and nobody touches the window. */
export const RESTING_MIN_PACE_MS = 5_000

// The paces live on globalThis, so a hot update that runs this file again keeps the running timers and their readers
// instead of starting a second set beside them. The page listener is added once, by the first copy.
const holder = globalThis as { __hobkinClocks?: Map<number, Pace>; __hobkinClockAway?: boolean; __hobkinClockFocusSeq?: number }
const first = holder.__hobkinClocks === undefined
const paces = (holder.__hobkinClocks ??= new Map<number, Pace>())

/** A reading older than this is read again when asked for, so what mounts between ticks starts from the time now. */
const FRESH_MS = 1000

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
/** Out of sight, or behind another app: nothing the window shows needs to move. */
const away = () => hidden() || holder.__hobkinClockAway === true
/** Visible and in front, but untouched long enough for `app/away.ts` to mark `<html data-resting>`. */
const pageResting = () => typeof document !== 'undefined' && document.documentElement?.hasAttribute?.('data-resting') === true
const intervalFor = (everyMs: number) => (pageResting() ? Math.max(everyMs, RESTING_MIN_PACE_MS) : everyMs)

function paceOf(everyMs: number): Pace {
  let pace = paces.get(everyMs)
  if (!pace) paces.set(everyMs, (pace = { now: Date.now(), listeners: new Set(), timer: null, intervalMs: null }))
  return pace
}

function tick(pace: Pace): void {
  pace.now = Date.now()
  for (const listener of [...pace.listeners]) listener()
}

function halt(pace: Pace): void {
  if (pace.timer !== null) clearInterval(pace.timer)
  pace.timer = null
  pace.intervalMs = null
}

function run(everyMs: number, pace: Pace): void {
  if (pace.listeners.size === 0 || away()) return
  const targetMs = intervalFor(everyMs)
  if (pace.timer !== null && pace.intervalMs === targetMs) return
  halt(pace)
  pace.intervalMs = targetMs
  pace.timer = setInterval(() => tick(pace), targetMs)
}

/** Calls `listener` at each tick of this pace, from now until the returned function is called. */
export function subscribeClock(everyMs: number, listener: () => void): () => void {
  const pace = paceOf(everyMs)
  pace.listeners.add(listener)
  run(everyMs, pace)
  return () => {
    pace.listeners.delete(listener)
    if (pace.listeners.size === 0) halt(pace)
  }
}

/** The time at this pace: the same value until its next tick, read again first if it is over a second old. */
export function readClock(everyMs: number): number {
  const pace = paceOf(everyMs)
  if (Date.now() - pace.now >= Math.min(everyMs, FRESH_MS)) pace.now = Date.now()
  return pace.now
}

/** Stops, slows, or restores every pace by whether the window is away or resting, updating `data-away` when away changes. */
function follow(syncAwayAttribute = true): void {
  const isAway = away()
  const isResting = pageResting()
  for (const [everyMs, pace] of paces) {
    if (isAway) {
      halt(pace)
      continue
    }
    if (pace.listeners.size === 0) continue
    const targetMs = isResting ? Math.max(everyMs, RESTING_MIN_PACE_MS) : everyMs
    const waking = pace.timer === null || (pace.intervalMs !== null && pace.intervalMs > targetMs)
    if (waking) tick(pace)
    run(everyMs, pace)
  }
  if (syncAwayAttribute) document.documentElement?.toggleAttribute?.('data-away', isAway)
}

/**
 * Whether the window is still in front when the page loses the keyboard. The keyboard can move into the canvas's own
 * browser while the window stays in front, so the window's own answer decides (`native.ts`). Read only when asked.
 */
let windowInFront = async (): Promise<boolean> => (await import('./native.ts')).windowInFront()

/** The tests' own answer to whether the window is in front. */
export function setWindowCheck(check: () => Promise<boolean>): void {
  windowInFront = check
}

if (first && typeof document !== 'undefined') {
  if (typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', () => follow(true))
  if (typeof MutationObserver === 'function' && document.documentElement) {
    try {
      new MutationObserver(() => follow(false)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-resting'] })
    } catch {
      // Minimal test DOM shims without full Node identity skip attribute observation.
    }
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', () => {
      holder.__hobkinClockFocusSeq = (holder.__hobkinClockFocusSeq ?? 0) + 1
      holder.__hobkinClockAway = false
      follow(true)
    })
    window.addEventListener('blur', () => {
      const seq = (holder.__hobkinClockFocusSeq = (holder.__hobkinClockFocusSeq ?? 0) + 1)
      void windowInFront().then(
        (front) => {
          if (holder.__hobkinClockFocusSeq !== seq) return
          holder.__hobkinClockAway = !front
          follow(true)
        },
        () => {
          if (holder.__hobkinClockFocusSeq !== seq) return
          holder.__hobkinClockAway = true
          follow(true)
        },
      )
    })
  }
}
