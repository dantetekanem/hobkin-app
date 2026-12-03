/**
 * A pull request's merge as the host last read it from its code host (host/src/review/pull-merge.ts): whether it
 * conflicts, is behind or is held, and how its CI stands. The host sends it beside the review's status until the shared
 * status carries it, so it is read here with care: anything malformed is no merge at all. Pure.
 */
import type { ReviewStatus } from '#shared/review/status.ts'

/** What its code host says of merging it now; `unknown` while the code host works it out, as right after a push. */
export type MergeState = 'clean' | 'conflicts' | 'behind' | 'blocked' | 'draft' | 'unknown'

/** Its CI, the checks at its head: none reported, some still running, all passed, or some failed, by name. */
export interface PullCi {
  state: 'none' | 'running' | 'passed' | 'failed'
  total: number
  running: number
  failed: string[]
}

/** A pull request's merge as one read of its code host said it. `state` is null when it could not be read, and `unread` says why. */
export interface PullMerge {
  head: string | null
  base: string | null
  state: MergeState | null
  ci: PullCi | null
  unread?: string
}

const STATES: ReadonlySet<string> = new Set(['clean', 'conflicts', 'behind', 'blocked', 'draft', 'unknown'])
const CI_STATES: ReadonlySet<string> = new Set(['none', 'running', 'passed', 'failed'])

const isRecord = (value: unknown): value is Record<string, unknown> => value != null && typeof value === 'object'
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string'
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

function ciOf(value: unknown): PullCi | null | undefined {
  if (value === null) return null
  if (!isRecord(value) || !CI_STATES.has(value.state as string) || !count(value.total) || !count(value.running)) return undefined
  if (!Array.isArray(value.failed) || !value.failed.every((name) => typeof name === 'string')) return undefined
  return { state: value.state as PullCi['state'], total: value.total, running: value.running, failed: value.failed }
}

/** The merge the host said beside a pull request's status, or null when it said none, or nothing this window can read. */
export function pullMergeOf(status: ReviewStatus | null | undefined): PullMerge | null {
  const said = (status as { merge?: unknown } | null | undefined)?.merge
  if (!isRecord(said) || !textOrNull(said.head) || !textOrNull(said.base)) return null
  if (said.state !== null && !STATES.has(said.state as string)) return null
  const ci = ciOf(said.ci)
  if (ci === undefined || (said.unread !== undefined && typeof said.unread !== 'string')) return null
  return { head: said.head, base: said.base, state: said.state as MergeState | null, ci, ...(typeof said.unread === 'string' ? { unread: said.unread } : {}) }
}
