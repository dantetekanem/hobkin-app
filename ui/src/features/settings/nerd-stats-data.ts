import type { RunSummary, RunTelemetry } from '#shared/protocol/snapshot.ts'

export const formatPercent = (value: number | null): string => (value === null ? '—' : `${Math.round(value)}%`)

/** 12345 -> "12.3k", 4_200_000 -> "4.2M". */
export function formatCount(value: number): string {
  if (value < 1000) return String(value)
  const [divisor, suffix] = value >= 1_000_000_000 ? [1e9, 'B'] : value >= 1_000_000 ? [1e6, 'M'] : [1e3, 'k']
  const scaled = value / divisor
  return `${scaled >= 100 ? Math.round(scaled) : Number(scaled.toFixed(1))}${suffix}`
}

/** "2 November 2026", or a dash when hobkin's config does not say. */
export function formatDate(iso: string | null): string {
  const at = iso ? new Date(iso) : null
  return at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '—'
}

/** "3d 04h", "5h 07m", "12m 05s". */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  if (days) return `${days}d ${pad(hours)}h`
  if (hours) return `${hours}h ${pad(minutes)}m`
  return `${minutes}m ${pad(total % 60)}s`
}

/** Whole days from an ISO time to now, or null when there is no time. */
export function daysSince(iso: string | null, now: number): number | null {
  const at = iso ? Date.parse(iso) : NaN
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 86_400_000)) : null
}

/** How many things a snapshot key holds, or null when the host did not send it. */
export function countOf(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null
}

/** How many routines the user has: the snapshot's schedules, less the integrations' workflows, which ride with them. */
export function routineCount(schedules: unknown): number | null {
  return Array.isArray(schedules) ? schedules.filter((row) => typeof (row as { integration?: unknown } | null)?.integration !== 'string').length : null
}

/** "Chrome 131.0.6778.86" or "AppleWebKit/605.1.15" from a user agent, for the engine the window runs on. */
export function engineOf(userAgent: string): string {
  return /(Chrome|Edg|Firefox)\/([\d.]+)/.exec(userAgent)?.slice(1, 3).join(' ') ?? /AppleWebKit\/([\d.]+)/.exec(userAgent)?.[0] ?? 'unknown'
}

/** Screen refresh rate from the gaps between frames in milliseconds, snapped to the usual rates. Null with too few frames. */
export function refreshRate(gaps: readonly number[]): number | null {
  if (gaps.length < 10) return null
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] ?? 0
  if (median <= 0) return null
  const hz = 1000 / median
  return [30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 240].reduce((best, rate) => (Math.abs(rate - hz) < Math.abs(best - hz) ? rate : best))
}

export interface TokenTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
  /** Estimate from observed usage, not an invoice. Null when no run estimated one. */
  costUsd: number | null
  runs: number
  responses: number
}

/** Exact parent run only; never substitute another turn or include helper usage. */
export function usageForRun(telemetry: Pick<RunTelemetry, 'runs'> | null | undefined, runId: string | null) {
  return telemetry?.runs.find((run) => run.runId === runId)?.performance ?? null
}

/** A durable hobkin's usage run: the turn in flight, or else its last turn, only once the conversation read has caught up to it. */
export function hobkinUsageRun(hobkin: { run: string | null; turns: number } | undefined, lastTurn: { n: number; run: string } | undefined): string | null {
  if (!hobkin) return null
  return hobkin.run ?? (lastTurn && lastTurn.n === hobkin.turns ? lastTurn.run : null)
}

/** The usage shown may be old: the host's link is down, or its telemetry says it is stale or offline. */
export function usageStale(link: string, telemetry: Pick<RunTelemetry, 'stale' | 'connection'> | null | undefined): boolean {
  return link !== 'open' || telemetry?.stale === true || telemetry?.connection === 'offline'
}

const plus = (sum: number, scalar: { value: number | null }) => sum + (scalar.value ?? 0)

/** Totals across the runs the host still holds (at most 100), never one run on its own. Null without telemetry. */
export function tokenTotals(telemetry: Pick<RunTelemetry, 'runs'>): TokenTotals
export function tokenTotals(telemetry: Pick<RunTelemetry, 'runs'> | null | undefined): TokenTotals | null
export function tokenTotals(telemetry: Pick<RunTelemetry, 'runs'> | null | undefined): TokenTotals | null {
  if (!telemetry) return null
  const totals: TokenTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: null, runs: telemetry.runs.length, responses: 0 }
  for (const { performance } of telemetry.runs) {
    if (!performance) continue
    totals.input = plus(totals.input, performance.input)
    totals.output = plus(totals.output, performance.output)
    totals.cacheRead = plus(totals.cacheRead, performance.cacheRead)
    totals.cacheWrite = plus(totals.cacheWrite, performance.cacheWrite)
    totals.responses += performance.responses ?? 0
    if (performance.estimatedUsd.value !== null) totals.costUsd = (totals.costUsd ?? 0) + performance.estimatedUsd.value
  }
  totals.total = totals.input + totals.output + totals.cacheRead + totals.cacheWrite
  return totals
}

/** Attribute parent-only usage to the run's recorded binding, not individual responses or helper usage. */
export function tokenTotalsByModel(
  telemetry: Pick<RunTelemetry, 'runs'> | null | undefined,
  metadata: readonly Pick<RunSummary, 'id' | 'model' | 'harness' | 'onClaudeCode'>[],
) {
  const byId = new Map(metadata.map((run) => [run.id, run]))
  const groups = new Map<string, { model: string | null; harness: string | null; runs: RunTelemetry['runs'] }>()
  for (const run of telemetry?.runs ?? []) {
    const recorded = byId.get(run.runId)
    const model = recorded?.model?.trim() || null
    const harness = recorded?.onClaudeCode ? 'claude' : recorded?.harness?.trim() || null
    const key = JSON.stringify([model, harness])
    const group = groups.get(key) ?? { model, harness, runs: [] }
    group.runs.push(run)
    groups.set(key, group)
  }
  return [...groups.values()]
    .map(({ model, harness, runs }) => ({ model, harness, totals: tokenTotals({ runs }) }))
    .sort((a, b) => b.totals.total - a.totals.total)
}

export const formatUsd = (value: number | null): string => (value === null ? '—' : `$${value < 1 ? value.toFixed(3) : value.toFixed(2)}`)

/** Count, size, newest and oldest of the backups kept, from `backup.list`. */
export function backupSummary(backups: readonly { at: number; bytes: number }[]) {
  const times = backups.map((backup) => backup.at)
  return {
    count: backups.length,
    bytes: backups.reduce((sum, backup) => sum + backup.bytes, 0),
    newest: times.length ? Math.max(...times) : null,
    oldest: times.length ? Math.min(...times) : null,
  }
}
