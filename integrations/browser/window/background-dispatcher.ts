import { MAIN_CANVAS } from '#shared/protocol/canvas.ts'
import type { IntegrationCatalogEntry } from '#shared/protocol/messages.ts'
import { integrationRunning } from '@/integration/registry.ts'
import type {
  BrowserState,
  CanvasAction,
  CanvasClaim,
  CanvasRequest,
  RoutineAction,
  RoutineClaim,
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
  claimRoutine(key: { lease: string; id: string }): Promise<RoutineClaim | null>
  finishRoutine(key: { lease: string; id: string; text: string; handedOff: boolean; failed?: boolean }): Promise<unknown>
  runRoutineStep(args: { lease: string; origins: readonly string[]; step: RoutineAction }): Promise<RoutineResult>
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
  const inFlightRoutine = new Set<string>()
  const activeRoutineLeases = new Set<string>()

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

  function reconcileRoutine(seats: readonly { lease: string; id?: string }[]): void {
    const currentLeases = new Set(seats.map(seat => seat.lease))
    for (const lease of [...activeRoutineLeases]) {
      if (!currentLeases.has(lease)) {
        activeRoutineLeases.delete(lease)
        void deps.closeRoutine(lease).catch(() => {})
      }
    }

    for (const seat of seats) {
      activeRoutineLeases.add(seat.lease)
      if (!seat.id) continue
      const stepKey = `${seat.lease}:${seat.id}`
      if (inFlightRoutine.has(stepKey)) continue
      inFlightRoutine.add(stepKey)
      const request = { lease: seat.lease, id: seat.id }

      void (async () => {
        try {
          const claimed = await deps.claimRoutine(request)
          if (!claimed || stopped) return
          const outcome = await deps.runRoutineStep({
            lease: request.lease,
            origins: claimed.origins,
            step: claimed.step,
          })
          if (outcome.handedOff || claimed.step.do === 'close') {
            activeRoutineLeases.delete(request.lease)
          }
          await deps.finishRoutine({
            ...request,
            text: outcome.text.slice(0, 32_000),
            handedOff: outcome.handedOff,
          })
        } catch (error) {
          await deps.finishRoutine({
            ...request,
            text: String(error).slice(0, 1_000),
            failed: true,
            handedOff: false,
          }).catch(() => {})
        } finally {
          inFlightRoutine.delete(stepKey)
        }
      })()
    }
  }

  function reconcile(): void {
    if (stopped) return
    const host = deps.getHostState()
    const slice = browserSlice(host)
    const requests = slice.navigation ?? []
    reconcileCanvas(requests)
    reconcileClosedCanvases(host, new Set(requests.map(request => request.owner)))
    reconcileRoutine(slice.routine ?? [])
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
    },
  }
}
