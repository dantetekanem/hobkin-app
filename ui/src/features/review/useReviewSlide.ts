import { useLayoutEffect, useRef, type RefObject } from 'react'
import { dur, ease } from '@/lib/motion.ts'
import type { SessionStore } from './state/session.ts'

type Slide = Pick<Animation, 'cancel'> & { effect?: Pick<AnimationEffect, 'getComputedTiming'> | null }
type Surface = { animate(frames: Keyframe[], timing: KeyframeAnimationOptions): Slide }
const timing = { duration: dur.fast * 1000, easing: `cubic-bezier(${ease.out.join(',')})` }

/**
 * Slide the new contents, not a second copy of the old controls. Keep the hook on the
 * stable owner, whose ref can point at a fresh page. Each commit supersedes its predecessor
 * before paint. Individual translate leaves a sheet's own transform and scroll intact.
 */
export function useReviewSlide(ref: RefObject<Surface | null>, identity: string | number | null, position: number, reduced: boolean) {
  const previous = useRef({ identity, position })
  const remaining = useRef<{ x: number; y: number; dim: number } | null>(null)
  useLayoutEffect(() => {
    const from = previous.current
    const carried = remaining.current
    remaining.current = null
    previous.current = { identity, position }
    if (reduced || identity === null || identity === from.identity || !ref.current?.animate) return
    const direction = Math.sign(position - from.position)
    const { x, y, dim } = carried ?? { x: direction * 12, y: direction ? 0 : 5, dim: 0.35 }
    const slide = ref.current.animate([
      { translate: `${x}px ${y}px`, opacity: 1 - dim },
      { translate: '0px 0px', opacity: 1 },
    ], timing)
    return () => {
      // Carry the sampled, eased offset across rapid swaps, even across keyed
      // pages. This reads animation timing, never geometry or computed styles.
      const p = slide.effect?.getComputedTiming().progress
      if (p != null && p > 0 && p < 1) {
        remaining.current = { x: x * (1 - p), y: y * (1 - p), dim: dim * (1 - p) }
      }
      slide.cancel()
    }
  }, [identity, position, reduced, ref])
}

/** Still substitutes a short fade for travel. Don't subscribe the whole stage
 * to every arrow press or force a layout to restart a CSS animation. */
export function useGraphCut(graph: RefObject<Surface | null>, session: SessionStore, reduced: boolean) {
  useLayoutEffect(() => {
    if (!reduced) return
    let fade: Pick<Animation, 'cancel'> | undefined
    const stop = session.subscribe((now, before) => {
      if (now.move.key === before.move.key) return
      fade?.cancel()
      fade = graph.current?.animate?.([{ opacity: 0.55 }, { opacity: 1 }], { duration: dur.fast * 1000 })
    })
    return () => {
      stop()
      fade?.cancel()
    }
  }, [graph, session, reduced])
}
