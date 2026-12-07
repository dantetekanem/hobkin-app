/**
 * What the browser integration says to the window, and what its commands answer. The host part keeps a real Chrome
 * for each of hobkin's agents, driven through the agent-browser engine, and coordinates direct control of each
 * conversation's native Canvas browser; the window shows whether that engine is installed and which agents have a
 * browser open now.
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
  | { do: 'screenshot'; annotate?: boolean; full?: boolean }
  | { do: 'signin'; item?: string; submit?: boolean }

export type CanvasClaim = CanvasAction | CanvasAction[]

/** What the window is told. Nothing secret. */
export interface BrowserState {
  navigation?: CanvasRequest[]
  controlling?: CanvasControl[]
  engine: {
    /** unknown before the first look; missing; installing; ready; failed (the last install or look went wrong). */
    state: 'unknown' | 'missing' | 'installing' | 'ready' | 'failed'
    /** agent-browser's version once it is there, such as 0.45.0. */
    version: string | null
    /** Chrome for Testing's version once it is there. */
    chrome: string | null
    /** What the install is doing now, or why it failed, in plain words. Null otherwise. */
    note: string | null
  }
  /** The browsers open now, one per agent, newest use first. */
  sessions: BrowserSession[]
}

export interface BrowserSession {
  /** The agent as the host names it: #main, or a run's id. */
  agent: string
  /** Words for a person: "Main chat", "hobkin 1dd62269", or the run's id shortened. */
  label: string
  url: string | null
  title: string | null
  /** Epoch ms of its first and its latest call. */
  since: number
  lastAt: number
}

export interface BrowserResults {
  'browser.canvas.claim': CanvasClaim | null
  'browser.canvas.finish': null
  'browser.canvas.release': null
  'browser.status': BrowserState
  'browser.install': BrowserState
  'browser.close': { closed: number }
}
