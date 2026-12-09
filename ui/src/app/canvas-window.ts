import { canvasKey, isOpen, showingCanvas } from '@/features/canvas-panel/rules.ts'
import { canvasNow } from '@/features/canvas-panel/controls.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { resolveAgentOpenTarget } from './agent-open-target.ts'
import { useGrids } from './grid-store.ts'
import { gridOf } from './grids.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'
import { useCanvasBoards } from '@/features/canvas-panel/store.ts'

const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null
}
const safe = (o: UiDriveObservation) => o.visible && o.canvasWindowClear && !o.surface && !o.overlayStack?.length && (!o.overlay || o.overlay === 'native-browser')
/** Focus only the shell-owned region for the exact content currently mounted in this window. */
export function openMountedCanvas(id: string, before: UiDriveObservation, page: Document, usable: (node: HTMLElement) => boolean, mayAct: () => boolean) {
  if (!/^(?:main|durable:[0-9a-f]{8})$/.test(id) || !safe(before) || !mayAct() || !page.hasFocus()) return
  const host = source(), view = useView.getState()
  if (!host || view.previewFrom || view.previewReturn) return
  const owner = id === 'main' ? id : id.slice(8)
  const target = id === 'main' ? null : resolveAgentOpenTarget(host.snapshot, id)
  const agent = target?.screen === 'agent' ? target.id : null
  if (id !== 'main' && (!agent || gridOf(useGrids.getState().grids, agent))) return
  const content = owner === 'main' ? host.canvas : host.canvases?.[owner]
  const key = canvasKey(content)
  if (!isOpen(content) || canvasKey(canvasNow(owner)) !== key || useCanvasBoards.getState().dev && owner === 'main') return
  const route = agent ? `agent:${agent}` : 'canvas'
  // A different native surface is not permission to route over it.
  if (before.overlay === 'native-browser' && (before.routeKey !== route || content.kind === 'drawing')) return
  if (!mayAct()) return
  if (before.routeKey !== route) {
    if (agent) view.openAgentCanvas(agent)
    else view.openCanvasPlace()
  }
  let focused: HTMLElement | undefined
  return (observed: UiDriveObservation): 'waiting' | 'unavailable' | 'selected' => {
    const current = source(), now = useView.getState()
    if (!mayAct() || !safe(observed) || !page.hasFocus() || !current || current.epoch !== host.epoch || current.home !== host.home || current.owner !== host.owner ||
        (agent ? resolveAgentOpenTarget(current.snapshot, id)?.id !== agent || now.screen !== 'agent' || now.openAgent !== agent || gridOf(useGrids.getState().grids, agent) : now.screen !== 'canvas') ||
        canvasKey(owner === 'main' ? current.canvas : current.canvases?.[owner]) !== key || canvasKey(canvasNow(owner)) !== key || showingCanvas(now, canvasNow)?.owner !== owner) return 'unavailable'
    if (observed.routeKey !== route || !observed.owner) return 'waiting'
    const contentRoot = observed.owner as HTMLElement
    const section = contentRoot.closest<HTMLElement>('[data-canvas-screen]')
    const room = section?.closest<HTMLElement>('[data-canvas-surface]')
    if (!section || !room || !usable(section) || section.dataset.canvasScreen !== route || contentRoot.ownerDocument !== page) return 'waiting'
    const candidates = [...room.querySelectorAll<HTMLElement>('[data-canvas-board]')].filter(node => node.dataset.canvasBoard === owner && usable(node))
    const board = candidates.length === 1 ? candidates[0] : undefined
    if (!board || board.dataset.canvasContent !== key || board.dataset.canvasKind !== (content.kind ?? 'page') || (agent ? section.contains(board) : !contentRoot.contains(board))) return 'waiting'
    const bounds = board.getBoundingClientRect(), area = room.getBoundingClientRect(), rect = section.getBoundingClientRect()
    // A sliding or covered pane cannot attest the destination. The durable split is a sibling of its conversation.
    if (bounds.width <= 0 || bounds.height <= 0 || bounds.left < area.left - 1 || bounds.top < area.top - 1 || bounds.right > area.right + 1 || bounds.bottom > area.bottom + 1 || (agent && bounds.left < rect.right - 1)) return 'waiting'
    if (observed.overlay === 'native-browser') {
      const native = [...page.querySelectorAll<HTMLElement>('[data-canvas-browser-area]')]
      if (content.kind === 'drawing' || native.length !== 1 || !usable(native[0]!) || !board.contains(native[0]!)) return 'unavailable'
    }
    // Geometry and native reachability checks are synchronous; check the wire deadline at the effect boundary.
    if (focused && focused !== board || !mayAct()) return 'unavailable'
    if (!focused) { board.focus({ preventScroll: true }); focused = board }
    return source()?.owner === host.owner && source()?.epoch === host.epoch && canvasKey(canvasNow(owner)) === key && page.activeElement === board && usable(board) && board.dataset.canvasContent === key && mayAct() ? 'selected' : 'unavailable'
  }
}
