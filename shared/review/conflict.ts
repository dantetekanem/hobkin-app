import { pullOfReview, reviewIdOf, targetOfReviewId } from './ids.ts'
import type { ReviewStatus } from './status.ts'

/** What the user agreed to update. `start` is the merge base, `base` the destination branch, never a push target. */
export interface ConflictRequest {
  head: string
  start: string
  base: string
  /** Without a separate force-push confirmation, a PR update preserves history and a local change stays local. */
  pull: string | null
  forcePush?: { branch: string; verdict: 'approve' | 'approve-merge'; error: string }
}

const sha = /^[0-9a-f]{40}$/

/** Both the window and the host check the same scope. The host also reads the actual branch and comparison again. */
export function conflictRequest(status: ReviewStatus, start: string, forcePush?: ConflictRequest['forcePush']): ConflictRequest | null {
  const { id, head, code, owner } = status
  const target = targetOfReviewId(id)
  const pull = pullOfReview(id, status.pr)
  if (!target || reviewIdOf(target) !== id || !head || !sha.test(head) || !sha.test(start) || head === start) return null
  if (status.state !== 'ready' || status.stale || status.carried || status.historical || status.phase || status.landing || status.mergeAsked?.state === 'waiting' || status.mergeAsked?.state === 'merging' ||
    (status.comparison && status.comparison !== 'pending') || (status.startsAt && status.startsAt !== start)) return null
  if (owner?.mine === false || (target.kind === 'pull' && !owner?.mine) || (status.pr && !pull)) return null
  const merge = 'merge' in status && typeof status.merge === 'object' && status.merge != null ? status.merge : null
  const behind = (code?.behind ?? 0) > 0 || (merge && 'state' in merge && merge.state === 'behind')
  if (!code?.base || (!forcePush && !code.conflict && !behind) || /[\s\u0000-\u001f]/.test(code.base) || code.base.length > 255) return null
  if (forcePush) {
    const { branch } = forcePush
    if (!branch || branch === code.base || branch.length > 255 || /[\s\u0000-\u001f]/.test(branch) || branch === head.slice(0, 12)) return null
  }
  // A stale pull snapshot cannot lend its conflict to another head. Work may have only `code`.
  if ('merge' in status && status.merge != null) {
    if (!merge || !('head' in merge) || merge.head !== head || !('state' in merge) || (!forcePush && merge.state !== 'conflicts' && merge.state !== 'behind' && !(merge.state === 'clean' && behind)) ||
      !('base' in merge) || merge.base !== code.base) return null
  }
  return { head, start, base: code.base, pull: pull ? reviewIdOf(pull) : null, ...(forcePush ? { forcePush } : {}) }
}

/** Keep existing conflict receipts. A force push has a distinct scope, independent of the error wording. */
export const conflictKey = ({ head, start, base, pull, forcePush }: ConflictRequest) =>
  JSON.stringify(forcePush ? [head, start, base, pull, 'force-push', forcePush.branch] : [head, start, base, pull])
