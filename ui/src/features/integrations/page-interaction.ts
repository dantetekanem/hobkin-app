import type { Variants } from 'motion/react'
import { useEffect, type KeyboardEvent, type RefObject } from 'react'
import { isArrowKey, walk, type Box } from './walk.ts'
import { stagger, staggerDelay } from '@/lib/motion.ts'

/** The page's own pieces land one after another, once the page has arrived. */
export const pieces: Variants = {
  enter: {},
  center: { transition: { staggerChildren: stagger, delayChildren: staggerDelay } },
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The controls the keyboard can reach in a layer (the list, or the open detail), as they are now. */
export function stopsIn(layer: HTMLElement): HTMLElement[] {
  return [...layer.querySelectorAll<HTMLElement>('[data-key-stop]')].filter((stop) => !stop.matches(':disabled') && stop.getClientRects().length > 0)
}

function boxOf(element: HTMLElement): Box {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { left, top, width, height }
}

/** An arrow moves the keyboard to the control that sits that way. Left and Right in a text field move its caret instead. */
export function walkWithArrows(event: KeyboardEvent<HTMLElement>, layer: HTMLElement | null | undefined, still: boolean): void {
  const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
  if (event.defaultPrevented || modified || !layer || !isArrowKey(event.key)) return
  const movesCaret = event.target instanceof HTMLInputElement && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  if (movesCaret) return

  event.preventDefault()
  const stops = stopsIn(layer)
  const next = stops[walk(stops.map(boxOf), stops.indexOf(document.activeElement as HTMLElement), event.key)]
  if (!next || next === document.activeElement) return
  next.focus({ preventScroll: true })
  next.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' })
}

/**
 * When the frame hands the keyboard to the page, it lands on the first control. The page may still be reading when
 * the keyboard arrives: then it lands as the controls are drawn.
 */
export function useLanding(root: RefObject<HTMLDivElement | null>, scroller: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const screen = root.current?.closest<HTMLElement>('[data-canvas-screen]')
    if (!screen) return
    const land = () => {
      const first = scroller.current ? stopsIn(scroller.current)[0] : undefined
      first?.focus({ preventScroll: true })
    }
    if (document.activeElement === screen) land()
    const onFocus = (event: FocusEvent) => {
      if (event.target === screen) land()
    }
    screen.addEventListener('focus', onFocus)
    return () => screen.removeEventListener('focus', onFocus)
  }, [root, scroller])
}
