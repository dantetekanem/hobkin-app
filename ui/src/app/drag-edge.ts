import { create } from 'zustand'
import type { ScreenId } from './screens.ts'

/**
 * Where a screen's own controls along the top end, in canvas pixels from the canvas's left edge. The window's drag
 * strip starts there, so it takes no clicks over them. Zero when nothing on screen asks for it.
 */
export const useDragEdge = create<{ edge: number; set: (edge: number) => void }>()((set) => ({ edge: 0, set: (edge) => set({ edge }) }))

/** Only reserve the corner on pages with their own controls above the page gutter. */
export const dragRight = (screen: ScreenId): number =>
  screen === 'review' || screen === 'settings' || screen === 'agent' ? 320 : 0

/** Width of the review agent beside the graph, relative to the chat space it covers. */
export const reviewAgentWidth = (chatWidth: number): number => Math.round(chatWidth * 1.1)

/** In a review split, the panel's controls start after the agent rather than at the canvas origin. */
export const dragLeft = (shift: number, edge: number, besideReview = false): number =>
  besideReview ? reviewAgentWidth(shift) + edge : Math.max(shift, edge)
