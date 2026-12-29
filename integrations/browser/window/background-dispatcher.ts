import { MAIN_CANVAS } from '#shared/protocol/canvas.ts'
import type { IntegrationCatalogEntry } from '#shared/protocol/messages.ts'
import { integrationRunning } from '@/integration/registry.ts'
import type {
  BrowserState,
  CanvasAction,
  CanvasClaim,
  CanvasRequest,
  RoutineClaim,
  RoutineDispatch,
  RoutineReply,
  RoutineRequest,
  RoutineResult,
} from '../protocol.ts'
import {
  decideCanvasRoute,
  foregroundOnlyError,
  hostPageOf,
  packBatchResults,
  requiresForegroundCanvas,
  resolveBackgroundCanvasUrl,
  type HostCanvasSnapshot,
} from './visibility.ts'

/** Brief grace period when the target canvas screen is mounting/unfocused so a live foreground pane can claim first. */
export const FOREGROUND_DEFER_GRACE_MS = 450
/** Safety-net grace period even when foreground appears mounted and focused, rescuing any stalled/throttled pane. */
export const FOREGROUND_STALL_GRACE_MS = 1_200

export interface BackgroundDispatcherHostState extends HostCanvasSnapshot {
  integrationCatalog?: readonly IntegrationCatalogEntry[] | null
  slices: Record<string, unknown>
  link?: 'none' | 'connecting' | 'open' | 'lost'
  snapshotReady?: boolean
}

export interface BackgroundDispatcherDeps {
  getHostState(): BackgroundDispatcherHostState
  subscribeHost(listener: () => void): () => void
  subscribeVisibleCanvas(listener: () => void): () => void
  isVisibleCanvasMounted(owner: string, revision?: number): boolean
  showingOwner(): string | null
  isDocumentVisible(): boolean
  isDocumentFocused(): boolean
  subscribeWindowSignals?(listener: () => void): () => void
  claimCanvas(key: { id: string; owner: string }): Promise<CanvasClaim | null>
  finishCanvas(key: { id: string; owner: string; text: string; failed?: boolean }): Promise<unknown>
  runBackgroundAction(args: { owner: string; url: string; revision: number; action: CanvasAction }): Promise<string>
  runBackgroundBatch(args: {
    owner: string
    url: string
    revision: number
    actions: CanvasAction[]
  }): Promise<{ do: string; ok: boolean; text: string }[]>
  closeBackgroundCanvas(owner: string): Promise<unknown>
  holdWindowUpdates(): () => void
  claimRoutine(key: RoutineRequest): Promise<RoutineClaim | null>
  finishRoutine(key: RoutineReply): Promise<unknown>
  runRoutineStep(args: { lease: string; id: string; origins: readonly string[]; step: RoutineDispatch }): Promise<RoutineResult>
  closeRoutine(lease: string): Promise<unknown>
  deferGraceMs?: number
  foregroundGraceMs?: number
}

interface ScheduledTimer {
  timer: ReturnType<typeof setTimeout>
  delayMs: number
}

interface OpenedBackgroundOwner {
  revision: number
  sawHostPage: boolean
}

/**
 * Store-driven coordinator for background Canvas fallback and isolated unattended Routine browsers.
 *
 * Subscribes directly to `hostStore` (invoked synchronously inside `WebSocket.onmessage`) instead of
 * React `useEffect`, so background Canvas requests and 7:15 AM routine steps keep running immediately
 * even when macOS WebKit suspends React renders/paints while the main window is hidden (`Cmd+W`),
 * minimized, unfocused, or occluded.
 */
