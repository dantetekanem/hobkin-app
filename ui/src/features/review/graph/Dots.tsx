import { useReactFlowStoreApi, useViewportStore } from '@xyflow/react'
import { useId, useLayoutEffect, useRef } from 'react'

/** A dot every `gap` points of the graph, `size` pixels wide on screen. */
const DOTS = { gap: 32, size: 1.6 }

/**
 * Barely visible dots under the graph, for depth: they move and spread with it, keep their size on screen, and fade as
 * the camera pulls back and they crowd together. Their color is a token of the review (`--rv-dot`), for both themes.
 */
export function Dots({ maxZoom }: { maxZoom: number }) {
  const { viewportStore } = useReactFlowStoreApi()
  const layer = useRef<SVGSVGElement>(null)
  const id = useId()
  const zoom = useViewportStore((state) => state.transform[2])
  const gap = DOTS.gap * zoom
  const opacity = Math.min(1, Math.max(0, (gap - 6) / 18))

  // React only redraws the tile when the zoom changes. Pan the entire layer like the
  // graph, including when React Flow moves it directly for a trackpad gesture.
  useLayoutEffect(() => {
    const svg = layer.current
    if (!svg) return
    const place = ({ transform: [x, y, z] }: ReturnType<typeof viewportStore.getState>) => {
      // Remainders have either sign: leave two tiles of bleed at the far edges.
      const gap = DOTS.gap * z
      svg.style.transform = `translate3d(${x % gap - gap}px, ${y % gap - gap}px, 0)`
    }
    place(viewportStore.getState())
    return viewportStore.subscribe(place)
  }, [viewportStore])

  const size = `calc(100% + ${2 * DOTS.gap * maxZoom}px)`
  return (
    <svg ref={layer} aria-hidden="true" className="react-flow__background" style={{ position: 'absolute', top: 0, left: 0, width: size, height: size, opacity }}>
      <pattern id={id} patternTransform={`translate(${-gap / 2},${-gap / 2})`} width={gap} height={gap} patternUnits="userSpaceOnUse">
        <circle cx={DOTS.size / 2} cy={DOTS.size / 2} r={DOTS.size / 2} fill="var(--rv-dot)" />
      </pattern>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  )
}
