/**
 * The window's clocks. Everything that shows the time at one pace (every second, every half minute) shares one timer,
 * so its texts move together in one draw instead of each on its own timer. A pace runs only while something shows it
 * and the window is in sight and in front: hidden, or behind another app, nothing ticks and the page is marked
 * `data-away`, which rests its CSS animations (globals.css). On its return every clock that is shown reads the time at
 * once (the user, 2026-12-03: "be sure the 'Working…' and other animations only renders while focused").
 */

interface Pace {
  /** The time this pace last read. */
  now: number
  listeners: Set<() => void>
  timer: ReturnType<typeof setInterval> | null
}

// The paces live on globalThis, so a hot update that runs this file again keeps the running timers and their readers
// instead of starting a second set beside them. The page listener is added once, by the first copy.
const holder = globalThis as { __hobkinClocks?: Map<number, Pace>; __hobkinAway?: boolean }
const first = holder.__hobkinClocks === undefined
const paces = (holder.__hobkinClocks ??= new Map<number, Pace>())

/** A reading older than this is read again when asked for, so what mounts between ticks starts from the time now. */
const FRESH_MS = 1000

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
/** Out of sight, or behind another app: nothing the window shows needs to move. */
const resting = () => hidden() || holder.__hobkinAway === true

function paceOf(everyMs: number): Pace {
  let pace = paces.get(everyMs)
  if (!pace) paces.set(everyMs, (pace = { now: Date.now(), listeners: new Set(), timer: null }))
  return pace
}

function tick(pace: Pace): void {
  pace.now = Date.now()
  for (const listener of [...pace.listeners]) listener()
}

function run(everyMs: number, pace: Pace): void {
  if (pace.timer !== null || pace.listeners.size === 0 || resting()) return
  pace.timer = setInterval(() => tick(pace), everyMs)
}

function halt(pace: Pace): void {
  if (pace.timer !== null) clearInterval(pace.timer)
  pace.timer = null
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

/** Stops or starts every pace by whether the window rests, and marks the page so its CSS animations rest with them. */
function follow(): void {
  for (const [everyMs, pace] of paces) {
    if (resting()) halt(pace)
    else if (pace.listeners.size > 0 && pace.timer === null) {
      tick(pace)
      run(everyMs, pace)
    }
  }
  document.documentElement?.toggleAttribute('data-away', resting())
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
  document.addEventListener('visibilitychange', follow)
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', () => {
      holder.__hobkinAway = false
      follow()
    })
    window.addEventListener('blur', () => {
      void windowInFront().then(
        (front) => {
          holder.__hobkinAway = !front
          follow()
        },
        () => {
          holder.__hobkinAway = true
          follow()
        },
      )
    })
  }
}
