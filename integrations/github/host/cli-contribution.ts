import { Unavailable } from '#host/commands.ts'
import type { WorkState } from '#shared/protocol/work.ts'
import { pullStacks } from '#shared/review/pull-stacks.ts'
import { targetOfReviewId, pullUrl } from '#shared/review/ids.ts'
import type { ReviewList } from '#shared/review/status.ts'
import { rowsOf } from '../../../ui/src/features/work/ai-reviews.ts'
import type { GitHubState, GitHubIssue, GitHubPull } from '../protocol.ts'
import { plainWords } from './github.ts'
import { arrangePulls, orderIssues, type PullUnit } from '../window/page-order.ts'
import { pullSections, type PullEntry } from '../window/pull-reviews.ts'
import { pageIn, projectTabs } from '../window/project-filter.ts'
import { issueMenu, placeOnWork } from '../window/issue-work.ts'
import { CLOSE_REASONS, closeWarning } from '../window/issue-close.ts'

export const GITHUB_CONTRIBUTIONS = ['github.pulls.v1', 'github.issues.v1'] as const
export type GitHubContributionId = typeof GITHUB_CONTRIBUTIONS[number]
export type GitHubContributionRequest = {
  id: GitHubContributionId
  op: 'list' | 'show'
  project?: string
  order?: 'newest' | 'oldest'
  repo?: string
  number?: number
  head?: string
}

const repoPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const validRepo = (repo: string) => repoPattern.test(repo) && !repo.includes('..')
const headPattern = /^[0-9a-f]{40}$/

/** Strict, closed v1 requests; not a command-name/args proxy. */
export function isGitHubContributionRequest(value: unknown): value is GitHubContributionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  if (!GITHUB_CONTRIBUTIONS.some(id => id === r.id)) return false
  if (r.op === 'list') return Object.keys(r).every(k => ['id', 'op', 'project', 'order'].includes(k))
    && (r.project === undefined || (typeof r.project === 'string' && /^[A-Za-z0-9_.-]{1,200}$/.test(r.project)))
    && (r.order === undefined || r.order === 'newest' || r.order === 'oldest')
  if (r.op !== 'show' || typeof r.repo !== 'string' || r.repo.length > 200 || !validRepo(r.repo)
    || typeof r.number !== 'number' || !Number.isSafeInteger(r.number) || r.number < 1 || r.number > 1_000_000_000) return false
  return r.id === 'github.pulls.v1'
    ? Object.keys(r).every(k => ['id', 'op', 'repo', 'number', 'head'].includes(k)) && typeof r.head === 'string' && headPattern.test(r.head)
    : Object.keys(r).every(k => ['id', 'op', 'repo', 'number'].includes(k))
}

/** Only publish the identity/action facts, never a review artifact or arbitrary command args. */
function pullOf(entry: PullEntry, reviews: ReviewList | null) {
  const target = entry.id ? targetOfReviewId(entry.id) : null
  const github = target?.kind === 'pull' && !target.host ? target : null
  const repo = entry.pull?.repo ?? (github ? `${github.owner}/${github.repo}` : entry.repo)
  const number = entry.pull?.number ?? github?.number ?? entry.number
  const exact = github && `${github.owner}/${github.repo}` === repo.toLowerCase() && github.number === number
  const rawStoredHead = reviews?.reviews.find(row => row.kind === 'pull' && row.id === entry.id)?.head ?? null
  const storedHead = rawStoredHead && headPattern.test(rawStoredHead) ? rawStoredHead : null
  const rawHead = entry.pull ? entry.pull.head ?? null : storedHead
  const head = rawHead && headPattern.test(rawHead) ? rawHead : null
  const ai = entry.ai.state
  return {
    repo, number, head, title: plainWords(entry.title, 512),
    url: exact && github ? pullUrl(github) : null,
    reviewId: exact && head && headPattern.test(head) ? entry.id : null,
    ai, aiOnly: !entry.pull, reviewHead: storedHead, size: entry.size,
    ...(entry.pull ? { updatedAt: entry.pull.updatedAt, review: entry.pull.review, checks: entry.pull.checks, draft: entry.pull.draft } : {}),
  }
}

function unitOf(unit: PullUnit, reviews: ReviewList | null) {
  if (unit.kind === 'pull') return { ...unit, entry: pullOf(unit.entry, reviews) }
  return { ...unit, base: unit.base ? plainWords(unit.base, 256) : null, layers: unit.layers.map(layer => ({ ...layer, entry: pullOf(layer.entry, reviews) })) }
}

