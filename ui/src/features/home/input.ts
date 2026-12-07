import { homeContributions } from '@/integration/home.ts'
import { heldSlice } from '@/integration/slice.ts'
import { agentsFrom } from '@/lib/host/frame.ts'
import type { HostState } from '@/lib/host/state.ts'
import type { useActionItems } from '@/features/actions/store.ts'
import { newestFirst } from '@/features/reports/inbox.ts'
import type { useReports } from '@/features/reports/store.ts'
import type { useRoutines } from '@/features/routines/store.ts'
import type { HomeInput } from './types.ts'

type Reports = ReturnType<typeof useReports.getState>
type Actions = ReturnType<typeof useActionItems.getState>
type Routines = ReturnType<typeof useRoutines.getState>

const NONE: ReadonlySet<string> = new Set()

/** Hide a merge prompt, not the underlying Work record. Cached PRs need the current host's confirmation. */
function workForHome({ work, link, snapshotReady }: HostState): HostState['work'] {
  if (!work) return null
  const connected = link === 'open' && snapshotReady
  const finished = work.finished.map(group => {
    const changes = group.changes.filter(change => change.pr || change.landing === 'mergePr'
      ? connected && change.homeActionable === true && !!change.head
      : change.homeActionable !== false)
    return changes.length === group.changes.length ? group : { ...group, changes }
  })
  return finished.every((group, i) => group === work.finished[i]) ? work : { ...work, finished }
}

/**
 * Read-only Home inputs; source stores keep their own sample behavior for other screens. `agents` are the agents at
 * work, read from the host's snapshot unless given: Home's own hook gives the ones `useAgents` keeps.
 */
export function gatherHomeInput(now: number, host: HostState, reports: Reports, actions: Actions, routines: Routines, dismissed: ReadonlySet<string> = NONE, agents: HomeInput['agents'] = agentsFrom(host.snapshot)): HomeInput {
  // Reports clears ready on a new-home hello and accepts only its following publication.
  // Unlike link status, this preserves accepted same-home facts through a disconnect.
  const live = host.home !== null && reports.ready && !reports.sample
  if (!live) return {
    now, live: false, reports: [], read: new Set(), attention: null, waiting: [], question: null,
    work: null, contributions: [], routines: [], agents: [], wins: null, integrations: null, dismissed, thoughts: null,
  }
  return {
    now,
    live,
    dismissed,
    // Proactive thoughts hobkin surfaces in the tip strip. Empty until hobkin's tool writes them into the snapshot.
    thoughts: (host.snapshot as { homeThoughts?: unknown }).homeThoughts ?? null,
    reports: newestFirst(reports.inbox.reports),
    read: reports.inbox.read,
    attention: host.snapshot.reportAttention,
    reminders: host.snapshot.reminderOccurrences,
    waiting: actions.sample ? [] : actions.rows.filter(({ id }) => !actions.answering.includes(id)),
    question: host.question,
    work: workForHome(host),
    // What an integration holds as a sample is not Home's to show: only what the host said.
    contributions: homeContributions(now, (id) => {
      const held = heldSlice(host, id)
      return (held as { sample?: boolean } | undefined)?.sample ? undefined : held
    }, host.integrationCatalog),
    routines: routines.sample === null ? routines.prepared.facts : [],
    agents,
    wins: host.snapshot.wins,
    integrations: host.integrations,
  }
}
