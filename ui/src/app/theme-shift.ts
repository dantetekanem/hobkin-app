import type { SceneColors } from '#shared/protocol/theme-scene.ts'
import type { SheetStep } from '#shared/protocol/theme-sheet.ts'
import { stepAt, stepLasts } from '#shared/protocol/theme-shift.ts'
import type { Stage } from './theme-stage.ts'

/**
 * Moves a theme's colors (084-theme-styles). Each step sets the few variables that changed on the page's root, which
 * the whole page then takes at once: 11 to 20 ms of the window's own time. So a step waits until nobody is typing,
 * clicking, scrolling or dragging, and however long that takes, the next one is only the next one: never a jump.
 */

/** How long after the last key, press or scroll a step may come. */
export const QUIET_MS = 700

export interface Round {
  /** Which theme it is, so the same one put on again goes on from the color it shows. */
  key: string
  seconds: number
  steps: readonly SheetStep[]
}

export interface ShiftPage {
  window: EventTarget
  /** The page's root, where the theme's variables are set. */
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown }
  stage: Stage
}

const TOUCHES = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const
const QUIET_LISTENER = { capture: true, passive: true } as const

let last: { key: string; index: number } | null = null

/** Moves the colors, telling each step's by name, until the returned function stops it and takes them away. */
export function moveColors(round: Round, { window, style, stage }: ShiftPage, told: (colors: SceneColors) => void): () => void {
  const { key, steps } = round
  let index = -1
  let touched = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined

  const show = (to: number) => {
    const before = steps[index]?.variables
    index = to
    last = { key, index }
    for (const [name, value] of Object.entries(steps[to]!.variables)) if (before?.[name] !== value) style.setProperty(name, value)
    told(steps[to]!.colors)
  }
  const next = () => {
    const busy = touched + QUIET_MS - Date.now()
    if (busy > 0) {
      timer = setTimeout(next, busy)
      return
    }
    show((index + 1) % steps.length)
    timer = setTimeout(next, stepLasts(steps, round, index))
  }
  const arm = () => {
    clearTimeout(timer)
    if (stage.still()) {
      if (index !== 0) show(0)
    } else if (!stage.hidden()) timer = setTimeout(next, stepLasts(steps, round, index))
  }

  const onTouch = (event: Event) => {
    if (event.type !== 'pointermove' || (event as PointerEvent).buttons) touched = Date.now()
  }
  for (const type of TOUCHES) window.addEventListener(type, onTouch, QUIET_LISTENER)
  const stopWatching = stage.watch(arm)
  if (!stage.still()) show(last?.key === key ? last.index : stepAt(steps, round, Date.now()))
  arm()
  return () => {
    clearTimeout(timer)
    stopWatching()
    for (const type of TOUCHES) window.removeEventListener(type, onTouch, QUIET_LISTENER)
    for (const name of Object.keys(steps[0]!.variables)) style.removeProperty(name)
  }
}
