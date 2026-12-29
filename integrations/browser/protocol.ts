/**
 * What the browser integration says to the window, and what its commands answer. Coordinates direct control
 * of each conversation's native Canvas browser.
 */

export interface CanvasRequest { id: string; owner: string; revision: number; url?: string }
export interface CanvasControl { owner: string; label: string; live: boolean; since: number }
export type MouseButton = 'left' | 'right' | 'middle'
export type DragPosition = 'center' | 'top' | 'bottom' | 'left' | 'right'
export type DragMode = 'auto' | 'native' | 'html5'
export type DialogActionKind = 'status' | 'accept' | 'dismiss'
export type ZoomActionKind = 'in' | 'out' | 'reset' | 'status'
export type FindDirection = 'next' | 'prev'
export type PagesActionKind = 'list' | 'focus' | 'close'

export type CanvasAction =
  | { do: 'read'; what?: 'elements' | 'text' | 'all'; within?: string }
  | { do: 'back' | 'forward' | 'reload' | 'console' }
  | { do: 'click'; on?: string; x?: number; y?: number; button?: MouseButton; clicks?: number; modifiers?: string[] }
  | { do: 'dblclick' | 'rightclick'; on?: string; x?: number; y?: number; modifiers?: string[] }
  | { do: 'hover'; on?: string; x?: number; y?: number }
  | { do: 'upload'; on?: string; files?: string[]; directory?: boolean }
  | { do: 'drop'; on?: string; x?: number; y?: number; files: string[]; directory?: boolean }
  | { do: 'paste'; on?: string; text?: string; files?: string[] }
  | { do: 'check' | 'uncheck'; on: string }
  | { do: 'fill'; on: string; text: string }
  | { do: 'type'; on?: string; text: string }
  | { do: 'press'; key: string; repeat?: number; delayMs?: number; holdMs?: number }
  | { do: 'select'; on: string; option?: string; options?: string[] }
  | { do: 'scroll'; by?: number; dx?: number; to?: string; x?: number; y?: number }
  | {
      do: 'drag'
      on?: string
      to?: string
      x?: number
      y?: number
      toX?: number
      toY?: number
      dx?: number
      dy?: number
      position?: DragPosition
      dragSteps?: number
      mode?: DragMode
    }
  | { do: 'wait'; on?: string; text?: string; url?: string; ms?: number }
  | { do: 'screenshot'; annotate?: boolean; full?: boolean; on?: string }
  | { do: 'pdf'; path?: string }
  | { do: 'dialog'; action?: DialogActionKind; text?: string }
  | { do: 'downloads'; wait?: boolean; timeoutMs?: number }
  | { do: 'zoom'; action?: ZoomActionKind; level?: number }
  | { do: 'find'; text?: string; direction?: FindDirection; caseSensitive?: boolean; clear?: boolean }
  | { do: 'pages'; action?: PagesActionKind; id?: string }
  | { do: 'signin'; item?: string; submit?: boolean }

export type CanvasClaim = CanvasAction | CanvasAction[]

/** Lease ids are routing handles, never the private credential carried by a routine's CLI. */
export interface RoutineRequest { lease: string; id: string }
export type RoutineAction =
  | { do: 'open'; url: string }
  | { do: 'close' | 'handoff' | 'screenshot' }
  | { do: 'click'; on: string }
  | { do: 'select'; on: string; option: string }
  | Extract<CanvasAction, { do: 'read' | 'scroll' }>
/** Only the host can request a receipt check. This never opens, reloads or replaces a window. */
export type RoutineDispatch = RoutineAction | { do: 'confirmopen'; id: string; url: string }
export interface RoutineClaim { origins: readonly string[]; step: RoutineDispatch }
export interface RoutineResult { text: string; handedOff: boolean }
export interface RoutineReply extends RoutineRequest, RoutineResult {
  failed?: boolean
  timeout?: 'load' | 'read'
  staleClick?: true
}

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
