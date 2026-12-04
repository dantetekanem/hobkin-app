import { createContext, useContext, type PointerEvent } from 'react'

/**
 * A page of agents sharing the screen (`091-agents-in-a-grid`), as its header and talk box need it: where the header
 * starts, how much room the page has, the face that moves it and Separate. Null on a page alone, which draws as it
 * always has.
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
}

export const PaneContext = createContext<PaneInfo | null>(null)

/** This page as a page sharing the screen, or null on a page alone. */
export const usePane = (): PaneInfo | null => useContext(PaneContext)
