import { useMemo } from 'react'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import { pullRequestsOf } from './pulls.ts'
import { useRunningPartSlices } from './use-running-parts.ts'

/** Every pull request the running integrations hold, for Work's rows and the trail's titles. */
export function usePullRequests(): PullRequest[] {
  const { parts, states } = useRunningPartSlices()
  return useMemo(() => pullRequestsOf(parts, states), [parts, states])
}
