import type { CatalogRead, CatalogView } from 'hobkin/src/cli/catalog-read.mjs'
import { matchesCatalogRead } from 'hobkin/src/cli/catalog-read.mjs'
import type { WorkState } from '#shared/protocol/work.ts'
import { reviewQueueRows } from '../../ui/src/features/work/review-queue.ts'
import { skillReceipt } from '../../ui/src/features/skills/catalog.ts'
import type { KnownPulls } from './integration-host.ts'
import { withRequests } from './review/requests.ts'
import type { Reviews } from './review/reviews.ts'
import type { Skills } from './skills.ts'

interface Sources {
  capture(): { home: string; dataRoot: string; epoch: string } | null
  reviews: Pick<Reviews, 'list'>
  skills: Pick<Skills, 'refresh' | 'read' | 'state'>
  work(): WorkState | null
  pulls(): KnownPulls | null
}

export type CatalogResult = { ok: true; source: 'live-host'; home: string; view: CatalogView }
  | { ok: false; source: 'live-host'; home: string; error: 'not-found' }

/** No window or command dispatcher. A missing exact row is different from a failed or stale read. */
async function project(action: CatalogRead, sources: Sources): Promise<CatalogView | null> {
  if (action.kind === 'review-journey') {
    const order = action.op === 'list' && action.order ? action.order : 'easiest'
    const pulls = sources.pulls()
    const all = reviewQueueRows(withRequests(sources.reviews.list(), pulls), sources.work(), pulls ? [...pulls.mine, ...pulls.waiting] : [], order)
    const rows = action.op === 'list' ? all.filter(row => !action.project || row.project === action.project)
      : all.filter(row => row.id === action.id)
    if (action.op === 'show' && !rows.length) return null
    return { reviewJourney: { op: action.op, source: 'host-queue', order, rows,
      ...(action.op === 'list' && action.project ? { project: action.project } : {}) } }
  }
  const { skills } = sources
  const live = await skills.refresh()
  if (live.error) throw Error('Skills unavailable')
  const selected = action.op === 'show' ? live.skills.find(entry => entry.path === action.path) : null
  if (action.op === 'show' && !selected) return null
  const file = selected ? await skills.read(selected.path) : null
  // Skills.read rechecks discovery before reading a bounded file. Never mix different entries.
  if (selected && (skills.state.error || skills.state.skills.find(entry => entry.path === selected.path)?.version !== selected.version)) throw Error('Skill changed')
  const skillsDrive = skillReceipt(action, live, file)
  if (!skillsDrive) throw Error('Skills unavailable')
  return { skillsDrive }
}

export function catalogReader(sources: Sources) {
  return async (action: CatalogRead, home: string, encodedRoot: string): Promise<CatalogResult> => {
    const seat = sources.capture()
    if (!seat || seat.home !== home || encodeURIComponent(seat.dataRoot) !== encodedRoot) throw Error('Catalog unavailable')
    const view = await project(action, sources)
    const now = sources.capture()
    if (!now || now.home !== home || now.epoch !== seat.epoch || now.dataRoot !== seat.dataRoot) throw Error('Catalog changed')
    if (!view) return { ok: false, home, source: 'live-host', error: 'not-found' }
    if (!matchesCatalogRead(action, view)) throw Error('Invalid catalog')
    return { ok: true, home, source: 'live-host', view }
  }
}
