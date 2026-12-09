import { useStore } from 'zustand'
import type { HostState } from '@/lib/host/state.ts'
import { useState } from 'react'
import { useWorkUi, runWork } from './store.ts'
import type { Leaving } from '@/features/reports/list-motion.ts'
import { hostStore } from '@/lib/host/client.ts'
import { finishedActionRowVersion } from '#shared/protocol/finished-action-navigation.ts'
import type { FinishedChange } from '@/lib/host/index.ts'
import type { HobkinChoice } from './actions.ts'
import { SAMPLE_REVIEW_AGAIN } from './change-controls.tsx'

const scopeOf = (state: HostState, slug: string) => JSON.stringify([
  state.home, state.epoch, state.link, state.owner?.state, state.snapshot.stopControls?.epoch,
  state.work?.enabled, state.work?.projects.find(project => project.slug === slug)?.paused,
  state.work?.holding?.kind,
])

/**
 * What a finished change's row can do besides open: carry out one of hobkin's choices for it, and run its change
 * review again. A row, its "⋯" menu and a stack's layer line share it. `onDone` runs when a choice was carried out.
 */
export function useChangeActions({ change, live, onLeaving, again, onDone }: { change: FinishedChange; live: boolean; onLeaving: (leaving: Leaving) => void; again: () => Promise<void>; onDone?: () => void }) {
  const busy = useWorkUi((state) => Boolean(state.busy[change.key]))
  const [chosen, setChosen] = useState<HobkinChoice | null>(null)

  const source = hostStore.getState()
  const version = finishedActionRowVersion(change)
  const scope = useStore(hostStore, state => scopeOf(state, change.slug))
  const confirmationKey = `${scope}:${version}`
  const choose = async (choice: Exclude<HobkinChoice, 'review'>, note?: string) => {
    if (live) {
      if (change.branch && (!change.at || !change.head || !change.nativeIdentity || !source.snapshot.stopControls || !source.home) && ['changes', 'rebase', 'decline', 'done'].includes(choice)) return
      const current = hostStore.getState()
      const rows = current.work?.finished.flatMap(group => group.changes).filter(row => row.key === change.key)
      if (scopeOf(current, change.slug) !== scope || current.home !== source.home || current.epoch !== source.epoch || current.link !== 'open' || current.owner?.state !== 'live' || current.snapshot.stopControls?.epoch !== source.snapshot.stopControls?.epoch || rows?.length !== 1 || finishedActionRowVersion(rows[0]!) !== version) return
    }
    setChosen(choice)
    // What merges goes on to the right; what is set aside, said no to or closed unmerged, goes to the left.
    onLeaving(choice === 'decline' || choice === 'done' ? 'deleted' : 'answered')
    const result = await runWork({ do: 'change', change, choice, ...(source.snapshot.stopControls && source.home ? { source: { version, home: source.home, ownerEpoch: source.snapshot.stopControls.epoch } } : {}), ...(note === undefined ? {} : { note }) }, { live, place: change.key })
    setChosen(null)
    if (result.tone !== 'done') return
    // The row leaves with its answer, so what hobkin said goes to the section.
    onDone?.()
    useWorkUi.getState().forget(change.key)
    if (result.text) useWorkUi.getState().note('finished', result)
  }

  // "Review again" runs the change review once more in the host. hobkin's own review, an agent run, is never asked for.
  const reviewAgain = async () => {
    if (!live) {
      useWorkUi.getState().note(change.key, { tone: 'refused', text: SAMPLE_REVIEW_AGAIN })
      return
    }
    try {
      await again()
      useWorkUi.getState().forget(change.key)
    } catch (error) {
      useWorkUi.getState().note(change.key, { tone: 'refused', text: error instanceof Error ? error.message : String(error) })
    }
  }

  return { busy, chosen, choose, reviewAgain, confirmationKey }
}