export function createBackgroundBrowserDispatcher(deps: BackgroundDispatcherDeps): { stop(): void } {
  const deferGraceMs = deps.deferGraceMs ?? FOREGROUND_DEFER_GRACE_MS
  const foregroundGraceMs = deps.foregroundGraceMs ?? FOREGROUND_STALL_GRACE_MS

  let stopped = false
  const inFlightCanvas = new Map<string, string>()
  const scheduledCanvas = new Map<string, ScheduledTimer>()
  const openedBackgroundOwners = new Map<string, OpenedBackgroundOwner>()
  let releaseRoutineHold: (() => void) | undefined
  const inFlightRoutine = new Set<string>()
  // Remember the last requested id until the lease disappears. Unrelated snapshots are not retry signals.
  const activeRoutineLeases = new Map<string, string | undefined>()
  const undelivered = new Map<string, RoutineReply>()

  function browserSlice(host: BackgroundDispatcherHostState): BrowserState {
    if (!integrationRunning(host.integrationCatalog, 'browser')) return {}
    return (host.slices.browser as BrowserState | undefined) ?? {}
  }

  function hasInFlightCanvasForOwner(owner: string): boolean {
    for (const activeOwner of inFlightCanvas.values()) {
      if (activeOwner === owner) return true
    }
    return false
  }

  function cancelScheduled(id: string): void {
    const existing = scheduledCanvas.get(id)
    if (!existing) return
    clearTimeout(existing.timer)
    scheduledCanvas.delete(id)
  }

  function reconcileClosedCanvases(host: BackgroundDispatcherHostState, pendingOwners: ReadonlySet<string>): void {
    for (const [owner, entry] of [...openedBackgroundOwners]) {
      const page = hostPageOf(host, owner)
      if (page && page.revision >= entry.revision) {
        entry.sawHostPage = true
        entry.revision = page.revision
        continue
      }
      if (pendingOwners.has(owner) || hasInFlightCanvasForOwner(owner)) continue
      const raw = owner === MAIN_CANVAS ? host.canvas : host.canvases?.[owner]
      const explicitlyClosed = Boolean(raw && (!raw.open || raw.kind === 'drawing') && (raw.revision ?? 0) >= entry.revision)
      if ((entry.sawHostPage && !page) || explicitlyClosed) {
        openedBackgroundOwners.delete(owner)
        void deps.closeBackgroundCanvas(owner).catch(() => {})
      }
    }
  }

  async function runCanvasRequest(request: CanvasRequest): Promise<void> {
    if (stopped || inFlightCanvas.has(request.id)) return
    cancelScheduled(request.id)
    inFlightCanvas.set(request.id, request.owner)
    const key = { id: request.id, owner: request.owner }
    try {
      const claimed = await deps.claimCanvas(key)
      if (!claimed || stopped) return
      if (requiresForegroundCanvas(claimed)) {
        await deps.finishCanvas({ ...key, failed: true, text: foregroundOnlyError(claimed) })
        return
      }
      const host = deps.getHostState()
      const url = resolveBackgroundCanvasUrl(host, request)
      if (!url) {
        await deps.finishCanvas({ ...key, failed: true, text: 'The canvas changed before this action.' })
        return
      }
      const prev = openedBackgroundOwners.get(request.owner)
      const hostPage = hostPageOf(host, request.owner)
      openedBackgroundOwners.set(request.owner, {
        revision: Math.max(prev?.revision ?? 0, request.revision),
        sawHostPage: Boolean(prev?.sawHostPage || (hostPage && hostPage.revision >= request.revision)),
      })
      if (Array.isArray(claimed)) {
        const results = await deps.runBackgroundBatch({
          owner: request.owner,
          url,
          revision: request.revision,
          actions: claimed,
        })
        await deps.finishCanvas({ ...key, text: packBatchResults(results) })
      } else {
        const text = await deps.runBackgroundAction({
          owner: request.owner,
          url,
          revision: request.revision,
          action: claimed,
        })
        await deps.finishCanvas({ ...key, text: text.slice(0, 32_000) })
      }
    } catch (error) {
      await deps.finishCanvas({ ...key, failed: true, text: String(error).slice(0, 1_000) }).catch(() => {})
    } finally {
      inFlightCanvas.delete(request.id)
      if (!stopped) {
        const latestHost = deps.getHostState()
        const pendingOwners = new Set((browserSlice(latestHost).navigation ?? []).map(item => item.owner))
        reconcileClosedCanvases(latestHost, pendingOwners)
      }
    }
  }

  function scheduleCanvasFallback(request: CanvasRequest, delayMs: number): void {
    const existing = scheduledCanvas.get(request.id)
    if (existing && existing.delayMs <= delayMs) return
    if (existing) cancelScheduled(request.id)
    const timer = setTimeout(() => {
      scheduledCanvas.delete(request.id)
      if (stopped) return
      const latest = (browserSlice(deps.getHostState()).navigation ?? []).find(item => item.id === request.id)
      if (!latest) return
      // Host claim is atomic: if a live foreground pane already claimed this id, claimCanvas returns null.
      void runCanvasRequest(latest)
    }, delayMs)
    scheduledCanvas.set(request.id, { timer, delayMs })
  }

  function reconcileCanvas(requests: readonly CanvasRequest[]): void {
    const pendingIds = new Set(requests.map(request => request.id))
    for (const id of [...scheduledCanvas.keys()]) {
      if (!pendingIds.has(id)) cancelScheduled(id)
    }

    const showing = deps.showingOwner()
    const visible = deps.isDocumentVisible()
    const focused = deps.isDocumentFocused()

    for (const request of requests) {
      if (inFlightCanvas.has(request.id)) continue
      const route = decideCanvasRoute({
        owner: request.owner,
        mountedVisible: deps.isVisibleCanvasMounted(request.owner, request.revision),
        showingOwner: showing,
        documentVisible: visible,
        documentFocused: focused,
      })
      if (route === 'background') {
        void runCanvasRequest(request)
        continue
      }
      scheduleCanvasFallback(request, route === 'defer' ? deferGraceMs : foregroundGraceMs)
    }
  }

  // A reconnect keeps the previous snapshot on screen until the host sends a reset.
  function liveSeats() {
    const host = deps.getHostState()
    if ((host.link && host.link !== 'open') || host.snapshotReady === false) return
    return browserSlice(host).routine ?? []
  }

  async function executeRoutine(request: RoutineRequest, claim: RoutineClaim): Promise<RoutineReply> {
    try {
      const outcome = await deps.runRoutineStep({ ...request, ...claim })
      if (outcome.handedOff || claim.step.do === 'close') activeRoutineLeases.delete(request.lease)
      return { ...request, text: outcome.text.slice(0, 32_000), handedOff: outcome.handedOff }
    } catch (error) {
      const failure = { ...request, failed: true, handedOff: false }
      if (claim.step.do === 'click' && error && typeof error === 'object' &&
        'routineClick' in error && error.routineClick === 'stale' && !('routineTimeout' in error) &&
        'text' in error && typeof error.text === 'string') {
        return { ...failure, text: error.text.slice(0, 1_000), staleClick: true }
      }
      if (error && typeof error === 'object' && 'routineTimeout' in error && 'text' in error &&
        (error.routineTimeout === 'load' || error.routineTimeout === 'read') && typeof error.text === 'string') {
        return { ...failure, text: error.text.slice(0, 1_000), timeout: error.routineTimeout }
      }
      return { ...failure, text: String(error).slice(0, 1_000) }
    }
  }

  async function runRoutine(request: RoutineRequest) {
    const { lease, id } = request
    if (inFlightRoutine.has(lease)) return
    // A lost claim response must not lock out the next id. Serialize actual native calls,
    // not claims, and recheck the live snapshot after every asynchronous claim.
    let claimed: RoutineClaim | null = null
    if (!undelivered.has(lease)) {
      if (activeRoutineLeases.get(lease) === id) return
      activeRoutineLeases.set(lease, id)
      claimed = await deps.claimRoutine(request).catch(() => null)
      if (!claimed || stopped || activeRoutineLeases.get(lease) !== id || inFlightRoutine.has(lease)) return
      if (!liveSeats()?.some(s => s.lease === lease && s.id === id)) return
    }
    inFlightRoutine.add(lease)
    try {
      const reply = claimed ? await executeRoutine(request, claimed) : undelivered.get(lease)
      if (!reply) return
      // A lost finish acknowledgement is not a failed native operation. Keep only its original
      // receipt across a disconnect; the host checks the lease/id and honors late stops.
      if (stopped) return
      undelivered.delete(lease)
      if (!liveSeats()) undelivered.set(lease, reply)
      else {
        try {
          await deps.finishRoutine(reply)
        } catch {
          if (!liveSeats()) undelivered.set(lease, reply)
        }
      }
    } finally {
      inFlightRoutine.delete(lease)
      // A new id can arrive while the preceding native call or finish is still in flight.
      const next = liveSeats()?.find(s => s.lease === lease)
      if (!stopped && next?.id && next.id !== id) void runRoutine({ lease, id: next.id })
    }
  }

  function reconcileRoutine(): void {
    const seats = liveSeats()
    if (!seats) return
    // Reloading the main webview destroys every isolated page. Protect the whole lease,
    // including idle gaps, backoff and reconnect, not just the native call.
    if (seats.length && !releaseRoutineHold) {
      try {
        releaseRoutineHold = deps.holdWindowUpdates()
      } catch {
        // Replacement has already started. Leave the request unclaimed for the next window.
        return
      }
    }
    const currentLeases = new Set(seats.map(seat => seat.lease))
    for (const lease of undelivered.keys()) if (!currentLeases.has(lease)) undelivered.delete(lease)
    for (const lease of activeRoutineLeases.keys()) {
      if (!currentLeases.has(lease)) {
        activeRoutineLeases.delete(lease)
        void deps.closeRoutine(lease).catch(() => {})
      }
    }
    if (!seats.length && releaseRoutineHold) {
      releaseRoutineHold()
      releaseRoutineHold = undefined
    }
    for (const { lease, id } of seats) {
      if (!activeRoutineLeases.has(lease)) activeRoutineLeases.set(lease, undefined)
      const pending = undelivered.get(lease) ?? (id ? { lease, id } : undefined)
      if (pending) void runRoutine(pending)
    }
  }

  function reconcile(): void {
    if (stopped) return
    const host = deps.getHostState()
    const slice = browserSlice(host)
    const requests = slice.navigation ?? []
    reconcileCanvas(requests)
    reconcileClosedCanvases(host, new Set(requests.map(request => request.owner)))
    reconcileRoutine()
  }

  const unsubscribers = [
    deps.subscribeHost(reconcile),
    deps.subscribeVisibleCanvas(reconcile),
    deps.subscribeWindowSignals?.(reconcile),
  ].filter((fn): fn is () => void => typeof fn === 'function')

  reconcile()

  return {
    stop() {
      if (stopped) return
      stopped = true
      for (const unsubscribe of unsubscribers) unsubscribe()
      for (const { timer } of scheduledCanvas.values()) clearTimeout(timer)
      scheduledCanvas.clear()
      releaseRoutineHold?.()
    },
  }
}
