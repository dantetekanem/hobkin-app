import { createContext, useContext, type PointerEvent } from 'react'

/** How this grid pane relates to the split canvas/browser panel on the right, when it owns an open canvas. */
export interface PaneCanvasInfo {
  /** True when this agent's canvas is the one currently shown in the right split panel. */
  showing: boolean
  /** Whether the open canvas is a browser page or a drawing. */
  kind: 'page' | 'drawing'
  /** Focus the right panel (if already showing) or switch the split panel to this agent's canvas. */
  open: () => void
}

/**
 * A page of agents sharing the screen (`091-agents-in-a-grid`), as its header and talk box need it: where the header
 * starts, how much room the page has, the face that moves it, Separate, and whether it owns an open canvas. Null on a
 * page alone, which draws as it always has.
 */
export interface PaneInfo {
  /** Where the header starts, in pixels from the page's top: under the floating menu for a page at the top. */
  headerTop: number
  /** It shares the width with another page: the header and the talk box keep their words short. */
  narrow: boolean
  /** Pointer down on the face starts moving the page onto another. */
  onHandleDown: (event: PointerEvent<HTMLElement>) => void
  /** Separate: the page leaves the screen, and the others stay. */
  separate: () => void
  /** What Separate does, in words, for its title. */
  separateTitle: string
  /** Present when this agent has an open canvas while sharing the grid. */
  canvas?: PaneCanvasInfo | null
}

export const PaneContext = createContext<PaneInfo | null>(null)

/** This page as a page sharing the screen, or null on a page alone. */
export const usePane = (): PaneInfo | null => useContext(PaneContext)
