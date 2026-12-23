import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { SettingsCategoryId } from './settings-registry.ts'

interface ScrollSpyOptions {
  scrollerRef: RefObject<HTMLDivElement | null>
  visibleCategories: readonly SettingsCategoryId[]
  onActiveChange: (category: SettingsCategoryId) => void
}

/**
 * Tracks which Settings category block is currently at the top of the right-hand scroller,
 * with a short click-scroll lock so clicking a left tab never flickers through intermediate categories,
 * and a bottom-of-scroll fallback so scrolling to the very end always highlights the final category.
 */
export function useSettingsScrollSpy({ scrollerRef, visibleCategories, onActiveChange }: ScrollSpyOptions) {
  const lockUntil = useRef(0)
  const visibleRef = useRef(visibleCategories)
  visibleRef.current = visibleCategories
  const callbackRef = useRef(onActiveChange)
  callbackRef.current = onActiveChange

  const lockFor = useCallback((ms = 550) => {
    lockUntil.current = performance.now() + ms
  }, [])

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return

    let frame = 0
    const computeActive = () => {
      frame = 0
      const visible = visibleRef.current
      if (visible.length === 0) return
      if (performance.now() < lockUntil.current) return

      const scrollerRect = scroller.getBoundingClientRect()
      const nearBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 24
      if (nearBottom) {
        callbackRef.current(visible[visible.length - 1]!)
        return
      }

      const threshold = scrollerRect.top + 36
      let picked = visible[0]!
      for (const id of visible) {
        const node = scroller.querySelector<HTMLElement>(`[data-settings-category="${id}"]`)
        if (!node) continue
        const top = node.getBoundingClientRect().top
        if (top <= threshold) picked = id
        else break
      }
      callbackRef.current(picked)
    }

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(computeActive)
    }
    const onScrollEnd = () => {
      lockUntil.current = 0
      onScroll()
    }

    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('scrollend', onScrollEnd, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('scrollend', onScrollEnd)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [scrollerRef])

  return { lockFor }
}
