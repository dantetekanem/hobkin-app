import { unavailableCi, type ReviewCi } from '#shared/review/ci.ts'
import type { ReviewTarget } from '#shared/review/ids.ts'
import { readCiJob, type CiJob } from '../../../packages/change-review/src/ci-receipts.ts'
import type { HostedChecks } from '../../../packages/change-review/src/types.ts'
import type { HostApi } from './code-hosts.ts'
import type { GhCall } from './gh.ts'

/** Whether CI passed at a commit, and whether it is still to come there, as the change review reads hosted checks. */
export { checksPending, ciPassedAtHead } from '../../../packages/change-review/src/hosted-checks.ts'

type PullTarget = Extract<ReviewTarget, { kind: 'pull' }>

const FULL_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

/** The most of a job's log read, from its end, and the most jobs read at one commit. */
const LOG_MOST = 5 * 1024 * 1024
const JOBS_MOST = 20
/**
 * Each GitHub Actions job's log, read once for the life of the host into what it says (spec 087): a finished job's log
 * does not change. Keyed by the repository and the job.
 */
const jobsRead = new Map<string, CiJob>()

/** A completed GitHub Actions job at the commit, from its check run: its id is the job's. */
interface DoneJob {
  id: number
  name: string
  url: string
  conclusion: string | null
}

/**
 * What each completed GitHub Actions job at the commit ran, read from its log through gh, at most 20 jobs and the last
 * 5 MB of each. A log gh cannot give is left out; nothing here fails the checks it reads.
 */
async function ciJobsOf(target: PullTarget, done: readonly DoneJob[], gh: GhCall): Promise<CiJob[]> {
  const jobs: CiJob[] = []
  for (const run of done.slice(0, JOBS_MOST)) {
    const key = `${target.owner}/${target.repo}#${run.id}`
    const kept = jobsRead.get(key)
    if (kept) {
      jobs.push(kept)
      continue
    }
    try {
      const path = `repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/actions/jobs/${run.id}/logs`
      const result = await gh(['api', '--method', 'GET', path], undefined, { timeoutMs: 20_000 })
      if (result.kind !== 'done') continue
      const log = result.stdout.length > LOG_MOST ? result.stdout.slice(-LOG_MOST) : result.stdout
      const job = readCiJob({ name: run.name, url: run.url, conclusion: run.conclusion, log })
      jobsRead.set(key, job)
      jobs.push(job)
    } catch {
      // This job's log is left unread.
    }
  }
  return jobs
}

/**
 * One bounded snapshot, not required-check completeness. A pull request on GitHub is read through gh; one on a named
 * code host through that host's API, which answers GitHub's paths. On GitHub, each completed GitHub Actions job's log
 * says which test files it ran and how each went (`ci`, spec 087).
 */
export async function pullChecks({
  target,
  head,
  gh,
  apiOf,
  github,
  priority,
  logs = true,
}: {
  target: PullTarget
  head: string
  gh?: GhCall
  apiOf?: (target: PullTarget) => HostApi | null
  /** Optional shared GitHub REST client for ETag/coalescing/rate-limit protection. */
  github?: HostApi
  priority?: 'interactive' | 'background'
  logs?: boolean
}): Promise<HostedChecks> {
  const unknown = (reason: string): HostedChecks => ({ status: 'unknown', headSha: head, checks: [], truncated: false, reason })
  const where = target.host ?? 'GitHub'
  if (!target.host && !gh && !github) return unknown('GitHub CLI is unavailable.')
  if (!FULL_SHA.test(head)) return unknown('An exact commit SHA is required.')
  const path = `repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/commits/${head}/check-runs?per_page=100`

  try {
    let stdout: string
    if (target.host) {
      const api = apiOf?.(target)
      if (!api) return unknown(`Hosted checks are unavailable for ${target.host}.`)
      stdout = await api({ path, ...(priority ? { priority } : {}) })
    } else if (github) {
      stdout = await github({ path, ...(priority ? { priority } : {}) })
    } else {
      const result = await gh!(['api', '--method', 'GET', path], undefined, { timeoutMs: 10_000 })
      if (result.kind !== 'done') return unknown(`GitHub checks could not be read (${result.kind}).`)
      stdout = result.stdout
    }

    // Reject unexpected responses rather than turn a partial/malformed result into apparent green CI.
    if (stdout.length > 2_000_000) return unknown(`${where} checks response exceeded the evidence limit.`)
    const data = JSON.parse(stdout)
    if (!Number.isSafeInteger(data?.total_count) || data.total_count < 0 || !Array.isArray(data.check_runs) || data.check_runs.length > 100 || data.total_count < data.check_runs.length) return unknown(`${where} checks response was malformed.`)
    const checks: HostedChecks['checks'] = []
    const done: DoneJob[] = []
    for (const run of data.check_runs) {
      if (!run || typeof run.name !== 'string' || !run.name || typeof run.status !== 'string' || !run.status || !(run.conclusion === null || typeof run.conclusion === 'string') || typeof run.head_sha !== 'string' || !FULL_SHA.test(run.head_sha)) return unknown(`${where} checks response was malformed.`)
      checks.push({ name: run.name.slice(0, 240), status: run.status.slice(0, 80), conclusion: run.conclusion?.slice(0, 80) ?? null, headSha: run.head_sha })
      // A GitHub Actions check run is a job, by the same id: its log says which tests it ran.
      const actions = run.app?.slug === 'github-actions' && run.status === 'completed' && Number.isSafeInteger(run.id) && run.head_sha === head
      if (actions) done.push({ id: run.id, name: run.name.slice(0, 240), url: typeof run.html_url === 'string' ? run.html_url : '', conclusion: run.conclusion ?? null })
    }
    const ci = logs && !target.host && gh && done.length ? await ciJobsOf(target, done, gh) : []
    return { status: 'available', headSha: head, checks, truncated: data.total_count > checks.length, ...(ci.length ? { ci } : {}) }
  } catch {
    return unknown(`${where} checks could not be read.`)
  }
}

/** The lightweight status poll: no job logs or assessment work. */
export async function readCiStatus(options: Parameters<typeof pullChecks>[0]): Promise<ReviewCi> {
  const { head } = options
  const checks = await pullChecks({ ...options, logs: false })
  const unknown = unavailableCi(head)
  if (checks.status !== 'available') return unknown
  if (checks.headSha !== head || checks.checks.some((check) => check.headSha !== head)) return { ...unknown, state: 'stale' }
  if (checks.truncated) return unknown
  const total = checks.checks.length
  const running = checks.checks.filter((check) => check.status !== 'completed').length
  const failures = ['failure', 'timed_out', 'action_required', 'cancelled', 'stale', 'startup_failure']
  const failed = checks.checks
    .filter((check) => check.status === 'completed' && failures.includes(check.conclusion ?? ''))
    .map((check) => check.name)
  const allPassed = checks.checks.every((check) => check.status === 'completed' && ['success', 'neutral', 'skipped'].includes(check.conclusion ?? ''))
    && checks.checks.some((check) => check.conclusion === 'success')

  const counts = { head, total, running, failed }
  if (failed.length) return { ...counts, state: 'failed' }
  if (!total || running) return { ...counts, state: 'pending' }
  return { ...counts, state: allPassed ? 'passed' : 'unavailable' }
}
