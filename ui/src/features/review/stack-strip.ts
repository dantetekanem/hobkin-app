import type { FinishedChange, WorkProject } from '#shared/protocol/work.ts'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import { readOutdated, type ReviewListItem } from '#shared/review/status.ts'
import { reviewBadge, type BadgeTone } from '../work/review-badge.ts'
import { assessmentOf } from '../work/review-follow.ts'

/**
 * The stack a review is a layer of (_specs/060-make-it-a-stack, "A stack once it exists"), read from the finished
 * changes the window holds. Pure, so it is tested without a window.
 */

export interface StripLayer {
  /** Counted from the bottom, which is 1 and lands next. */
  number: number
  title: string
  /** The change's key, `slug:item`. */
  key: string
  slug: string
  item: string
  /** The review that shows this layer alone. */
  reviewId: string
  open: boolean
}

export interface StackStrip {
  /** The stack, named by its bottom layer's item. */
  id: string
  /** How many layers have not landed. A layer that is not among the changes is a gap in `slots`. */
  of: number
  /** The layer this review shows. */
  at: number
  /** One place for each layer from the bottom: the layer, or null when this window does not hold it. */
  slots: (StripLayer | null)[]
  /** The nearest layer under the open one, and the nearest over it. Null at the bottom and at the top. */
  under: StripLayer | null
  over: StripLayer | null
  /** What this review shows, in one line. */
  line: string
}

export interface LayerState {
  tone: BadgeTone
  label: string
  reviewing: boolean
}

/** A layer's review as the rest of the window shows it (`assessmentOf`): its answer, being reviewed, not reviewed, or outdated. */
export function layerStateOf(item: ReviewListItem | undefined): LayerState {
  const assessment = item ? assessmentOf(item) : undefined
  const reviewing = assessment?.state === 'running' || assessment?.state === 'queued'
  if (readOutdated(item?.outdated)) return { tone: 'warn', label: 'Outdated', reviewing }

  const { tone, label } = reviewBadge(assessment)
  return { tone, label, reviewing }
}

/** The review a finished change opens: its own id, or the sample's one review when there is no host. */
export const layerReviewId = (change: { slug: string; item: string }): string => reviewIdOf({ kind: 'change', slug: change.slug, item: change.item })

/** The line under the strip. A layer's review is of that layer alone, on top of the one under it. */
export function stripLine(at: number): string {
  return at <= 1 ? 'The bottom layer, on top of the default branch.' : `This layer alone, on top of layer ${at - 1}.`
}

/**
 * The finished change a review shows: by the review's own id; for a review of a pull request, the change that opened
 * it, or else the one at the pull request's commit (`head`), since a layer can be read as a pull request too.
 */
function changeOfReview(changes: readonly FinishedChange[], reviewId: string, head?: string | null): FinishedChange | undefined {
  const own = changes.find((change) => layerReviewId(change) === reviewId)
  if (own || targetOfReviewId(reviewId)?.kind !== 'pull') return own

  const opened = changes.find((change) => change.pr != null && targetOfReviewId(change.pr) != null && reviewIdOf(targetOfReviewId(change.pr)!) === reviewId)
  return opened ?? (head ? changes.find((change) => change.head === head) : undefined)
}

/** Stronger proof than the display's best-effort association: exact PR identity and full head,
 * or an unambiguous full-head fallback with a pinned GitHub project. WorkProject.repo only
 * describes GitHub; it cannot attest named code hosts. */
export function exactPullChange(changes: readonly FinishedChange[], projects: readonly WorkProject[], reviewId: string, head: string, repo: string): FinishedChange | undefined {
  const pull = targetOfReviewId(reviewId)
  if (pull?.kind !== 'pull' || pull.host || reviewIdOf(pull) !== reviewId || repo !== `${pull.owner}/${pull.repo}` || !/^[a-f0-9]{40}$/.test(head)) return
  const opened = changes.filter(change => {
    const target = change.pr && targetOfReviewId(change.pr)
    return target && reviewIdOf(target) === reviewId
  })
  const candidates = opened.length ? opened : changes.filter(change => change.head === head)
  if (candidates.length !== 1) return
  const change = candidates[0]!
  if (change.head !== head || (!opened.length && change.pr)) return
  const project = projects.filter(p => p.slug === change.slug)
  if (project.length !== 1 || project[0]?.repo !== repo || !change.stack) return
  return change
}

/** The key of the finished change a review shows, or null when it is not one of them. */
export function openKeyOf(changes: readonly FinishedChange[], reviewId: string, head?: string | null): string | null {
  return changeOfReview(changes, reviewId, head)?.key ?? null
}

/** The stack the change with `openKey` is a layer of, or null when it is in none or is not among `changes`. */
export function stackStrip(changes: readonly FinishedChange[], openKey: string | null): StackStrip | null {
  const open = changes.find((change) => change.key === openKey)
  const place = open?.stack
  if (!open || !place) return null

  const slots: (StripLayer | null)[] = Array.from({ length: Math.max(place.of, place.layer) }, () => null)
  for (const change of changes) {
    if (change.stack?.id !== place.id) continue
    const index = change.stack.layer - 1
    if (index < 0 || index >= slots.length) continue
    slots[index] = { number: change.stack.layer, title: change.title, key: change.key, slug: change.slug, item: change.item, reviewId: layerReviewId(change), open: change.key === open.key }
  }
  const present = slots.filter((slot): slot is StripLayer => slot !== null)
  return {
    id: place.id,
    of: slots.length,
    at: place.layer,
    slots,
    under: present.findLast((slot) => slot.number < place.layer) ?? null,
    over: present.find((slot) => slot.number > place.layer) ?? null,
    line: stripLine(place.layer),
  }
}

/** "2 of 5": which layer the review with this id is, for a row that lists it. Null when it is no layer. */
export function layerPlaceOf(changes: readonly FinishedChange[], reviewId: string, head?: string | null): string | null {
  const place = changeOfReview(changes, reviewId, head)?.stack
  return place ? `${place.layer} of ${Math.max(place.of, place.layer)}` : null
}
