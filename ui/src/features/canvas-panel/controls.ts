import { CANVAS_CLOSED, MAIN_CANVAS, type CanvasState } from '#shared/protocol/canvas.ts'
import { focusInput, focusTalk } from '@/app/focus.ts'
import { shownGridNow, useGrids } from '@/app/grid-store.ts'
import { agentsOf } from '@/app/grids.ts'
import { useView } from '@/app/view-store.ts'
import { hasHost } from '@/lib/host/frame.ts'
import { hostStore, runCommand } from '@/lib/host/index.ts'
import { inMacWindow } from '@/lib/native.ts'
import { agentCanvasOwner, isOpen, nextPreferredSplitOwner, showingCanvas, splitOwner, windowCanvas, type SplitView } from './rules.ts'
import { hereOf, useCanvasBoards } from './store.ts'

/**
 * What the canvas's controls do, for the menu's canvas group, the frame's keys and the shell's Escape alike
 * (`040-canvas-board`). Each acts on one owner's canvas: `main`, or a durable hobkin's id.
 */

/** The commands act on the main hobkin's canvas with no `hobkin`, and on a durable hobkin's with its id. */
export const ownerArgs = (owner: string): { hobkin?: string } => (owner === MAIN_CANVAS ? {} : { hobkin: owner })

/** What the host says of `owner`'s canvas now, or null before it has said. */
function hostCanvasOf(owner: string): CanvasState | null {
  const host = hostStore.getState()
  if (owner === MAIN_CANVAS) return host.canvas
  return host.canvases ? (host.canvases[owner] ?? CANVAS_CLOSED) : null
}

/** `owner`'s canvas as the window shows it now. */
export function canvasNow(owner: string): CanvasState | null {
  return windowCanvas(hostCanvasOf(owner), hereOf(useCanvasBoards.getState(), owner))
}

const withHost = () => hasHost(hostStore.getState())

/** Closes `owner`'s canvas here at once and tells the host, which closes it for its hobkin too. */
export function closeCanvas(owner: string): void {
  useCanvasBoards.getState().closeHere(owner, hostCanvasOf(owner))
  if (withHost()) void runCommand('canvas.close', ownerArgs(owner)).catch(() => {})
}

/**
 * Escape in a canvas: it closes, and the keyboard goes to its agent. The main canvas goes back to the place it was
 * opened over, with the keyboard in the message input; a durable hobkin's split undoes, with it in the page's talk box.
 */
export function closeCanvasFromKeys(owner: string): void {
  closeCanvas(owner)
  if (owner === MAIN_CANVAS) {
    useView.getState().closeCanvasPlace()
    focusInput()
  } else if (!focusTalk(useView.getState().openAgent)) {
    focusInput()
  }
}

/** Saves `owner`'s drawing, and keeps where the file went, or why it could not go, as the canvas's note. */
export function saveCanvas(owner: string): void {
  const canvas = canvasNow(owner)
  if (!isOpen(canvas) || canvas.kind !== 'drawing') return
  void useCanvasBoards.getState().save(owner, canvas, () => runCommand('canvas.save', ownerArgs(owner)))
}

export const reloadCanvas = (owner: string): void => useCanvasBoards.getState().reload(owner)

/** Whether Open in the browser can go anywhere: through the host, or from a plain browser tab. */
export const canOpenInBrowser = (withAHost: boolean): boolean => withAHost || !inMacWindow()

/** Opens the page in the Mac's browser through the host, or in a new tab when the window is itself a browser tab. */
export function openInBrowser(url: string): void {
  if (withHost()) void runCommand('system.open', { url }).catch(() => {})
  else if (!inMacWindow()) window.open(url, '_blank', 'noopener,noreferrer')
}

/** Opens the file a Save wrote. */
export const openSaved = (path: string): void => void runCommand('file.open', { path }).catch(() => {})

