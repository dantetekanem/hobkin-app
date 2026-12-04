import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { hasHost } from '@/lib/host/frame.ts'
import { hostStore } from '@/lib/host/index.ts'
import { agentInputOf, requestCanvasFocus } from './focus.ts'
import { afterEnd, clampShare, pairOf, prunePairs, sanePairs, separate, type DropPlan, type Pair } from './pairs.ts'
import { runningAgents } from './running-agents.ts'
import { useView } from './view-store.ts'

/**
 * The pairs of agents sharing the agent screen (`090-agents-side-by-side`), kept on disk so a reload or a new launch
 * shows them again. The rules are in `pairs.ts`; this holds them and carries them out on the view. The open agent of a
 * pair on screen is the view's `openAgent`, so End, the menu's marker and the keys follow it as on a page alone.
 */
interface PairsState {
  pairs: readonly Pair[]
}

function makePairs() {
  return create<PairsState>()(
    persist(() => ({ pairs: [] as readonly Pair[] }), {
      name: 'hobkin-client-pairs',
      version: 1,
      // Only pairs this window could have written are read back.
      merge: (saved, current) => ({ ...current, pairs: sanePairs((saved as { pairs?: unknown } | undefined)?.pairs) }),
    }),
  )
}

// Kept on the page, so a hot update of this file keeps the pairs on screen instead of starting a second store.
const held = globalThis as { __hobkinPairs?: ReturnType<typeof makePairs> }

export const usePairs = (held.__hobkinPairs ??= makePairs())

/** The pair on the agent screen now: the one its open agent is in. */
export function useShownPair(): Pair | null {
  const screen = useView((view) => view.screen)
  const openAgent = useView((view) => view.openAgent)
  return usePairs((state) => (screen === 'agent' ? pairOf(state.pairs, openAgent) : null))
}

/** The pair on the agent screen now, for code outside a component. */
export function shownPairNow(): Pair | null {
  const { screen, openAgent } = useView.getState()
  return screen === 'agent' ? pairOf(usePairs.getState().pairs, openAgent) : null
}

/** Whether the agents list can say which agents are gone: the host has sent its agents, or there is no host. */
function listKnown(): boolean {
  const host = hostStore.getState()
  return !hasHost(host) || host.snapshotReady
}

const listedNow = (): ReadonlySet<string> => new Set(runningAgents().map((agent) => agent.id))

/** Lets the dragged agent go where `plan` says: the pairs change, and it is the open agent, with the keyboard in its talk box. */
export function applyPlan(plan: DropPlan): void {
  usePairs.setState({ pairs: plan.pairs })
  const view = useView.getState()
  if (view.openAgent !== plan.active) view.openAgentCanvas(plan.active)
  requestCanvasFocus(agentInputOf(plan.active))
}

/**
 * Separate, from either page's header or Control+Z: the pair on screen comes apart and the page open before it formed
 * shows alone, or the other one when that agent has gone. False when no pair is on screen.
 */
export function separateShown(): boolean {
  const view = useView.getState()
  if (view.screen !== 'agent') return false
  const known = listKnown()
  const listed = listedNow()
  const apart = separate(usePairs.getState().pairs, view.openAgent, (agent) => !known || listed.has(agent))
  if (!apart) return false
  usePairs.setState({ pairs: apart.pairs })
  if (apart.show !== view.openAgent) view.openAgentCanvas(apart.show)
  requestCanvasFocus(agentInputOf(apart.show))
  return true
}

/** Makes `agent`, a page of the pair on screen, the open agent, as a click or the keyboard in its page does. */
export function openPane(agent: string): void {
  const view = useView.getState()
  if (view.screen !== 'agent' || view.openAgent === agent) return
  const pair = pairOf(usePairs.getState().pairs, agent)
  if (!pair || pair !== pairOf(usePairs.getState().pairs, view.openAgent)) return
  useView.setState({ openAgent: agent })
}

/** The first page's share of the pair `agent` is in, kept within the pages' smallest sizes for `room` pixels along its axis. */
export function resizePair(agent: string, share: number, room: number): void {
  const { pairs } = usePairs.getState()
  const pair = pairOf(pairs, agent)
  if (!pair) return
  const next = clampShare(share, room, pair.axis)
  if (next !== pair.share) usePairs.setState({ pairs: pairs.map((each) => (each === pair ? { ...pair, share: next } : each)) })
}

/**
 * An agent the user ended with End leaves its pair. When the pair was on screen its partner shows alone, with the
 * keyboard in its talk box, and this says true. Otherwise the end goes on as it would.
 */
export function endInPair(agent: string): boolean {
  const { pairs, partner } = afterEnd(usePairs.getState().pairs, agent)
  if (partner === null) return false
  usePairs.setState({ pairs })
  const view = useView.getState()
  if (view.screen !== 'agent' || (view.openAgent !== agent && view.openAgent !== partner)) return false
  if (view.openAgent !== partner) view.openAgentCanvas(partner)
  requestCanvasFocus(agentInputOf(partner))
  return true
}

/**
 * Keeps only the pairs whose agents are both still in the list, once the list is known. The pair the user is on stays
 * whatever its agents do, and comes apart once they leave it; a pair found with an agent gone when the window opens does
 * not show. The frame starts this once and it runs for as long as the window does. Returns the stop.
 */
export function watchPairs(): () => void {
  // Until the list is first known, no pair counts as one the user is on.
  let settled = false
  const prune = (keep: Pair | null) => {
    if (!listKnown()) return
    const first = !settled
    settled = true
    const { pairs } = usePairs.getState()
    if (!pairs.length) return
    const listed = listedNow()
    const kept = prunePairs(pairs, (agent) => listed.has(agent), first ? null : keep)
    if (kept !== pairs) usePairs.setState({ pairs: kept })
  }
  const stopView = useView.subscribe((view, before) => {
    if (view.screen === before.screen && view.openAgent === before.openAgent) return
    // The user stays on a pair only while the page left and the page now are both in it.
    const { pairs } = usePairs.getState()
    const was = before.screen === 'agent' ? pairOf(pairs, before.openAgent) : null
    const now = view.screen === 'agent' ? pairOf(pairs, view.openAgent) : null
    prune(was !== null && was === now ? now : null)
  })
  const stopHost = hostStore.subscribe((host, before) => {
    if (host.snapshot !== before.snapshot || host.snapshotReady !== before.snapshotReady) prune(shownPairNow())
  })
  prune(shownPairNow())
  return () => {
    stopView()
    stopHost()
  }
}
