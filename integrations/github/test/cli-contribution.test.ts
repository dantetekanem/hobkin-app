import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewList } from '#shared/review/status.ts'
import type { WorkState } from '#shared/protocol/work.ts'
import { GITHUB_UNKNOWN, type GitHubState, type GitHubPull, type GitHubIssue } from '../protocol.ts'
import { githubContribution, isGitHubContributionRequest } from '../host/cli-contribution.ts'

const HEAD_A = 'a'.repeat(40), HEAD_B = 'b'.repeat(40)
const pull = (repo: string, number: number, head: string, time: number, baseBranch = 'main', headBranch = `topic-${number}`): GitHubPull => ({ repo, number, head, title: 'Same title', labels: [], updatedAt: new Date(time).toISOString(), url: `https://github.com/${repo}/pull/${number}`, author: 'fixture', draft: false, review: 'waiting', checks: 'none', baseBranch, headBranch })
const issue = (repo: string, number: number, time: number, work?: GitHubIssue['work']): GitHubIssue => ({ repo, number, title: 'Same title', labels: [], updatedAt: new Date(time).toISOString(), url: `https://github.com/${repo}/issues/${number}`, assigned: true, authored: false, work })
const state: GitHubState = { ...GITHUB_UNKNOWN, connection: 'connected', reviews: [pull('org/alpha', 8, HEAD_B, 300, 'topic-7'), pull('org/beta', 7, HEAD_B, 200), pull('org/alpha', 7, HEAD_A, 100)], pulls: [pull('org/alpha', 7, HEAD_A, 100)], issues: [issue('org/alpha', 7, 300, { slug: 'alpha', project: 'Alpha', item: 'item-a', pr: null, state: 'doing' }), issue('org/beta', 7, 100, { slug: 'beta', project: 'Beta', item: 'item-b', pr: null, state: 'done' })] }
const reviewList: ReviewList = { reviews: [{ id: 'pr:org/beta/99', kind: 'pull', title: 'Reviewed only', project: 'different display project', head: HEAD_B, state: 'ready', phase: null, error: null, updatedAt: new Date(500).toISOString() }] }
const work = { projects: [{ slug: 'alpha', name: 'Alpha', repo: 'org/alpha', state: 'chosen', priority: 'P0' }], queue: [{ key: 'item:alpha:item-a' }], finished: [] } as unknown as WorkState
const read = (request: Parameters<typeof githubContribution>[0]) => githubContribution(request, state, reviewList, null, work)

test('pull contribution projects the actual lists and stack layers, ordered by the same native model', () => {
  const newest = read({ id: 'github.pulls.v1', op: 'list' })
  const oldest = read({ id: 'github.pulls.v1', op: 'list', order: 'oldest' })
  assert.ok('pulls' in newest && newest.pulls && 'pulls' in oldest && oldest.pulls)
  const nums = (units: typeof newest.pulls.requested) => units.map(u => u.kind === 'stack' ? u.layers.map(l => l.entry.number) : u.entry.number)
  assert.deepEqual(nums(newest.pulls.requested), [[7, 8], 7])
  // Stack oldest layer is older, so it stays first under oldest, too.
  assert.deepEqual(nums(oldest.pulls.requested), [[7, 8], 7])
  assert.deepEqual(newest.pulls.mine, [])
  assert.deepEqual(nums(newest.pulls.reviewed), [99])
  const filtered = read({ id: 'github.pulls.v1', op: 'list', project: 'alpha' })
  assert.ok('pulls' in filtered && filtered.pulls)
  assert.deepEqual(nums(filtered.pulls.requested), [[7, 8]])
  assert.deepEqual(filtered.pulls.reviewed, [])
  assert.throws(() => read({ id: 'github.pulls.v1', op: 'list', project: 'missing' }), /exact GitHub project/)
})

