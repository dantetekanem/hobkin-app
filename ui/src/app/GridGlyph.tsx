import { cn } from '@/lib/utils.ts'
import { paneRects, type Grid } from './grids.ts'

/** The glyph's box, in pixels: a screen's shape, small. */
const WIDTH = 15
const HEIGHT = 11
const GAP = 1.5

/**
 * Agents sharing the screen drawn small (`091-agents-in-a-grid`): a box for each page, where it stands on the screen,
 * the one for `lit` filled. The menu's item for a grid and the agents list mark them with it.
 */
export function GridGlyph({ grid, lit = null, className }: { grid: Grid; lit?: string | null; className?: string }) {
  const rects = paneRects({ left: 0, top: 0, width: WIDTH, height: HEIGHT }, grid, GAP)
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} className={cn('shrink-0', className)}>
      {[...rects].map(([agent, rect]) => (
        <rect
          key={agent}
          x={rect.left}
          y={rect.top}
          width={rect.width}
          height={rect.height}
          rx={1.25}
          fill="currentColor"
          fillOpacity={lit === null ? 0.6 : agent === lit ? 1 : 0.3}
        />
      ))}
    </svg>
  )
}
