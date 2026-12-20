import { MAIN_CANVAS, type CanvasState } from '#shared/protocol/canvas.ts'
import type { CanvasAction, CanvasClaim, CanvasRequest } from '../protocol.ts'

const MAX_FINISH_CHARS = 31_000

/** Visible, mounted `CanvasNavigation` entries right now (reference-counted per owner + revision). */
const visibleEntries = new Map<string, Map<number, number>>()
const visibleListeners = new Set<() => void>()

function notifyVisibleListeners(): void {
  for (const listener of [...visibleListeners]) listener()
}

export function subscribeVisibleCanvas(listener: () => void): () => void {
  visibleListeners.add(listener)
  return () => { visibleListeners.delete(listener) }
}

export function registerVisibleCanvas(owner: string, revision = 0): () => void {
  let byRev = visibleEntries.get(owner)
  if (!byRev) {
    byRev = new Map()
    visibleEntries.set(owner, byRev)
  }
  byRev.set(revision, (byRev.get(revision) ?? 0) + 1)
  notifyVisibleListeners()
  let released = false
  return () => {
    if (released) return
    released = true
    const map = visibleEntries.get(owner)
    if (!map) return
    const left = (map.get(revision) ?? 1) - 1
    if (left <= 0) map.delete(revision)
    else map.set(revision, left)
    if (map.size === 0) visibleEntries.delete(owner)
    notifyVisibleListeners()
  }
}

export function isVisibleCanvasMounted(owner: string, revision?: number): boolean {
  const byRev = visibleEntries.get(owner)
  if (!byRev) return false
  if (revision === undefined) return byRev.size > 0
  return (byRev.get(revision) ?? 0) > 0
}

/** Keeps a batch JSON payload well within the 32 KB command limit without breaking JSON syntax. */
export function packBatchResults(results: { do: string; ok: boolean; text: string }[]): string {
  const full = JSON.stringify(results)
  if (full.length <= MAX_FINISH_CHARS) return full
  const room = Math.max(512, Math.floor((MAX_FINISH_CHARS - 256) / Math.max(1, results.length)))
  const trimmed = results.map((item, idx) => {
    const cap = idx === results.length - 1 ? Math.max(room, 16_000) : Math.min(room, 1_500)
    return item.text.length > cap ? { ...item, text: `${item.text.slice(0, cap)}…` } : item
  })
  const packed = JSON.stringify(trimmed)
  if (packed.length <= MAX_FINISH_CHARS) return packed
  const last = results.at(-1)
  return JSON.stringify(last ? [{ ...last, text: last.text.slice(0, MAX_FINISH_CHARS - 200) }] : [])
}

/** Whether a foreground error means the native window/canvas became hidden or unfocused before acting. */
export function isVisibilityFallbackError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /That canvas is no longer visible\.|The visible canvas changed\./i.test(text)
}

/** Whether a claimed action/batch requires an on-screen foreground canvas (Touch ID or interactive macOS file picker). */
export function requiresForegroundCanvas(claimed: CanvasClaim): boolean {
  const list: readonly CanvasAction[] = Array.isArray(claimed) ? claimed : [claimed]
  return list.some(action => action.do === 'signin' || (action.do === 'upload' && !(action.files && action.files.length > 0)))
}

/** User-facing refusal when a foreground-only action (`signin` / picker-only `upload`) cannot run in a background webview. */
export function foregroundOnlyError(claimed: CanvasClaim): string {
  const list: readonly CanvasAction[] = Array.isArray(claimed) ? claimed : [claimed]
  if (list.some(action => action.do === 'signin')) {
    return '1Password sign-in requires the visible canvas on screen.'
  }
  return 'File upload without paths requires the visible canvas on screen; pass `files` to attach files in the background.'
}

export interface HostCanvasSnapshot {
  canvas: CanvasState | null
  canvases: Record<string, CanvasState> | null
}

/** Extracts the host's authoritative open page URL + revision for `owner`, independent of which screen is visible. */
export function hostPageOf(host: HostCanvasSnapshot, owner: string): { url: string; revision: number } | null {
  const state = owner === MAIN_CANVAS ? host.canvas : host.canvases?.[owner]
  if (!state?.open || state.kind === 'drawing' || !state.url) return null
  return { url: state.url, revision: state.revision ?? 0 }
}

/**
 * Resolves the page URL for background execution. Prefers the host-verified URL carried on the request
 * (surviving the host's 60 ms `Canvases` fs.watch debounce after `open`) while rejecting requests whose
 * revision has already been superseded or closed in `host`.
 */
export function resolveBackgroundCanvasUrl(host: HostCanvasSnapshot, request: Pick<CanvasRequest, 'owner' | 'revision' | 'url'>): string | null {
  const page = hostPageOf(host, request.owner)
  if (request.url) {
    if (page && page.revision > request.revision) return null
    const raw = request.owner === MAIN_CANVAS ? host.canvas : host.canvases?.[request.owner]
    if (raw && (!raw.open || raw.kind === 'drawing') && (raw.revision ?? 0) >= request.revision) return null
    return request.url
  }
  if (!page || page.revision !== request.revision) return null
  return page.url
}

export type CanvasRoute = 'foreground' | 'defer' | 'background'

/**
 * Pure routing decision matching `_specs/tla/canvas/BackgroundCanvasRouting.tla`:
 * - `'foreground'`: a visible `CanvasNavigation` for the exact revision is mounted while the window is visible and focused.
 * - `'defer'`: the user is viewing `owner`'s canvas screen while its pane mounts/catches up, or the window is visible but unfocused
 *   (wait briefly so foreground can claim first; if it doesn't, background claims atomically).
 * - `'background'`: the user is on another chat/screen, or the window is hidden/minimized/occluded -> claim in background immediately.
 */
export function decideCanvasRoute(input: {
  owner: string
  mountedVisible: boolean
  showingOwner: string | null
  documentVisible: boolean
  documentFocused?: boolean
}): CanvasRoute {
  if (!input.documentVisible) return 'background'
  if (input.mountedVisible) {
    return input.documentFocused === false ? 'defer' : 'foreground'
  }
  if (input.showingOwner === input.owner) return 'defer'
  return 'background'
}