test('pull lookups require both repository and the exact full head and give distinct review vs external identities', () => {
  const alpha = read({ id: 'github.pulls.v1', op: 'show', repo: 'ORG/Alpha', number: 7, head: HEAD_A })
  const beta = read({ id: 'github.pulls.v1', op: 'show', repo: 'org/beta', number: 7, head: HEAD_B })
  assert.ok('pull' in alpha && alpha.pull && 'pull' in beta && beta.pull)
  assert.deepEqual([alpha.pull.reviewId, alpha.pull.url], ['pr:org/alpha/7', 'https://github.com/org/alpha/pull/7'])
  assert.deepEqual([beta.pull.reviewId, beta.pull.head], ['pr:org/beta/7', HEAD_B])
  assert.throws(() => read({ id: 'github.pulls.v1', op: 'show', repo: 'org/alpha', number: 7, head: HEAD_B }), /exact GitHub pull/)
  const reviewed = read({ id: 'github.pulls.v1', op: 'show', repo: 'org/beta', number: 99, head: HEAD_B })
  assert.ok('pull' in reviewed && reviewed.pull)
  assert.equal(reviewed.pull.repo, 'org/beta')
})

test('issue lookup exposes native queue/follow-up eligibility and close warning without mutation', () => {
  const running = read({ id: 'github.issues.v1', op: 'show', repo: 'org/alpha', number: 7 })
  const done = read({ id: 'github.issues.v1', op: 'show', repo: 'org/beta', number: 7 })
  assert.ok('issue' in running && running.issue && 'issue' in done && done.issue)
  assert.deepEqual(running.issue.actions, ['work', 'github', 'close'])
  assert.match(running.issue.close.warning!, /run stops/)
  assert.deepEqual(running.issue.close.reasons, ['completed', 'not-planned'])
  assert.deepEqual(done.issue.actions, ['again', 'github', 'close'])
  assert.equal(done.issue.close.warning, null)
  assert.throws(() => read({ id: 'github.issues.v1', op: 'show', repo: 'org/missing', number: 7 }), /exact GitHub issue/)
})

test('collection does not project queried URLs, invalid heads, or raw service errors', () => {
  const unsafe = { ...state, error: 'Bearer secret', reviews: [{ ...state.reviews[0]!, url: state.reviews[0]!.url + '?token=secret' }, { ...state.reviews[1]!, head: 'secret' }], pulls: [], issues: [{ ...state.issues[0]!, url: 'https://user:secret@github.com/org/alpha/issues/7' }] }
  const list = githubContribution({ id: 'github.pulls.v1', op: 'list' }, unsafe, null, 'token=secret', work)
  assert.ok('pulls' in list && list.pulls)
  assert.equal(list.pulls.requested.length, 1)
  const [unit] = list.pulls.requested
  assert.ok(unit?.kind === 'pull')
  assert.equal(unit.entry.head, null)
  assert.equal(unit.entry.reviewId, null)
  assert.doesNotMatch(JSON.stringify(list), /secret/)
  assert.throws(() => githubContribution({ id: 'github.issues.v1', op: 'show', repo: 'org/alpha', number: 7 }, unsafe, null, null, work), /exact GitHub issue/)
})

test('v1 request refuses arbitrary actions, extra fields and malformed or absent identity', () => {
  for (const request of [
    { id: 'github.pulls.v2', op: 'list' }, { id: 'github.pulls.v1', op: 'execute', args: {} },
    { id: 'github.issues.v1', op: 'close', repo: 'org/alpha', number: 7 },
    { id: 'github.pulls.v1', op: 'show', repo: 'org/alpha', number: 7 },
    { id: 'github.pulls.v1', op: 'show', repo: 'org/alpha', number: 7, head: 'a' },
    { id: 'github.issues.v1', op: 'show', repo: 'org/alpha', number: 7, head: HEAD_A },
    { id: 'github.issues.v1', op: 'list', number: 7 },
  ]) assert.equal(isGitHubContributionRequest(request), false)
})
