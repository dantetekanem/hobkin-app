import { visualElementStore } from 'motion/react'

/**
 * Starts the slide between two screens once the one that comes is drawn. Motion starts the clock of a movement as it
 * makes it, but laying out and painting a whole screen takes longer than one picture, so the first picture of the slide
 * would show it a good part of the way across. Here both screens wait at their start for the picture that draws the new
 * one, and leave together on the next. From there the compositor carries them (`lib/compositor-springs.ts`).
 */

/** A movement of Motion's: how far along it is, in seconds, and its brake. */
export interface Slide {
  readonly time: number
  pause(): void
  play(): void
}

interface Frames {
  request(run: () => void): number
  cancel(id: number): void
  later(run: () => void, ms: number): number
  never(id: number): void
}

const pageFrames: Frames = {
  request: (run) => requestAnimationFrame(run),
  cancel: (id) => cancelAnimationFrame(id),
  later: (run, ms) => window.setTimeout(run, ms),
  never: (id) => window.clearTimeout(id),
}

/** One picture. A slide further along than this was made earlier, and goes on. */
const JUST_MADE = 0.02
/** A window nobody sees draws no pictures. The slides wait this long for one at most. */
const LONGEST_WAIT_MS = 1000

/** Holds the slides just made until the new screen is painted. Returns what lets them go at once. */
export function startPainted(slides: readonly Slide[], frames: Frames = pageFrames): () => void {
  const held = slides.filter((slide) => slide.time < JUST_MADE)
  if (!held.length) return () => {}
  for (const slide of held) slide.pause()

  let picture = 0
  const go = () => {
    frames.cancel(picture)
    frames.never(timer)
    for (const slide of held.splice(0)) slide.play()
  }
  const timer = frames.later(go, LONGEST_WAIT_MS)
  picture = frames.request(() => {
    picture = frames.request(go)
  })
  return go
}

/** Motion lets anything drive a value, so what drives a screen may have no brake. Its own movements do. */
const isSlide = (driver: object): driver is Slide => 'time' in driver && 'pause' in driver && 'play' in driver

/** The slides of the screens on the canvas: the one that comes, and any on their way out. */
export function slidesIn(surface: Element): Slide[] {
  return [...surface.querySelectorAll(':scope > [data-canvas-screen]')].flatMap((screen) => {
    const driver = visualElementStore.get(screen)?.getValue('transform')?.animation
    return driver && isSlide(driver) ? [driver] : []
  })
}
