import { inspectBrowserChrome } from '@/features/canvas-panel/browser-chrome.ts'
import type { BrowserChromeAction } from '../../../packages/hobkin/src/cli/browser-chrome-contract.mjs'
import { inspectCanvasToolbar } from '@/features/canvas-panel/toolbar.tsx'
import type { CanvasToolbarAction } from '../../../packages/hobkin/src/cli/canvas-window-contract.mjs'
import { canvasKey, isOpen, showingCanvas } from '@/features/canvas-panel/rules.ts'
import { canvasNow, splitViewNow } from '@/features/canvas-panel/controls.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { resolveAgentOpenTarget } from './agent-open-target.ts'
import { useGrids } from './grid-store.ts'
import { gridOf, inGrid } from './grids.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'
import { useCanvasBoards } from '@/features/canvas-panel/store.ts'

const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null
}
const safe = (o: UiDriveObservation) => o.visible && o.canvasWindowClear && !o.surface && !o.overlayStack?.length && (!o.overlay || o.overlay === 'native-browser')
const agentOnScreen = (screen: string, openAgent: string | null, agent: string) => {
  if (screen !== 'agent') return false
  if (openAgent === agent) return true
  const grid = gridOf(useGrids.getState().grids, openAgent)
  return grid !== null && inGrid(grid, agent)
}
/** Focus only the shell-owned region for the exact content currently mounted in this window. */
export function openMountedCanvas(id: string, before: UiDriveObservation, page: Document, usable: (node: HTMLElement) => boolean, mayAct: () => boolean, pane: 'conversation' | 'canvas' = 'canvas') {
  if (!/^(?:main|durable:[0-9a-f]{8})$/.test(id) || !safe(before) || !mayAct() || !page.hasFocus()) return
  const host = source(), view = useView.getState()
  if (!host || view.previewFrom || view.previewReturn) return
  const owner = id === 'main' ? id : id.slice(8)
  const target = id === 'main' ? null : resolveAgentOpenTarget(host.snapshot, id)
  const agent = target?.screen === 'agent' ? target.id : null
  if (id !== 'main' && !agent) return
  const content = owner === 'main' ? host.canvas : host.canvases?.[owner]
  const key = canvasKey(content)
  if (!isOpen(content) || canvasKey(canvasNow(owner)) !== key || useCanvasBoards.getState().dev && owner === 'main') return
  const alreadyShowingInGrid = agent !== null && agentOnScreen(view.screen, view.openAgent, agent) && showingCanvas(splitViewNow(), canvasNow)?.owner === owner
  const route = alreadyShowingInGrid && view.openAgent ? `agent:${view.openAgent}` : agent ? `agent:${agent}` : 'canvas'
  // A different native surface is not permission to route over it.
  if (before.overlay === 'native-browser' && (before.routeKey !== route || content.kind === 'drawing')) return
  if (!mayAct()) return
  if (before.routeKey !== route) {
    if (pane === 'conversation') return
    if (agent) {
      useCanvasBoards.getState().selectSplitOwner(owner)
      view.openAgentCanvas(agent)
    } else view.openCanvasPlace()
  }
  let focused: HTMLElement | undefined
  return (observed: UiDriveObservation): 'waiting' | 'unavailable' | 'selected' => {
    const matches = () => {
      const current = source(), now = useView.getState()
      return Boolean(current && current.epoch === host.epoch && current.home === host.home && current.owner === host.owner &&
        !now.previewFrom && !now.previewReturn && (agent ? resolveAgentOpenTarget(current.snapshot, id)?.id === agent && agentOnScreen(now.screen, now.openAgent, agent) : now.screen === 'canvas') &&
        canvasKey(owner === 'main' ? current.canvas : current.canvases?.[owner]) === key && canvasKey(canvasNow(owner)) === key && showingCanvas(splitViewNow(), canvasNow)?.owner === owner)
    }
    if (!mayAct() || !safe(observed) || !page.hasFocus() || !matches()) return 'unavailable'
    const currentView = useView.getState()
    const expectedRoute = agent ? `agent:${currentView.openAgent}` : 'canvas'
    if (observed.routeKey !== expectedRoute || !observed.owner) return 'waiting'
    const contentRoot = observed.owner as HTMLElement
    const section = contentRoot.closest<HTMLElement>('[data-canvas-screen]')
    const room = section?.closest<HTMLElement>('[data-canvas-surface]')
    if (!section || !room || !usable(section) || section.dataset.canvasScreen !== expectedRoute || contentRoot.ownerDocument !== page) return 'waiting'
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
    const conversation = pane === 'conversation'
    const inputs = conversation && agent ? [...section.querySelectorAll<HTMLElement>('[data-agent-input]')].filter(node => node.dataset.agentInput === agent && section.contains(node) && usable(node)) : []
    const destination = !conversation ? board : agent ? inputs.length === 1 ? inputs[0] : undefined : page.querySelector<HTMLElement>('[data-chat-side] [data-part="composer"] textarea[aria-label="Message hobkin"]')
    if (!destination || !usable(destination) || destination.matches(':disabled, [aria-disabled="true"]') || (focused && focused !== destination) || !matches() || !page.hasFocus() || !mayAct()) return 'unavailable'
    if (!focused) { destination.focus({ preventScroll: true }); focused = destination }
    return matches() && page.activeElement === destination && usable(destination) && usable(board) && board.dataset.canvasContent === key && mayAct() ? 'selected' : 'unavailable'
  }
}