/** Current view, grid membership, and preferred split owner for pure split resolution. */
export function splitViewNow(): SplitView {
  const { screen, openAgent } = useView.getState()
  const grid = shownGridNow()
  return {
    screen,
    openAgent,
    gridAgents: grid ? agentsOf(grid) : null,
    preferredOwner: useCanvasBoards.getState().preferredSplitOwner,
  }
}

/** The canvas on screen now, and where its agent takes the keyboard (`showingCanvas`). */
export function canvasShowingNow(): { owner: string; agent: 'input' | 'talk' } | null {
  return showingCanvas(splitViewNow(), canvasNow)
}

/** The main canvas has its place in the menu: it is open, and no agent split has the row. */
export function mainCanvasInMenu(): boolean {
  return isOpen(canvasNow(MAIN_CANVAS)) && splitOwner(splitViewNow(), canvasNow) === null
}

/**
 * Keeps `preferredSplitOwner` in sync with view, grid, and canvas changes (`GridCanvasSplit.tla`) so a split canvas
 * never vanishes when combining agents or moving focus within a grid, and switches when focusing an agent with its own
 * open canvas. Started once by `Frame.tsx` alongside `watchGrids`.
 */
export function watchSplitOwner(): () => void {
  const readSnapshot = () => {
    const view = splitViewNow()
    const shown = splitOwner(view, canvasNow)
    const activeOwner = agentCanvasOwner(view.openAgent)
    const activeOpen = view.screen === 'agent' && activeOwner !== null && isOpen(canvasNow(activeOwner))
    return { view, shown, activeOpen }
  }

  let prev = readSnapshot()
  let syncing = false

  const sync = () => {
    if (syncing) return
    const now = splitViewNow()
    const next = nextPreferredSplitOwner({
      before: prev.view,
      now,
      preferred: now.preferredOwner ?? null,
      beforeShown: prev.shown,
      wasActiveOpen: prev.activeOpen,
      canvasOf: canvasNow,
    })
    const settledView: SplitView = { ...now, preferredOwner: next }
    const activeOwner = agentCanvasOwner(now.openAgent)
    prev = {
      view: settledView,
      shown: splitOwner(settledView, canvasNow),
      activeOpen: now.screen === 'agent' && activeOwner !== null && isOpen(canvasNow(activeOwner)),
    }
    if (next !== useCanvasBoards.getState().preferredSplitOwner) {
      syncing = true
      try {
        useCanvasBoards.getState().selectSplitOwner(next)
      } finally {
        syncing = false
      }
    }
  }

  const stopView = useView.subscribe((view, before) => {
    if (view.screen !== before.screen || view.openAgent !== before.openAgent) sync()
  })
  const stopGrids = useGrids.subscribe((state, before) => {
    if (state.grids !== before.grids) sync()
  })
  const stopHost = hostStore.subscribe((host, before) => {
    if (host.canvases !== before.canvases) sync()
  })
  const stopBoards = useCanvasBoards.subscribe((state, before) => {
    if (syncing) return
    if (state.boards !== before.boards) {
      sync()
    } else if (state.preferredSplitOwner !== before.preferredSplitOwner) {
      // Explicit owner switch (`selectSplitOwner`): adopt it as the new baseline without overriding.
      prev = readSnapshot()
    }
  })

  return () => {
    stopView()
    stopGrids()
    stopHost()
    stopBoards()
  }
}

/** The canvas a key was pressed in, by the area or the menu's controls it came from: whose it is and what it shows. */
export function boardAt(target: EventTarget | null): { owner: string; kind: 'page' | 'drawing' } | null {
  if (!(target instanceof Element)) return null
  const element = target.closest<HTMLElement>('[data-canvas-board], [data-canvas-controls]')
  const owner = element?.dataset.canvasBoard ?? element?.dataset.canvasControls
  if (!element || !owner) return null
  return { owner, kind: element.dataset.canvasKind === 'drawing' ? 'drawing' : 'page' }
}
