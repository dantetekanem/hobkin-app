import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeOfPull, mergeOfView, unreadMerge, type PullView } from '../src/review/pull-merge.ts'

const AT = '2026-12-02T12:00:00.000Z'
const HEAD = 'a'.repeat(40)
const view = (more: PullView = {}): PullView => ({ headRefOid: HEAD, headRefName: 'feature/rounding', baseRefName: 'main', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: [], ...more })
const stateOf = (more: PullView) => mergeOfView(view(more), AT).state

test("a pull request's merge on GitHub, as one gh pr view says it: conflicts, behind, held by protection, a draft, or not worked out yet", () => {
  assert.deepEqual(mergeOfView(view(), AT), { at: AT, head: HEAD, base: 'main', state: 'clean', ci: { state: 'none', total: 0, running: 0, failed: [] } })
  assert.equal(stateOf({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }), 'conflicts')
  assert.equal(stateOf({ mergeStateStatus: 'DIRTY' }), 'conflicts')
  assert.equal(stateOf({ mergeStateStatus: 'BEHIND' }), 'behind')
  assert.equal(stateOf({ mergeStateStatus: 'BLOCKED' }), 'blocked')
  assert.equal(stateOf({ isDraft: true, mergeStateStatus: 'DRAFT' }), 'draft')
  // Right after a push GitHub is still working it out.
  assert.equal(stateOf({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }), 'unknown')
  // Mergeable with checks that did not pass is no conflict: its CI says the rest.
  assert.equal(stateOf({ mergeStateStatus: 'UNSTABLE' }), 'clean')
})

test("a pull request's CI, from GitHub's rollup of check runs and commit statuses: running, passed or failed, by name", () => {
  const ci = (rollup: unknown[]) => mergeOfView(view({ statusCheckRollup: rollup }), AT).ci
  const run = (name: string, status: string, conclusion = '') => ({ __typename: 'CheckRun', name, status, conclusion })
  const status = (context: string, state: string) => ({ __typename: 'StatusContext', context, state })

  assert.deepEqual(ci([run('build', 'IN_PROGRESS'), run('lint', 'COMPLETED', 'SUCCESS'), status('deploy/preview', 'PENDING')]), { state: 'running', total: 3, running: 2, failed: [] })
  assert.deepEqual(ci([run('build', 'COMPLETED', 'SUCCESS'), run('docs', 'COMPLETED', 'SKIPPED'), run('size', 'COMPLETED', 'NEUTRAL'), status('ci/legacy', 'SUCCESS')]), { state: 'passed', total: 4, running: 0, failed: [] })
  // A failure is said even while others still run.
  assert.deepEqual(ci([run('build', 'COMPLETED', 'FAILURE'), run('test', 'QUEUED'), status('ci/legacy', 'ERROR')]), { state: 'failed', total: 3, running: 1, failed: ['build', 'ci/legacy'] })
  assert.deepEqual(ci([run('build', 'COMPLETED', 'TIMED_OUT'), run('e2e', 'COMPLETED', 'CANCELLED')])?.failed, ['build', 'e2e'])
})

test("a pull request on a named code host, from its API's pull and its check runs; checks it could not read are not known", () => {
  const checks = { status: 'available' as const, headSha: HEAD, truncated: false, checks: [{ name: 'build', status: 'completed', conclusion: 'failure', headSha: HEAD }, { name: 'test', status: 'in_progress', conclusion: null, headSha: HEAD }] }
  const pull = { mergeable: true, mergeable_state: 'clean', draft: false, head: { sha: HEAD }, base: { ref: 'trunk' } }
  assert.deepEqual(mergeOfPull(pull, checks, AT), { at: AT, head: HEAD, base: 'trunk', state: 'clean', ci: { state: 'failed', total: 2, running: 1, failed: ['build'] } })
  assert.equal(mergeOfPull({ ...pull, mergeable: false, mergeable_state: 'dirty' }, null, AT).state, 'conflicts')
  assert.equal(mergeOfPull({ ...pull, mergeable_state: 'behind' }, null, AT).state, 'behind')
  assert.equal(mergeOfPull({ ...pull, mergeable: null, mergeable_state: 'unknown' }, null, AT).state, 'unknown')
  assert.equal(mergeOfPull(pull, { status: 'unknown', headSha: HEAD, checks: [], truncated: false, reason: 'trunk checks could not be read.' }, AT).ci, null)
})

test('a merge hobkin could not read says why, and nothing else about it', () => {
  assert.deepEqual(unreadMerge('gh did not answer within 10 seconds.', AT), { at: AT, head: null, base: null, state: null, ci: null, unread: 'gh did not answer within 10 seconds.' })
})
