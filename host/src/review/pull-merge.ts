/**
 * Whether a pull request's code host would merge it now (the user, 2026-12-02: "it should know is conflict/stale ... it
 * should also know if actions/ci is ready too"). It is read once when its review opens, looks again or is built again,
 * so the review says it before any press. It only advises: the code host enforces its own rules when it merges, and a
 * read that fails is said as such, never taken for a refusal.
 */
import type { HostedChecks } from '../../../packages/change-review/src/types.ts'

/**
 * What its code host says of merging it now: `clean`; `conflicts` with its base; `behind` its base, which wants it up to
 * date first; `blocked` by branch protection, as for required checks or reviews; a `draft`; or `unknown` while the code
 * host works it out, as it does right after a push.
 */
export type MergeState = 'clean' | 'conflicts' | 'behind' | 'blocked' | 'draft' | 'unknown'

/** Its CI, the checks at its head: none reported, some still running, all passed, or some failed, by name. */
export interface PullCi {
  state: 'none' | 'running' | 'passed' | 'failed'
  total: number
  running: number
  failed: string[]
}

/** A pull request's merge, as one read of its code host says it. */
export interface PullMerge {
  /** When it was read, as an ISO time. */
  at: string
  /** The commit its code host says it is at, and the branch it merges into. */
  head: string | null
  base: string | null
  /** Null when it could not be read, and `unread` says why. */
  state: MergeState | null
  /** Null when its checks could not be read. */
  ci: PullCi | null
  unread?: string
}

/** What `gh pr view --json` is asked for it: the same read an explicit merge makes before it merges. */
export const PULL_VIEW_FIELDS = 'headRefOid,headRefName,baseRefName,isDraft,mergeable,mergeStateStatus,statusCheckRollup'

/** A pull request on GitHub as `gh pr view --json` answers those fields. */
export interface PullView {
  headRefOid?: string
  headRefName?: string
  baseRefName?: string
  isDraft?: boolean
  mergeable?: string
  mergeStateStatus?: string
  statusCheckRollup?: unknown[]
}

type CheckEnd = 'passed' | 'failed' | 'running'

/** How a check ended, or that it has not: a check run says its conclusion once it completed, and a commit status its state. */
function endOf(check: { conclusion?: unknown; state?: unknown; status?: unknown }): CheckEnd {
  const said = String(check.conclusion || check.state || check.status || '').toUpperCase()
  if (said === 'SUCCESS' || said === 'NEUTRAL' || said === 'SKIPPED') return 'passed'
  return /FAIL|ERROR|CANCEL|TIMED_OUT|ACTION_REQUIRED|STALE/.test(said) ? 'failed' : 'running'
}

/** CI from its checks, each by its name and how it ended. A failure is said even while others still run. */
function ciOf(checks: readonly { name: string; end: CheckEnd }[]): PullCi {
  const failed = [...new Set(checks.filter((check) => check.end === 'failed').map((check) => check.name))]
  const running = checks.filter((check) => check.end === 'running').length
  const state = checks.length === 0 ? 'none' : failed.length ? 'failed' : running ? 'running' : 'passed'
  return { state, total: checks.length, running, failed }
}

const isCheck = (value: unknown): value is Record<string, unknown> => value != null && typeof value === 'object'

/** A pull request on GitHub, as `gh pr view` says it with `PULL_VIEW_FIELDS`. */
export function mergeOfView(view: PullView, at: string): PullMerge {
  const status = String(view.mergeStateStatus ?? '').toUpperCase()
  const mergeable = String(view.mergeable ?? '').toUpperCase()
  const state: MergeState =
    mergeable === 'CONFLICTING' || status === 'DIRTY'
      ? 'conflicts'
      : status === 'BEHIND'
        ? 'behind'
        : status === 'BLOCKED'
          ? 'blocked'
          : view.isDraft || status === 'DRAFT'
            ? 'draft'
            : mergeable === 'UNKNOWN' || status === 'UNKNOWN' || !status
              ? 'unknown'
              : 'clean'
  const rollup = (Array.isArray(view.statusCheckRollup) ? view.statusCheckRollup : []).filter(isCheck)
  const ci = ciOf(rollup.map((check) => ({ name: String(check.name || check.context || 'a check'), end: endOf(check) })))
  return { at, head: view.headRefOid ?? null, base: view.baseRefName ?? null, state, ci }
}

/** A pull request on a named code host, from its API's pull, which answers as GitHub's REST API does, and its check runs. */
export function mergeOfPull(
  pull: { mergeable?: boolean | null; mergeable_state?: string; draft?: boolean; head?: { sha?: string }; base?: { ref?: string } },
  checks: HostedChecks | null,
  at: string,
): PullMerge {
  const status = String(pull.mergeable_state ?? '').toLowerCase()
  const state: MergeState =
    pull.mergeable === false || status === 'dirty'
      ? 'conflicts'
      : status === 'behind'
        ? 'behind'
        : status === 'blocked'
          ? 'blocked'
          : pull.draft || status === 'draft'
            ? 'draft'
            : pull.mergeable == null || status === 'unknown' || !status
              ? 'unknown'
              : 'clean'
  const ci = checks?.status === 'available' ? ciOf(checks.checks.map((check) => ({ name: check.name, end: endOf(check) }))) : null
  return { at, head: pull.head?.sha ?? null, base: pull.base?.ref ?? null, state, ci }
}

/** A merge hobkin could not read: why, and nothing else about it. */
export const unreadMerge = (why: string, at: string): PullMerge => ({ at, head: null, base: null, state: null, ci: null, unread: why })

/** Whether two reads say the same, whenever each was made. */
export const sameMerge = (a: PullMerge | undefined, b: PullMerge): boolean => a != null && JSON.stringify({ ...a, at: '' }) === JSON.stringify({ ...b, at: '' })
