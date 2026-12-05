import type { ParentPerformance, PerformanceScalar } from '#shared/protocol/snapshot.ts'
import { formatUsd } from '../settings/nerd-stats-data.ts'

function observed(scalar: PerformanceScalar, format: (value: number) => string = String) {
  return scalar.value === null ? 'Unknown' : `${format(scalar.value)}${scalar.state === 'partial' ? ' (partial)' : ''}`
}

export function AgentUsage({ usage, stale }: { usage: ParentPerformance | null; stale: boolean }) {
  return (
    <div className="text-[12px] text-muted-foreground" aria-label="Recent agent usage">
      <span>Latest run tokens{stale && usage ? ' (last known)' : ''}: </span>
      {usage ? (
        <span className="inline-flex flex-wrap gap-x-3">
          <span>Input: {observed(usage.input)}</span>
          <span>Output: {observed(usage.output)}</span>
          <span>Cache read: {observed(usage.cacheRead)}</span>
          <span>Cache write: {observed(usage.cacheWrite)}</span>
          <span>Estimated cost: {observed(usage.estimatedUsd, formatUsd)} (not an invoice)</span>
        </span>
      ) : <span>Usage unknown</span>}
    </div>
  )
}
