import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sampleGitHub } from '../protocol.ts'
import { pullSections } from '../window/pull-reviews.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import type { CollectionDestination } from '#shared/protocol/ui-drive-collection.ts'
import { currentGitHubLists, exactIssue, exactPull, exactProject, githubListDestination } from '../window/cli-navigation.ts'
import { projectTabs } from '../window/project-filter.ts'

const head = 'f'.repeat(40)

test('filtered list navigation resolves only host-published state with a unique currently tracked project', () => {
  const github = sampleGitHub(0)
  const target: CollectionDestination = { integration: 'github', screen: 'github', collection: 'github.issues.v1', project: 'api', order: 'oldest' }
  const work: WorkProject = { slug: 'api', name: 'API', repo: 'hobkin-sample/api', state: 'chosen', priority: 'P2', prMode: 'off', level: 'important', paused: false, open: 0, prs: 0, branches: 0, left: 0, unmerged: 0, nextLookAt: null, lookError: null }
  const resolve = (projects: WorkProject[] | undefined, destination = target, state = github, live = true) => githubListDestination(destination, state, live, projects, projectTabs(projects ?? [], { sections: pullSections(state, []), issues: state.issues }))
  assert.deepEqual(resolve([work]), { tab: 'issues', project: 'api', order: 'oldest' })
  assert.deepEqual(resolve([], { ...target, project: null }), { tab: 'issues', project: null, order: 'oldest' })
  assert.equal(resolve(undefined), null)
  assert.equal(resolve([]), null)
  assert.equal(resolve([{ ...work, state: 'dropped' }]), null)
  assert.equal(resolve([{ ...work, repo: null }]), null)
  assert.equal(resolve([work, { ...work, repo: 'hobkin-sample/other' }]), null)
  assert.equal(resolve([work, { ...work, state: 'dropped' }]), null)
  assert.equal(resolve([work], target, { ...github, refreshing: true }), null)
  assert.equal(resolve([work], target, { ...github, error: 'failed' }), null)
  assert.equal(resolve([work], target, { ...github, refreshedAt: null }), null)
  assert.equal(resolve([work], target, github, false), null)
})

test('a pull handoff requires exact repo, number and head; review/start are distinct', () => {
  const state = sampleGitHub(0)
  const pull = { ...state.pulls[0]!, head }
  const sections = pullSections({ reviews: [], pulls: [pull] }, [])
  const target = { tab: 'pulls' as const, action: 'open' as const, repo: pull.repo, number: pull.number, head }
  assert.equal(exactPull(sections, target)?.pull, pull)
  assert.equal(exactPull(sections, { ...target, repo: 'elsewhere/api' }), null)
  assert.equal(exactPull(sections, { ...target, head: 'a'.repeat(40) }), null)
  assert.equal(exactPull(sections, { ...target, action: 'review' }), null)
  assert.equal(exactPull(sections, { ...target, action: 'start' })?.pull, pull)
  assert.equal(exactPull(sections, { ...target, action: 'retry' }), null)
  assert.equal(exactPull({ ...sections, requested: sections.mine }, target), null)
  assert.equal(exactPull(pullSections({ reviews: [], pulls: [{ ...pull, url: 'https://not-github.invalid/a/b/pull/1187' }] }, []), target), null)
})

test('issue handoffs recheck actual Work standing and refresh ownership', () => {
  const state = sampleGitHub(0)
  const issue = state.issues.find(row => row.work === null)!
  const target = { tab: 'issues' as const, action: 'queue' as const, repo: issue.repo, number: issue.number }
  assert.equal(exactIssue([issue], target), issue)
  assert.equal(exactIssue([issue], { ...target, action: 'follow-up' }), null)
  const busy = state.issues.find(row => row.work?.state === 'doing')!
  assert.equal(exactIssue([busy], { ...target, repo: busy.repo, number: busy.number, action: 'follow-up' }), null)
  assert.equal(exactIssue([busy], { ...target, repo: busy.repo, number: busy.number }), null)
  assert.equal(exactIssue([issue], { ...target, action: 'close', reason: 'not-planned' }), issue)
  assert.equal(currentGitHubLists(state), true)
  assert.equal(currentGitHubLists({ ...state, refreshing: true }), false)
  assert.equal(currentGitHubLists({ ...state, error: 'failed' }), false)
  assert.equal(currentGitHubLists({ ...state, connection: 'signed-out' }), false)
  assert.equal(exactProject([], 'missing'), false)
  assert.equal(exactProject([], undefined), true)
})
