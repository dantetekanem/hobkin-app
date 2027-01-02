import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { HostAddress } from './host/connection.ts'

/**
 * The Mac shell's own commands for the window (src-tauri/src/notices.rs, browser.rs and backdrop.rs): notifications,
 * the canvas's browser, and what is behind the page. In a browser tab there are none, and neither are there in a Mac
 * window whose shell was built before them: `shell()` then answers null for each, and the window goes on exactly as
 * it does without them. What uses them takes these shapes, so tests hand it fakes.
 */

/** What the Mac allows Hobkin: asked and allowed, refused, not asked yet, or unknown. */
export type ShellPermission = 'granted' | 'denied' | 'prompt' | 'unknown'

export type NativeFocusAction = 'still-on-task' | 'snooze' | 'end'

export interface NoticeShell {
  /** With `ask`, the Mac's own prompt shows when Hobkin has not asked before. */
  permission(ask: boolean): Promise<ShellPermission>
  /** `key` comes back with a click, and nothing else of the notification does. */
  send(notice: { key: string; title: string; body: string; chime?: boolean; focusCheck?: boolean }): Promise<void>
  /** A click on one of Hobkin's notifications, once the shell has brought the window to the front. */
  onOpen(open: (key: string, action?: NativeFocusAction) => void): Promise<() => void>
}

/** Where the page area is, in the window's own points from its top left. */
export interface BrowserArea {
  x: number
  y: number
  width: number
  height: number
}

/** What the browser shows now. */
export interface BrowserShown {
  /** Native mount that produced the event, when supported by the shell. */
  scope?: string
  url: string
  title: string
  loading: boolean
  back: boolean
  forward: boolean
}

/** A key the shell saw while the page had the keyboard. It tells the window without taking the key from the page. */
export interface BrowserKey {
  key: string
}

/**
 * Comment pressed on the menu the shell draws over words selected in the page (_specs/097-canvas-selection-comments):
 * the words, and the address the page was on.
 */
export interface BrowserComment {
  text: string
  url: string
}

/** Non-secret metadata for a 1Password login matching the Canvas page's domain. */
export interface OnePasswordCandidate {
  id: string
  title: string
  username: string
  vault: string
  url: string
}

export interface BrowserShell {
  /** Commands already enter the shared native queue synchronously, in call order. */
  queuesCommands?: boolean
  /** Opens the page over the area, or takes the open browser there. */
  open(url: string, area: BrowserArea, scope?: string, session?: string): Promise<void>
  /** Hide and detach the live page without destroying its history or document. */
  park?(session: string): Promise<void>
  /** Moves it over the area, or hides it with null. */
  place(area: BrowserArea | null): Promise<void>
  navigate(url: string): Promise<void>
  back(): Promise<void>
  forward(): Promise<void>
  reload(): Promise<void>
  close(session?: string): Promise<void>
  shown(): Promise<BrowserShown | null>
  onShown(listener: (shown: BrowserShown) => void): Promise<() => void>
  /** Escape pressed in the page (_specs/040-canvas-board A14). A shell from before it never sends one. */
  onKey(listener: (key: BrowserKey) => void): Promise<() => void>
  /** Comment on words selected in the page (097-canvas-selection-comments). A shell from before it never sends one. */
  onComment?(listener: (comment: BrowserComment) => void): Promise<() => void>
  /** Lists matching 1Password logins for the visible canvas URL (Touch ID via op CLI; non-secret metadata only). */
  listOnePassword?(scope: string): Promise<OnePasswordCandidate[]>
  /** Fills a matching 1Password login straight into the visible canvas page without exposing secrets. */
  fillOnePassword?(scope: string, item?: string, submit?: boolean): Promise<string>
  /** Clears Hobkin's in-page pointer cursor and top-edge glow when control ends. */
  clearVisual?(scope: string): Promise<void>
  /** Adjusts or reads native WKWebView page zoom (0.25–3.0). */
  zoom?(action?: 'in' | 'out' | 'reset' | 'status', level?: number): Promise<number>
  /** Finds and highlights text inside the active Canvas page. */
  find?(options: { text?: string; backwards?: boolean; caseSensitive?: boolean; clear?: boolean }): Promise<{ found: boolean; count: number; snippet?: string }>
}

/** The page's background opacity and color. */
export interface Backdrop {
  /** From 0 to 1. At 1 the window is opaque in `color`. */
  opacity: number
  /** Red, green and blue, from 0 to 255. */
  color: [number, number, number]
}

export interface BackdropShell {
  set(backdrop: Backdrop): Promise<void>
}

export interface Shell {
  notices: NoticeShell | null
  browser: BrowserShell | null
  /** Older shells without this command keep their initial window background. */
  backdrop: BackdropShell | null
}

const NONE: Shell = { notices: null, browser: null, backdrop: null }
const MAIN = 'main'

export const inMacWindow = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

const notices: NoticeShell = {
  permission: (ask) => invoke<ShellPermission>('notice_permission', { ask }),
  send: notice => invoke<void>('notice_send', notice),
  onOpen: (open) => listen<string | { key: string; action: NativeFocusAction }>('notice:open', ({ payload }) => {
    if (typeof payload === 'string') open(payload)
    else if (payload && typeof payload.key === 'string' && ['still-on-task', 'snooze', 'end'].includes(payload.action)) open(payload.key, payload.action)
  }),
}

