import type { GitHubIssue, GitHubState } from '../protocol.ts'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { PullEntry, PullSections } from './pull-reviews.ts'
import type { ProjectTab } from './project-filter.ts'
import type { CollectionDestination } from '#shared/protocol/ui-drive-collection.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import { workAgain } from './issue-work.ts'

/** No URL, selector or callback comes from the client. These are the exact semantic destinations that can be handed off. */
export type GitHubNavigation =
  | { tab: 'pulls' | 'issues'; project?: string; order?: 'oldest' | 'newest'; action: 'list' }
  | { tab: 'pulls'; repo: string; number: number; head: string; action: 'open' | 'review' | 'start' | 'retry' }
  | { tab: 'issues'; repo: string; number: number; action: 'open' | 'queue' | 'follow-up' | 'close'; reason?: 'completed' | 'not-planned' }

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
/** A successfully published slice, not a retained, disconnected, or being-refreshed list. A fake script host is still
 * allowed to draw its explicitly labelled samples; callers performing a handoff must establish live admission. */
export const currentGitHubLists = (state: GitHubState) => state.connection === 'connected' && !state.refreshing && state.error === null && !!state.refreshedAt

export function exactPull(sections: PullSections, { repo, number, head, action }: Extract<GitHubNavigation, { tab: 'pulls'; repo: string }>): PullEntry | null {
  if (!/^[a-f0-9]{40}$/.test(head)) return null
  const candidates = [...sections.requested, ...sections.mine, ...sections.reviewed].filter(row => sameRepo(row.repo, repo) && row.number === number)
  if (candidates.length !== 1) return null
  const entry = candidates[0]!
  const target = entry.id ? targetOfReviewId(entry.id) : null
  if (target?.kind !== 'pull' || target.host || !sameRepo(`${target.owner}/${target.repo}`, repo) || target.number !== number || reviewIdOf(target) !== entry.id) return null
  const reviewedHead = entry.ai.state === 'ready' && entry.ai.row.item.id === entry.id ? entry.ai.row.item.head : undefined
  if ((entry.pull ? entry.pull.head : reviewedHead) !== head) return null
  if (entry.pull) {
    const fromUrl = targetOfReviewId(entry.pull.url)
    if (!fromUrl || reviewIdOf(fromUrl) !== entry.id || entry.pull.url.toLowerCase() !== `https://github.com/${repo.toLowerCase()}/pull/${number}`) return null
  }
  switch (action) {
    case 'review': if (reviewedHead !== head) return null; break
    case 'start': if (!entry.pull || entry.ai.state !== 'none') return null; break
    case 'retry': if (!entry.pull || entry.ai.state !== 'failed') return null; break
  }
  return entry
}

export function exactIssue(issues: readonly GitHubIssue[], { repo, number, action }: Extract<GitHubNavigation, { tab: 'issues'; repo: string }>): GitHubIssue | null {
  const candidates = issues.filter(row => sameRepo(row.repo, repo) && row.number === number)
  if (candidates.length !== 1) return null
  const issue = candidates[0]!
  if (issue.url.toLowerCase() !== `https://github.com/${repo.toLowerCase()}/issues/${number}`) return null
  if (action === 'queue' && issue.work !== null) return null
  if (action === 'follow-up' && !workAgain(issue.work)) return null
  // Close is never initiated by the shell. The current native row's close flow owns reason/decline and confirmation.
  return issue
}

export function exactProject(projects: readonly ProjectTab[], project?: string): boolean {
  return project === undefined || projects.filter(row => row.slug === project).length === 1
}

type ListSelection = { tab: 'pulls' | 'issues'; project: string | null; order: 'newest' | 'oldest' }

/** A list destination is not a row or operation. Resolve it only from the same publication and project list the screen draws. */
export function githubListDestination(target: CollectionDestination, github: GitHubState, hasHost: boolean, work: readonly WorkProject[] | undefined, projects: readonly ProjectTab[]): ListSelection | null {
  const tab = target.collection === 'github.pulls.v1' ? 'pulls' : target.collection === 'github.issues.v1' ? 'issues' : null
  if (target.integration !== 'github' || target.screen !== 'github' || !tab || !hasHost || !currentGitHubLists(github)) return null
  if (target.order !== 'newest' && target.order !== 'oldest') return null
  if (target.project !== null && (!work || work.filter(row => row.slug === target.project).length !== 1 || !exactProject(projects, target.project))) return null
  return { tab, project: target.project, order: target.order }
}

/** Read only the committed controls; never turn a hidden or mismatched DOM into a successful acknowledgement. */
export function inspectGitHubList(root: HTMLElement, wanted: ListSelection, canonical: ListSelection, shownProject: string | null, projects: readonly ProjectTab[], usable: (node: Element | null | undefined) => boolean): 'selected' | 'different' | 'unavailable' {
  const unique = (selector: string) => {
    const matches = root.querySelectorAll(selector)
    return matches.length === 1 ? matches[0]! : null
  }
  const tab = (value: ListSelection['tab']) => unique(`[id="github-tab-${value}"][role="tab"][aria-controls="github-panel-${value}"]`)
  const panel = (value: ListSelection['tab']) => unique(`[id="github-panel-${value}"][role="tabpanel"][aria-labelledby="github-tab-${value}"]`)
  const order = (value: ListSelection['order']) => unique(`[role="radio"][data-order="${value}"]`)
  const projectControls = [...root.querySelectorAll('[role="radio"][data-github-project]')]
  const project = (value: string | null) => {
    const matches = projectControls.filter(node => node.getAttribute('data-github-project') === (value ?? ''))
    return matches.length === 1 ? matches[0]! : null
  }
  if (!usable(tab(wanted.tab)) || !usable(tab(canonical.tab)) || !usable(order(wanted.order)) || !usable(order(canonical.order))) return 'unavailable'
  if (!usable(panel(canonical.tab)) || !panel(wanted.tab)) return 'unavailable'
  if (tab(canonical.tab)?.getAttribute('aria-selected') !== 'true' || root.querySelectorAll('[role="tab"][aria-selected="true"]').length !== 1) return 'unavailable'
  if (order(canonical.order)?.getAttribute('aria-checked') !== 'true' || root.querySelectorAll('[data-order][aria-checked="true"]').length !== 1) return 'unavailable'
  if (projects.length) {
    if (!usable(project(wanted.project)) || !usable(project(shownProject)) || project(shownProject)?.getAttribute('aria-checked') !== 'true' || projectControls.filter(node => node.getAttribute('aria-checked') === 'true').length !== 1) return 'unavailable'
  } else if (projectControls.length || wanted.project !== null || shownProject !== null) return 'unavailable'
  if (canonical.tab === wanted.tab && canonical.project === wanted.project && shownProject === wanted.project && canonical.order === wanted.order) return 'selected'
  return 'different'
}
