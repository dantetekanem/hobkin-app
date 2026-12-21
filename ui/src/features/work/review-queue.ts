import type { ReviewJourneyRow, ReviewOrder } from 'hobkin/src/cli/review-journey-contract.mjs'
import type { Grade, WorkProject, WorkState } from '#shared/protocol/work.ts'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import type { ReviewList } from '#shared/review/status.ts'
import { targetOfReviewId } from '#shared/review/ids.ts'
import { queueRowsOf, type PriorityOf } from './ai-reviews.ts'
import { orderRows } from './review-list.ts'
import { entriesOf, oneRowPerLayer, placeLookup, projectEntries, projectLookup, stackLookupOf, type ProjectEntries, type PlaceOf } from './review-stacks.ts'

/**
 * Where each review's priority is read, from the work as the host tells it: a finished change's own grade, else the
 * priority of its project. A pull request, and a change of a project work mode does not know, has none.
 */
export function prioritiesOfWork(work: Pick<WorkState, 'projects' | 'finished'> | null): PriorityOf {
  const ofChange = new Map<string, Grade>()
  const ofProject = new Map<string, Grade>()
  for (const project of work?.projects ?? []) ofProject.set(project.slug, project.priority)
  for (const group of work?.finished ?? []) {
    for (const change of group.changes) {
      if (change.grade) ofChange.set(change.key, change.grade)
    }
  }

  return (item) => {
    const target = targetOfReviewId(item.id)
    if (target?.kind !== 'change') return null

    return ofChange.get(`${target.slug}:${target.item}`) ?? ofProject.get(target.slug) ?? null
  }
}

export function journeyRows(projects:readonly ProjectEntries[],placeOf:PlaceOf,work:readonly WorkProject[]=[]):ReviewJourneyRow[]{
  return projects.flatMap(({project,entries})=>entries.flatMap(entry=>{
    const group=entry.kind==='row'?[{row:entry.row,place:placeOf(entry.row)}]:entry.layers
    return group.flatMap(({row,place})=>{
      const target=targetOfReviewId(row.item.id);if(!target)return []
      // The queue can open history; exact navigation can only open the named commit.
      const older = row.item.state === 'ready' && row.item.outdated
      const state = older ? (row.item.phase ? 'preparing' : 'idle') : row.item.state
      const standing = older && row.state.kind === 'ready' ? 'waits' : row.state.kind
      const repo = target.kind === 'change' ? (work.find(p => p.slug === target.slug)?.repo ?? target.slug) : `${target.owner}/${target.repo}`
      return [{
        id: row.item.id, repo, head: row.item.head, title: row.item.title, state, standing,
        kind: row.item.kind, project, layer: target.kind === 'change' ? target.item : `#${target.number}`,
        position: place?.layer ?? null, stack: place?.id ?? null, ...(row.link ? { pr: row.link } : {}),
      }]
    })
  }))
}

/** Same rows as a newly mounted queue. Sorting applies to this result, never to the user's preference. */
export function reviewQueueRows(list: ReviewList, work: WorkState | null, pulls: readonly PullRequest[], order: ReviewOrder) {
  const projects = work?.projects ?? []
  const place = placeLookup(work?.finished.flatMap(group => group.changes) ?? [], pulls, work?.merging)
  const rows = oneRowPerLayer(queueRowsOf(list, prioritiesOfWork(work)), place)
  const ordered = orderRows(rows, order, stackLookupOf(place))
  return journeyRows(projectEntries(entriesOf(ordered, place), projectLookup(projects)), place, projects)
}