const backdrop: BackdropShell = {
  // An already-running 0.7.x shell defaults to 20 if omitted. New shells ignore the extra field.
  set: ({ opacity, color }) => invoke<void>('window_backdrop', { opacity, color, blur: 0 }),
}

/** The browser's commands go one after another, so a close always lands before the next open. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const turn = queue.then(() => invoke<T>(command, args))
  queue = turn.catch(() => {})
  return turn
}

/** Resolves once any pending open/navigate/place calls on the native browser view have completed. */
export function flushBrowserQueue(): Promise<void> {
  return queue.then(() => {}, () => {})
}

const browser: BrowserShell = {
  queuesCommands: true,
  open: (url, area, scope, session) => inTurn('browser_open', { url, area, scope, session }),
  place: (area) => inTurn('browser_place', { area }),
  navigate: (url) => inTurn('browser_navigate', { url }),
  back: () => inTurn('browser_back'),
  forward: () => inTurn('browser_forward'),
  reload: () => inTurn('browser_reload'),
  close: (session) => inTurn('browser_close', { session }),
  shown: () => inTurn('browser_shown'),
  onShown: (listener) => listen<BrowserShown>('canvas-browser:state', ({ payload }) => listener(payload)),
  onKey: (listener) => listen<BrowserKey>('canvas-browser:key', ({ payload }) => {
    if (typeof payload?.key === 'string') listener(payload)
  }),
  onComment: (listener) => listen<BrowserComment>('canvas-browser:comment', ({ payload }) => {
    if (typeof payload?.text === 'string' && typeof payload.url === 'string') listener({ text: payload.text, url: payload.url })
  }),
}

const browserWithOnePassword: BrowserShell = {
  ...browser,
  // Runs outside `inTurn` so waiting for Touch ID never blocks window resizing or hiding the native view.
  listOnePassword: (scope) => invoke<OnePasswordCandidate[]>('browser_onepassword_list', { scope }),
  fillOnePassword: (scope, item, submit) => invoke<string>('browser_onepassword_fill', { scope, item, submit }),
  clearVisual: (scope) => invoke<void>('browser_canvas_clear_visual', { scope }),
  zoom: (action, level) => invoke<number>('browser_zoom', { action, level }),
  find: ({ text, backwards, caseSensitive, clear }) =>
    invoke<{ found: boolean; count: number; snippet?: string }>('browser_find', {
      text,
      backwards,
      caseSensitive,
      clear,
    }),
}

let asked: Promise<Shell> | null = null

/** What this window's shell offers, asked once. A shell without the commands refuses the question, and offers nothing. */
export function shell(): Promise<Shell> {
  asked ??= inMacWindow()
    ? invoke<{ notices?: boolean; browser?: boolean; browserSessions?: boolean; backdrop?: boolean; onepassword?: boolean }>('shell_features').then(
        (has) => ({
          notices: has.notices === true ? notices : null,
          browser: has.browser === true ? {
            ...(has.onepassword === true ? browserWithOnePassword : browser),
            ...(has.browserSessions ? { park: (session: string) => inTurn<void>('browser_close', { session, park: true }) } : {}),
          } : null,
          backdrop: has.backdrop === true ? backdrop : null,
        }),
        () => NONE,
      )
    : Promise.resolve(NONE)
  return asked
}

/** Whether the window is in front: shown, not minimized, and the key window of the active app. */
export async function windowInFront(): Promise<boolean> {
  const page = () => document.visibilityState === 'visible' && document.hasFocus()
  if (!inMacWindow()) return page()
  try {
    // The window's own answer: a page in the canvas's browser can hold the keyboard while the window is in front.
    const [focused, visible, minimized] = await Promise.all(
      ['is_focused', 'is_visible', 'is_minimized'].map((command) => invoke<boolean>(`plugin:window|${command}`, { label: MAIN })),
    )
    return focused === true && visible === true && minimized !== true
  } catch {
    return page()
  }
}

/**
 * Where the shell's own host is, for a packaged window. The shell may hold this call for several seconds while the
 * host starts, and answers null when there is none yet. Any failure is also null, so the caller just asks again.
 */
export function shellHostAddress(): Promise<HostAddress | null> {
  return invoke<HostAddress | null>('host_address').then((address) => address ?? null, () => null)
}

/** The main window gets snapshots, never an archive URL or updater plugin access. */
export const updater = {
  status: () => invoke<unknown>('update_status'),
  check: () => invoke<unknown>('update_check'),
  choose: (version: string, revision: number, choice: 'update' | 'decline') =>
    invoke<unknown>('update_choose', { version, revision, choice }),
  restart: (version: string) => invoke<void>('update_restart', { version }),
  onChange: (listener: (payload: unknown) => void) => listen<unknown>('update-changed', ({ payload }) => listener(payload)),
}

/** Setup uses status-only commands until an explicit press. A bare process has no app identity. */
export const microphonePermission = () => invoke<ShellPermission | null>('microphone_permission')

/** CoreGraphics can say whether access works, not whether a prior request was refused. */
export const screenPermission = (ask: boolean) => invoke<{ granted: boolean; asked: boolean }>(
  ask ? 'screen_capture_request_permission' : 'screen_capture_permission',
)
