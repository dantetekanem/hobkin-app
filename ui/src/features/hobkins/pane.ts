import { createContext, useContext, type PointerEvent } from 'react'

/**
 * A page of a pair (`090-agents-side-by-side`), as its header and talk box need it: where the header starts, how much
 * room the page has, the face that moves it and Separate. Null on a page alone, which draws as it always has.
 */
export interface PaneInfo {
  /** Where the header starts, in pixels from the page's top: under the floating menu for a page at the top. */
  headerTop: number
  /** Side by side, with about half the room: the header and the talk box keep their words short. */
  narrow: boolean
  /** Pointer down on the face starts moving the page to another side of the screen. */
  onHandleDown: (event: PointerEvent<HTMLElement>) => void
  /** Separate: the pair comes apart, back to the page open before it formed. */
  separate: () => void
  /** The name of the agent Separate goes back to. */
  backTo: string
}

export const PaneContext = createContext<PaneInfo | null>(null)

/** This page as a page of a pair, or null on a page alone. */
export const usePane = (): PaneInfo | null => useContext(PaneContext)
