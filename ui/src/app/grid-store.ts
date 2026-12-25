import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { hasHost } from '@/lib/host/frame.ts'
import { hostStore, type HostState } from '@/lib/host/index.ts'
import { agentInputOf, requestCanvasFocus } from './focus.ts'
import { afterEnd, gridOf, gridsFromPairs, inGrid, planAddAgent, pruneGrids, sameLayout, saneGrids, separate, type DropPlan, type Grid } from './grids.ts'
import { runningAgents } from './running-agents.ts'
import { useView } from './view-store.ts'

/**
 * The grids of agents sharing the agent screen (`091-agents-in-a-grid`), kept on disk so a reload or a new launch shows
 * them again. The rules are in `grids.ts`; this holds them and carries them out on the view. The open agent of a grid on
 * screen is the view's `openAgent`, so End, Separate, the menu's marker and the keys follow it as on a page alone.
 */
interface GridsState {
  grids: readonly Grid[]
}

/** Where `090-agents-side-by-side` kept its pairs: read once, into grids, when nothing is saved under the grids' own name. */
const PAIRS = 'hobkin-client-pairs'

function savedPairs(): Grid[] {
  try {
    const saved = JSON.parse(localStorage.getItem(PAIRS) ?? 'null') as { state?: { pairs?: unknown } } | null
    return gridsFromPairs(saved?.state?.pairs)
  } catch {
    return []
  }
}

function makeGrids() {
  return create<GridsState>()(
    persist(() => ({ grids: [] as readonly Grid[] }), {
      name: 'hobkin-client-grids',
      version: 1,
      // Only grids this window could have written are read back. With none saved yet, the pairs saved before are.
      merge: (saved, current) => {
        const grids = (saved as { grids?: unknown } | undefined)?.grids
        return { ...current, grids: grids === undefined ? savedPairs() : saneGrids(grids) }
      },
    }),
  )
}

// Kept on the page, so a hot update of this file keeps the grids on screen instead of starting a second store.
const held = globalThis as { __hobkinGrids?: ReturnType<typeof makeGrids> }

export const useGrids = (held.__hobkinGrids ??= makeGrids())

/** The grid on the agent screen now: the one its open agent is in. */
export function useShownGrid(): Grid | null {
  const screen = useView((view) => view.screen)
  const openAgent = useView((view) => view.openAgent)
  return useGrids((state) => (screen === 'agent' ? gridOf(state.grids, openAgent) : null))
}

/** The grid on the agent screen now, for code outside a component. */
export function shownGridNow(): Grid | null {
  const { screen, openAgent } = useView.getState()
  return screen === 'agent' ? gridOf(useGrids.getState().grids, openAgent) : null
}

/**
 * Whether the agents list can say which agents are gone: in sample mode only after host discovery found no host,
 * and with a host only once it is open, live, and has delivered a connected snapshot (never while connecting,
 * opening, reconnecting, or failed with an empty placeholder snapshot).
 */
export function listKnown(host: Pick<HostState, 'home' | 'link' | 'snapshotReady' | 'owner' | 'snapshot'> = hostStore.getState()): boolean {
  if (!hasHost(host)) return host.link === 'none'
  return host.link === 'open' && host.snapshotReady && host.owner?.state === 'live' && host.snapshot.connection === 'connected'
}

const listedNow = (): ReadonlySet<string> => new Set(runningAgents().map((agent) => agent.id))

/** Lets the dragged agent go where `plan` says: the grids change, and it is the open agent, with the keyboard in its talk box. */
export function applyPlan(plan: DropPlan, focus = true): void {
  useGrids.setState({ grids: plan.grids })
  const view = useView.getState()
  if (view.openAgent !== plan.active) view.openAgentCanvas(plan.active)
  if (focus) requestCanvasFocus(agentInputOf(plan.active))
}

/** Add the selected preview to the page that was open before walking the agents list. */
export function addPreviewToGrid(agent: string): boolean {
  const view = useView.getState()
  if (view.screen !== 'agent' || view.previewReturn !== null) return false
  const plan = planAddAgent(useGrids.getState().grids, view.previewFrom ?? view.openAgent, agent)
  if (!plan) return false
  view.openAgentCanvas(plan.active)
  applyPlan(plan)
  return true
}

/**
 * Separate, from a page's header: `agent` leaves the grid on screen, and the others stay, or the one left shows alone.
 * When it was the open agent, the keyboard goes to the last of the others to join. False when it is not on a grid on screen.
 */
