import { walk, type ArrowKey } from './walk.ts'

/** The controls the keyboard can reach in a layer (the list, or the open detail), as they are now. */
export function stopsIn(layer: HTMLElement): HTMLElement[] {
  return [...layer.querySelectorAll<HTMLElement>('[data-key-stop]')].filter((stop) => !stop.matches(':disabled') && stop.getClientRects().length > 0)
}

/** Move focus and keep the destination in view without scrolling twice. */
export function focusNeighbor(layer: HTMLElement, key: ArrowKey, still: boolean): void {
  const stops = stopsIn(layer)
  const boxes = stops.map(stop => stop.getBoundingClientRect())
  const next = stops[walk(boxes, stops.indexOf(document.activeElement as HTMLElement), key)]
  if (!next || next === document.activeElement) return
  next.focus({ preventScroll: true })
  next.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' })
}
