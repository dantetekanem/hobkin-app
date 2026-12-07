/**
 * What the browser integration says to the window, and what its commands answer. Coordinates direct control
 * of each conversation's native Canvas browser.
 */

export interface CanvasRequest { id: string; owner: string; revision: number }
export interface CanvasControl { owner: string; label: string; live: boolean; since: number }
export type MouseButton = 'left' | 'right' | 'middle'
export type CanvasAction =
  | { do: 'read'; what?: 'elements' | 'text' | 'all'; within?: string }
  | { do: 'back' | 'forward' | 'reload' | 'console' }
  | { do: 'click'; on?: string; x?: number; y?: number; button?: MouseButton; clicks?: number; modifiers?: string[] }
  | { do: 'dblclick' | 'rightclick'; on?: string; x?: number; y?: number; modifiers?: string[] }
  | { do: 'hover'; on?: string; x?: number; y?: number }
  | { do: 'upload'; on: string }
  | { do: 'fill'; on: string; text: string }
  | { do: 'type'; on?: string; text: string }
  | { do: 'press'; key: string; repeat?: number; delayMs?: number; holdMs?: number }
  | { do: 'select'; on: string; option: string }
  | { do: 'scroll'; by?: number; dx?: number; to?: string; x?: number; y?: number }
  | { do: 'drag'; on?: string; to?: string; x?: number; y?: number; toX?: number; toY?: number }
  | { do: 'wait'; on?: string; text?: string; url?: string; ms?: number }
  | { do: 'screenshot'; annotate?: boolean }
  | { do: 'signin'; item?: string; submit?: boolean }

export type CanvasClaim = CanvasAction | CanvasAction[]

/** What the window is told. Nothing secret. */
export interface BrowserState {
  navigation?: CanvasRequest[]
  controlling?: CanvasControl[]
}

export interface BrowserResults {
  'browser.canvas.claim': CanvasClaim | null
  'browser.canvas.finish': null
  'browser.canvas.release': null
}
