import { pullOfReview, reviewIdOf, targetOfReviewId } from './ids.ts'
import type { ReviewStatus } from './status.ts'

/** What the user agreed to update. `start` is the merge base, `base` the destination branch, never a push target. */
export interface ConflictRequest {
  head: string
  start: string
  base: string
  /** A canonical PR id means the user confirmed a history-preserving update. Null is strictly local. */
  pull: string | null
}

const sha = /^[0-9a-f]{40}$/

/** Both the window and the host check the same scope. The host also reads the actual branch and comparison again. */
export function conflictRequest(status: ReviewStatus, start: string): ConflictRequest | null {
  const { id, head, code, owner } = status
  const target = targetOfReviewId(id)
  const pull = pullOfReview(id, status.pr)
  if (!target || reviewIdOf(target) !== id || !head || !sha.test(head) || !sha.test(start) || head === start) return null
  if (status.state !== 'ready' || status.stale || status.historical || status.phase || status.landing || status.mergeAsked?.state === 'waiting' ||
    (status.comparison && status.comparison !== 'pending') || (status.startsAt && status.startsAt !== start)) return null
  if (owner?.mine === false || (target.kind === 'pull' && !owner?.mine) || (status.pr && !pull)) return null
  if (!code?.conflict || !code.base || /[\s\u0000-\u001f]/.test(code.base) || code.base.length > 255) return null
  // A stale pull snapshot cannot lend its conflict to another head. Work may have only `code`.
  if ('merge' in status && status.merge != null) {
    const merge = status.merge
    if (typeof merge !== 'object' || !('head' in merge) || merge.head !== head || !('state' in merge) || merge.state !== 'conflicts' ||
      !('base' in merge) || merge.base !== code.base) return null
  }
  return { head, start, base: code.base, pull: pull ? reviewIdOf(pull) : null }
}

export const conflictKey = ({ head, start, base, pull }: ConflictRequest) => JSON.stringify([head, start, base, pull])