/** No routing or focus change: toolbar authority only on the current, exact visible board. */
function currentMountedBoard(action: {owner: string}, before:UiDriveObservation, page:Document, usable:(node:HTMLElement, disabled:boolean)=>boolean, mayAct:()=>boolean) {
  const owner=action.owner==='main'?'main':action.owner.slice(8)
  const host=source(), now=useView.getState()
  if (!safe(before)||!host||!page.hasFocus()||now.previewFrom||now.previewReturn||!mayAct()) return 'unavailable' as const
  const agent=owner==='main'?null:resolveAgentOpenTarget(host.snapshot,action.owner)?.id
  if (owner!=='main'&&(!agent||!agentOnScreen(now.screen,now.openAgent,agent)))return 'unavailable' as const
  const route=agent?`agent:${now.openAgent}`:'canvas'
  if(before.routeKey!==route||!before.owner||showingCanvas(splitViewNow(),canvasNow)?.owner!==owner)return 'unavailable' as const
  const content=owner==='main'?host.canvas:host.canvases?.[owner], key=canvasKey(content)
  if(!isOpen(content)||canvasKey(canvasNow(owner))!==key||owner==='main'&&useCanvasBoards.getState().dev)return 'unavailable' as const
  const section=(before.owner as HTMLElement).closest('[data-canvas-screen]')
  const room=section?.closest('[data-canvas-surface]')
  if(!room)return 'unavailable' as const
  const boards=[...room.querySelectorAll<HTMLElement>('[data-canvas-board]')].filter(n=>n.dataset.canvasBoard===owner&&n.dataset.canvasContent===key&&usable(n,false))
  if(boards.length!==1)return 'unavailable' as const
  const board=boards[0]!
  if(!section||!room.contains(board)||!(agent ? !section.contains(board) : (before.owner as HTMLElement).contains(board)))return 'unavailable' as const
  if(before.overlay==='native-browser') {
    const native=[...page.querySelectorAll<HTMLElement>('[data-canvas-browser-area]')]
    if(content.kind==='drawing'||native.length!==1||!board.contains(native[0]!)||!usable(native[0]!,false))return 'unavailable' as const
  }
  const check=()=>{
    if (!mayAct() || !page.hasFocus() || !usable(board,false) || !mayAct()) return false
    const current=source(), view=useView.getState()
    return Boolean(current && current.epoch===host.epoch && current.home===host.home && current.owner===host.owner && view===now &&
      (owner==='main' ? !useCanvasBoards.getState().dev : resolveAgentOpenTarget(current.snapshot,action.owner)?.id===agent && agentOnScreen(view.screen,view.openAgent,agent!)) &&
      canvasKey(owner==='main'?current.canvas:current.canvases?.[owner])===key && canvasKey(canvasNow(owner))===key && showingCanvas(splitViewNow(),canvasNow)?.owner===owner && board.isConnected && mayAct())
  }
  return {owner, key, board, section, room, check, lifetime: JSON.stringify([host.epoch,host.home,host.owner])}
}

/** No routing or focus change except the explicitly selected address field. */
export function mountedBrowserChrome(action: BrowserChromeAction, before: UiDriveObservation, page: Document, usable: (node: HTMLElement, disabled: boolean) => boolean, mayAct: () => boolean) {
  const scope = currentMountedBoard(action, before, page, usable, mayAct)
  if (scope === 'unavailable' || scope.board.dataset.canvasKind !== 'page') return 'unavailable' as const
  const pane = [...page.querySelectorAll<HTMLElement>('[data-canvas-browser-area]')].filter(node => usable(node,false))
  if (pane.length !== 1 || !scope.board.contains(pane[0]!)) return 'unavailable' as const
  const check = () => {
    if (!scope.check() || scope.board.dataset.canvasKind !== 'page' || scope.board.dataset.canvasBoard !== scope.owner || scope.board.dataset.canvasContent !== scope.key ||
        !scope.room.contains(scope.board) || (scope.owner === 'main' ? !scope.section.contains(scope.board) : scope.section.contains(scope.board))) return false
    const bounds = scope.board.getBoundingClientRect(), area = scope.room.getBoundingClientRect(), section = scope.section.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0 || bounds.left < area.left - 1 || bounds.top < area.top - 1 || bounds.right > area.right + 1 || bounds.bottom > area.bottom + 1 || (scope.owner !== 'main' && bounds.left < section.right - 1)) return false
    const current = [...page.querySelectorAll<HTMLElement>('[data-canvas-browser-area]')].filter(node => usable(node,false))
    return current.length === 1 && current[0] === pane[0] && scope.board.contains(pane[0]!) && scope.check()
  }
  return inspectBrowserChrome(action, scope.owner, scope.key, node => node.ownerDocument === page && scope.board.contains(node) && usable(node, false), check, scope.lifetime)
}

export function mountedCanvasToolbar(action: CanvasToolbarAction, before: UiDriveObservation, page: Document, usable: (node: HTMLElement, disabled: boolean) => boolean, mayAct: () => boolean) {
  const scope = currentMountedBoard(action, before, page, usable, mayAct)
  if (scope === 'unavailable') return scope
  return inspectCanvasToolbar(action, scope.owner, scope.key, (node, disabled) => node.ownerDocument === page && (scope.board.contains(node) || node.closest('[data-canvas-controls]')?.getAttribute('data-canvas-controls') === scope.owner) && usable(node, disabled), scope.check, scope.lifetime)
}
