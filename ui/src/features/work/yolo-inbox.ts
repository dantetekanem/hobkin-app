import type { WorkState, YoloChange } from '#shared/protocol/work.ts'
import { pullOfReview, reviewIdOf } from '#shared/review/ids.ts'
import type { ReviewRow } from './ai-reviews.ts'

/**
 * Partitions Change Review rows into three disjoint buckets:
 * - `forUser`: changes and pull requests that genuinely need the user's review (the default inbox and navbar badge).
 * - `yolo`: changes on active YOLO-on projects that YOLO mode is preparing, rating, raising with an agent, or auto-merging.
 * - `queued`: unstarted non-YOLO Work changes still waiting in line behind `keptCurrent` (no review built or running yet).
 *
 * Failed user-ordered merges and explicit review requests always stay in `forUser`.
 */
export interface PartitionedReviews {
  forUser: ReviewRow[]
  yolo: ReviewRow[]
  queued: ReviewRow[]
}

export type YoloTurn = NonNullable<YoloChange['turn']>

function yoloTurnsOf(work: WorkState | null): Map<string, YoloTurn> {
  const turns = new Map<string, YoloTurn>()
  const yolo = work?.yolo
  if (!yolo?.on || yolo.waits) return turns
  const paused = new Set((work?.projects ?? []).filter((project) => project.paused).map((project) => project.slug))
  const prByKey = new Map<string, string>()
  for (const group of work?.finished ?? []) {
    for (const change of group.changes) {
      if (!change.pr) continue
      const pull = pullOfReview(change.pr)
      if (pull) prByKey.set(`${change.slug}:${change.item}`, reviewIdOf(pull))
    }
  }
  for (const project of yolo.projects) {
    if (project.on === false || paused.has(project.slug)) continue
    for (const change of project.changes ?? []) {
      const turn: YoloTurn = change.turn ?? (change.why === null || change.reviewHead ? 'hobkin' : 'user')
      const changeId = reviewIdOf({ kind: 'change', slug: project.slug, item: change.item })
      turns.set(changeId, turn)
      const linkedPullId = prByKey.get(`${project.slug}:${change.item}`)
      if (linkedPullId) turns.set(linkedPullId, turn)
    }
  }
  return turns
}

/** Whether a row is an unstarted Work branch sitting behind `keptCurrent` with no review built or running yet. */
function isUnstartedBacklog(row: ReviewRow): boolean {
  return row.item.kind === 'change'
    && row.state.kind === 'waits'
    && row.item.state === 'idle'
    && !row.item.outdated
    && !row.item.assessment
    && row.item.waiting === true
    && (row.turn?.ahead ?? 0) > 0
}

/** Split `rows` into what needs the user, what YOLO owns, and what is unstarted queue backlog. */
export function partitionReviews(rows: readonly ReviewRow[], work: WorkState | null): PartitionedReviews {
  const turns = yoloTurnsOf(work)
  const forUser: ReviewRow[] = []
  const yolo: ReviewRow[] = []
  const queued: ReviewRow[] = []
  for (const row of rows) {
    if (row.merge || row.state.kind === 'merging' || row.state.kind === 'requested') {
      forUser.push(row)
      continue
    }
    const turn = turns.get(row.item.id)
    if (turn && turn !== 'user') {
      yolo.push(row)
      continue
    }
    if (isUnstartedBacklog(row)) {
      queued.push(row)
      continue
    }
    forUser.push(row)
  }
  return { forUser, yolo, queued }
}