function issueOf(issue: GitHubIssue, work: WorkState | null) {
  const place = issue.work ? placeOnWork(work, issue.work.slug, issue.work.item) : null
  const url = `https://github.com/${issue.repo}/issues/${issue.number}`
  // Match the window: only an open or merged PR is actionable, and only a canonical GitHub URL is published.
  const pr = issue.work && ['pr', 'merged'].includes(issue.work.state) && issue.work.pr
    ? targetOfReviewId(issue.work.pr) : null
  const prUrl = pr?.kind === 'pull' && !pr.host ? pullUrl(pr) : null
  return {
    repo: issue.repo, number: issue.number, title: plainWords(issue.title, 512), url: validRepo(issue.repo) && issue.url.toLowerCase() === url.toLowerCase() ? url : null, labels: issue.labels.slice(0, 100).map(label => plainWords(label, 100)),
    updatedAt: issue.updatedAt, authored: issue.authored, assigned: issue.assigned,
    work: issue.work ? { slug: issue.work.slug, project: issue.work.project, item: issue.work.item, state: issue.work.state, deploy: issue.work.deploy ?? null, pr: prUrl } : null, place,
    actions: issueMenu(issue.work, { added: false, onWork: place !== null && place.on !== 'merging', pr: prUrl !== null }),
    close: { reasons: CLOSE_REASONS.map(({ value }) => value), warning: closeWarning(issue.work) },
  }
}

/** A projection of already available state. No gh calls, review preparation, work actions or browser opens. */
export function githubContribution(request: GitHubContributionRequest, github: GitHubState, reviews: ReviewList | null, reviewError: string | null, work: WorkState | null) {
  if (!isGitHubContributionRequest(request)) throw new Unavailable('Invalid GitHub contribution request.')
  const order = request.order ?? 'newest'
  // Only actual repository/number identities can enter stack keys or action addresses. Never propagate a queried or credential-bearing URL.
  const exactPull = (pull: GitHubPull) => validRepo(pull.repo) && Number.isSafeInteger(pull.number) && pull.number > 0 && pull.url.toLowerCase() === `https://github.com/${pull.repo}/pull/${pull.number}`.toLowerCase()
  const safePull = (pull: GitHubPull) => ({ ...pull, head: pull.head && headPattern.test(pull.head) ? pull.head : undefined })
  const listed = { reviews: github.reviews.filter(exactPull).map(safePull), pulls: github.pulls.filter(exactPull).map(safePull) }
  const sections = pullSections(listed, rowsOf(reviews), { most: Infinity, reviewError })
  const all = { sections, issues: github.issues.filter(issue => validRepo(issue.repo) && Number.isSafeInteger(issue.number) && issue.number > 0 && issue.url.toLowerCase() === `https://github.com/${issue.repo}/issues/${issue.number}`.toLowerCase()) }
  const projects = projectTabs((work?.projects ?? []).filter(project => project.repo && validRepo(project.repo)), all).map(tab => ({ ...tab, label: plainWords(tab.label, 256) }))
  const project = request.project ? projects.find(tab => tab.slug === request.project) : null
  if (request.project && !project) throw new Unavailable('The exact GitHub project is not available.')
  const shown = pageIn(all, project ?? null)
  const { id } = request
  const base = { id, connection: github.connection, sample: github.sample, refreshing: github.refreshing, error: github.error ? 'GitHub could not complete its last read.' : null, refreshedAt: github.refreshedAt, more: github.more, reviewError: reviewError ? 'AI review list unavailable.' : null, projects, project: project?.slug ?? null, order }
  if (id === 'github.pulls.v1') {
    if (request.op === 'show') {
      // Show can identify any cached AI-only row, not only the eight displayed in the list.
      const matches = Object.values(all.sections).flat().map(entry => pullOf(entry, reviews)).filter(p => p.repo.toLowerCase() === request.repo!.toLowerCase() && p.number === request.number && p.head === request.head && p.reviewId)
      if (matches.length !== 1) throw new Unavailable('The exact GitHub pull request and head are not available.')
      return { ...base, pull: matches[0]! }
    }
    const places = pullStacks([...listed.reviews, ...listed.pulls])
    const arranged = arrangePulls(shown.sections, places, order)
    return { ...base, pulls: { requested: arranged.requested.map(unit => unitOf(unit, reviews)), mine: arranged.mine.map(unit => unitOf(unit, reviews)), reviewed: arranged.reviewed.map(unit => unitOf(unit, reviews)) } }
  }
  if (request.op === 'show') {
    const matches = shown.issues.filter(issue => issue.repo.toLowerCase() === request.repo!.toLowerCase() && issue.number === request.number)
    if (matches.length !== 1) throw new Unavailable('The exact GitHub issue is not available.')
    return { ...base, issue: issueOf(matches[0]!, work) }
  }
  return { ...base, issues: orderIssues(shown.issues, order).map(issue => issueOf(issue, work)) }
}
