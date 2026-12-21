import type { PullRequest } from '#shared/protocol/pulls.ts'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewList } from '#shared/review/status.ts'
import type { KnownPulls } from '../integration-host.ts'

/** Integration requests are facts, not permission to prepare a review. Never infer them from authored pulls. */
export function withRequests(list: ReviewList, pulls: KnownPulls | null): ReviewList {
  if (!pulls || pulls.sample) return list
  const requested = new Map<string, PullRequest>()
  for (const pull of pulls.waiting) {
    const target = targetOfReviewId(pull.url)
    if (target?.kind !== 'pull' || target.number !== pull.number || target.number < 1 || `${target.owner}/${target.repo}` !== pull.repo.toLowerCase()) continue
    const id = reviewIdOf(target)
    if (!requested.has(id)) requested.set(id, pull)
  }
  return requested.size ? { ...list, requested: [...requested.values()] } : list
}
