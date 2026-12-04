import { useEffect, type RefObject } from 'react'

/** Visible, enabled keyboard stops in page order. Landing only needs the first. */
function* reachable(layer: HTMLElement) {
  for (const stop of layer.querySelectorAll<HTMLElement>('[data-key-stop]')) {
    if (!stop.matches(':disabled') && stop.getClientRects().length) yield stop
  }
}

export function stopsIn(layer: HTMLElement): HTMLElement[] {
  return [...reachable(layer)]
}

/** Hand canvas focus to the first reachable control, including when a lazy page mounts after focus arrives. */
export function useLanding(root: RefObject<HTMLDivElement | null>, scroller: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const screen = root.current?.closest<HTMLElement>('[data-canvas-screen]')
    if (!screen) return
    const land = (event?: FocusEvent) => {
      if ((event ? event.target : document.activeElement) !== screen || !scroller.current) return
      const first = reachable(scroller.current).next().value
      first?.focus({ preventScroll: true })
    }
    land()
    screen.addEventListener('focus', land)
    return () => screen.removeEventListener('focus', land)
  }, [root, scroller])
}
