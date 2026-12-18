import type { ReactNode } from 'react'
import { briefPlacement, REVIEW_COVER } from './camera.ts'

/** Only the paper catches clicks. A reader can still pan the graph around it. */
export function BriefWindow({ label, left, right, room, verdict, panelHeight = 0, children }: {
  label: string
  left: number
  right: number
  room: number
  panelHeight?: number
  verdict?: string
  children: ReactNode
}) {
  const { width, inset } = briefPlacement(room, verdict != null)
  return (
    <div className="pointer-events-none absolute z-10 flex items-center justify-end" style={{ top: REVIEW_COVER.top, bottom: `calc(${panelHeight}px + max(${REVIEW_COVER.bottom}px, var(--rv-dock-height, 0px)))`, left, right: right + inset }}>
      <section aria-label={label} tabIndex={0} data-rv-reader="" data-rv-brief={verdict ? '' : undefined} data-verdict={verdict}
        className="rv-step rv-step-scroll rv-reader pointer-events-auto max-h-full max-w-full focus-visible:outline-ring"
        style={{ width }}>
        {children}
      </section>
    </div>
  )
}