export function separateAgent(agent: string, focus = true): boolean {
  const view = useView.getState()
  if (view.screen !== 'agent') return false
  const { grids } = useGrids.getState()
  const shown = gridOf(grids, view.openAgent)
  if (!shown || !inGrid(shown, agent)) return false
  const known = listKnown()
  const listed = listedNow()
  const apart = separate(grids, agent, (each) => !known || listed.has(each))
  if (!apart) return false
  // The view moves first, while both agents are still in the grid: the user stays on it (`watchGrids`).
  const open = view.openAgent === agent ? apart.show : view.openAgent!
  if (open !== view.openAgent) view.openAgentCanvas(open)
  useGrids.setState({ grids: apart.grids })
  if (focus) requestCanvasFocus(agentInputOf(open))
  return true
}

/** Control+Z: the open agent leaves the grid on screen, as Separate in its header does. False when no grid is on screen. */
export function separateShown(): boolean {
  const { openAgent } = useView.getState()
  return openAgent !== null && separateAgent(openAgent)
}

/**
 * Removes `agent` from whatever grid contains it, whether that grid is currently on screen or in the background
 * (e.g. from the sidebar dock's right-click menu).
 */
export function separateFromGrid(agent: string): boolean {
  if (separateAgent(agent, false)) return true
  const { grids } = useGrids.getState()
  if (!gridOf(grids, agent)) return false
  const known = listKnown()
  const listed = listedNow()
  const apart = separate(grids, agent, (each) => !known || listed.has(each))
  if (!apart) return false
  useGrids.setState({ grids: apart.grids })
  return true
}

/** Makes `agent`, a page of the grid on screen, the open agent, as a click or the keyboard in its page does. */
export function openPane(agent: string): void {
  const view = useView.getState()
  if (view.screen !== 'agent' || view.openAgent === agent) return
  const { grids } = useGrids.getState()
  const grid = gridOf(grids, agent)
  if (!grid || grid !== gridOf(grids, view.openAgent)) return
  useView.setState({ openAgent: agent })
}

/**
 * The sizes a line between pages left, put on the grid `agent` is in, when it still has the pages `before` had: a grid
 * that changed while the line was dragged keeps its own.
 */
export function resizeGrid(agent: string, before: Grid, after: Grid): void {
  const { grids } = useGrids.getState()
  const grid = gridOf(grids, agent)
  if (!grid || !sameLayout(grid, before)) return
  useGrids.setState({ grids: grids.map((each) => (each === grid ? { ...grid, lines: after.lines } : each)) })
}

/**
 * An agent the user ended with End leaves its grid. When the grid was on screen the others stay, and when it was the
 * open agent, the keyboard goes to the last of them to join, and this says true. Otherwise the end goes on as it would.
 */
export function endInGrid(agent: string): boolean {
  const { grids } = useGrids.getState()
  const grid = gridOf(grids, agent)
  if (!grid) return false
  const { grids: next, partner } = afterEnd(grids, agent)
  const view = useView.getState()
  const onScreen = view.screen === 'agent' && view.openAgent !== null && inGrid(grid, view.openAgent)
  if (!onScreen || partner === null) {
    useGrids.setState({ grids: next })
    return false
  }

  // The view moves first, while both agents are still in the grid: the user stays on it (`watchGrids`).
  const open = view.openAgent === agent ? partner : view.openAgent!
  if (open !== view.openAgent) view.openAgentCanvas(open)
  useGrids.setState({ grids: next })
  requestCanvasFocus(agentInputOf(open))
  return true
}

/**
 * Keeps only the agents still in the list in their grids, once the list is known. The grid the user is on stays whatever
 * its agents do, and loses the gone ones once they leave it; a grid found with an agent gone when the window opens shows
 * without it. The frame starts this once and it runs for as long as the window does. Returns the stop.
 */
export function watchGrids(): () => void {
  // Until the list is first known, no grid counts as one the user is on.
  let settled = false
  const prune = (keep: Grid | null) => {
    if (!listKnown()) return
    const first = !settled
    settled = true
    const { grids } = useGrids.getState()
    if (!grids.length) return
    const listed = listedNow()
    const kept = pruneGrids(grids, (agent) => listed.has(agent), first ? null : keep)
    if (kept !== grids) useGrids.setState({ grids: kept })
  }
  const stopView = useView.subscribe((view, before) => {
    if (view.screen === before.screen && view.openAgent === before.openAgent) return
    // The user stays on a grid only while the page left and the page now are both in it.
    const { grids } = useGrids.getState()
    const was = before.screen === 'agent' ? gridOf(grids, before.openAgent) : null
    const now = view.screen === 'agent' ? gridOf(grids, view.openAgent) : null
    prune(was !== null && was === now ? now : null)
  })
  const stopHost = hostStore.subscribe((host, before) => {
    if (
      host.snapshot !== before.snapshot ||
      host.snapshotReady !== before.snapshotReady ||
      host.link !== before.link ||
      host.owner !== before.owner
    ) {
      prune(shownGridNow())
    }
  })
  prune(shownGridNow())
  return () => {
    stopView()
    stopHost()
  }
}
