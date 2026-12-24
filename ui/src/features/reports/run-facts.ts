import { runCommand } from '@/lib/host/client.ts'
import { parseLogLine } from '../routines/holds.ts'
import type { RunLine } from '../routines/types.ts'
import { kindOf, type Report } from './report.ts'
import { timeOf } from './time.ts'

/**
 * Cached duration & cost lookup for routine reports. Coalesces concurrent requests and caches per
 * `(home, epoch, scheduleId)` so browsing many reports from the same routine issues at most one `routine.detail` call.
 */

export interface RunFacts {
  seconds: number
  usd: number | null
}

type DetailFetcher = (id: string) => Promise<{ log?: readonly string[] }>

const MATCH_TOLERANCE_MS = 120_000
const MAX_CACHED_ROUTINES = 64

function matchRunLine(runs: readonly RunLine[], reportAt: number): RunFacts | null {
  let best: RunLine | null = null
  let bestGap = MATCH_TOLERANCE_MS + 1
  for (const run of runs) {
    const at = timeOf(run.finishedAt)
    if (at === null) continue
    const gap = Math.abs(at - reportAt)
    if (gap < bestGap) {
      bestGap = gap
      best = run
    }
  }
  return best ? { seconds: best.seconds, usd: best.usd } : null
}

export function createRunFactsCache(fetchDetail: DetailFetcher) {
  let scopeKey = ''
  const parsed = new Map<string, readonly RunLine[]>()
  const inflight = new Map<string, Promise<readonly RunLine[]>>()

  function ensureScope(home: string, epoch: number): void {
    const next = `${home}\0${epoch}`
    if (next === scopeKey) return
    scopeKey = next
    parsed.clear()
    inflight.clear()
  }

  async function runsFor(home: string, epoch: number, scheduleId: string): Promise<readonly RunLine[]> {
    ensureScope(home, epoch)
    const cached = parsed.get(scheduleId)
    if (cached) return cached
    const pending = inflight.get(scheduleId)
    if (pending) return pending

    const currentScope = scopeKey
    const request = fetchDetail(scheduleId)
      .then((detail) => {
        const lines = (detail.log ?? []).flatMap((line) => parseLogLine(line) ?? [])
        if (scopeKey === currentScope) {
          if (parsed.size >= MAX_CACHED_ROUTINES) {
            const oldest = parsed.keys().next().value
            if (oldest !== undefined) parsed.delete(oldest)
          }
          parsed.set(scheduleId, lines)
        }
        return lines
      })
      .catch(() => [] as readonly RunLine[])
      .finally(() => {
        if (scopeKey === currentScope) inflight.delete(scheduleId)
      })
    inflight.set(scheduleId, request)
    return request
  }

  return {
    peek(home: string, epoch: number, report: Report): RunFacts | null {
      if (kindOf(report) !== 'scheduled' || !report.scheduleId) return null
      const reportAt = timeOf(report.at)
      if (reportAt === null) return null
      if (`${home}\0${epoch}` !== scopeKey) return null
      const cached = parsed.get(report.scheduleId)
      return cached ? matchRunLine(cached, reportAt) : null
    },
    async read(home: string, epoch: number, report: Report): Promise<RunFacts | null> {
      if (kindOf(report) !== 'scheduled' || !report.scheduleId) return null
      const reportAt = timeOf(report.at)
      if (reportAt === null) return null
      const runs = await runsFor(home, epoch, report.scheduleId)
      return matchRunLine(runs, reportAt)
    },
  }
}

export const runFactsCache = createRunFactsCache((id) => runCommand('routine.detail', { id }))
