/**
 * What the browser integration says to the window, and what its commands answer. Coordinates direct control
 * of each conversation's native Canvas browser.
 */

export interface CanvasRequest { id: string; owner: string; revision: number; url?: string }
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

/** Lease ids are routing handles, never the private credential carried by a routine's CLI. */
export interface RoutineRequest { lease: string; id: string }
export type RoutineAction =
  | { do: 'open'; url: string }
  | { do: 'close' | 'handoff' | 'screenshot' }
  | { do: 'click'; on: string }
  | Extract<CanvasAction, { do: 'read' | 'scroll' | 'select' }>
export interface RoutineClaim { origins: readonly string[]; step: RoutineAction }
export interface RoutineResult { text: string; handedOff: boolean }

/** What the window is told. Nothing secret. */
export interface BrowserState {
  routine?: { lease: string; id?: string }[]
  navigation?: CanvasRequest[]
  controlling?: CanvasControl[]
}

export interface BrowserResults {
  'browser.routine.claim': RoutineClaim | null
  'browser.routine.finish': null
  'browser.canvas.claim': CanvasClaim | null
  'browser.canvas.finish': null
  'browser.canvas.release': null
}
