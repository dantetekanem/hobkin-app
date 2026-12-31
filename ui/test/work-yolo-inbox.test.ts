import assert from 'node:assert/strict'
import { createElement } from 'react'
import { test } from 'node:test'
import type { WorkState } from '#shared/protocol/work.ts'
import type { ReviewList, ReviewListItem } from '#shared/review/status.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { queueRowsOf } from '../src/features/work/ai-reviews.ts'
import { partitionReviews } from '../src/features/work/yolo-inbox.ts'
import { mountView, readViews } from './view-draws.ts'

readViews({ 'features/work/ReviewRowMenu.tsx': { ReviewRowMenu: () => null } })
const { ChangeReviewScreen, useReviewCount } = await import('../src/features/work/ChangeReviewScreen.tsx')

const HEAD = 'a'.repeat(40)
const AT = '2026-12-30T20:00:00.000Z'

const item = (id: string, over: Partial<ReviewListItem> = {}): ReviewListItem => ({
  id,
  kind: 'change',
  title: id,
  project: 'finances',
  head: HEAD,
  state: 'ready',
  phase: null,
  error: null,
  updatedAt: AT,
  ...over,
})

const workWithYolo = (overrides: Partial<WorkState> = {}): WorkState => ({
  enabled: true,
  folder: '/tmp/work',
  autoPick: true,
  held: null,
  forecast: null,
  agents: 3,
  agentsAllowed: 3,
  maxAgents: 6,
  queue: [],
  queued: 0,
  projects: [
    { slug: 'finances', name: 'Finances', state: 'chosen', priority: 'P1', prMode: 'published', level: 'mid', paused: false, open: 0, prs: 0, branches: 0, left: 0, unmerged: 0, nextLookAt: null, lookError: null },
    { slug: 'hobkin-dev', name: 'hobkin.dev', state: 'chosen', priority: 'P2', prMode: 'off', level: 'mid', paused: false, open: 0, prs: 0, branches: 0, left: 0, unmerged: 0, nextLookAt: null, lookError: null },
  ],
  finished: [
    {
      name: 'needs',
      heading: 'Needs you',
      why: null,
      action: null,
      changes: [
        {
          key: 'finances:pr-linked',
          slug: 'finances',
          project: 'Finances',
          item: 'pr-linked',
          title: 'Linked PR change',
          grade: 'P2',
          branch: 'hobkin/pr-linked',
          head: HEAD,
          pr: 'https://github.com/acme/finances/pull/226',
          about: null,
          proof: null,
          review: '',
          yes: 'Merge PR',
          reason: '',
          safety: null,
          size: null,
          behind: 0,
          conflict: false,
          landing: 'mergePr',
          choices: [],
        },
      ],
    },
  ],
  yolo: {
    on: true,
    rate: 8,
    lowest: 1,
    highest: 10,
    ready: 1,
    waits: null,
    projects: [
      {
        slug: 'finances',
        name: 'Finances',
        on: true,
        ready: true,
        needs: [],
        changes: [
          { item: 'auto-1', title: 'Auto fix', kind: 'a bug fix', rate: 9.2, why: null, turn: 'yolo' },
          { item: 'hobkin-1', title: 'Rating now', kind: null, rate: null, why: 'its review has not rated it', reviewHead: HEAD, turn: 'hobkin' },
          { item: 'agent-1', title: 'Raising score', kind: 'a bug fix', rate: 7.4, why: 'its general rate is 7.4, under 8', turn: 'agent' },
          { item: 'pr-linked', title: 'Linked PR change', kind: null, rate: null, why: 'its review has not rated it', reviewHead: HEAD, turn: 'hobkin' },
          { item: 'user-1', title: 'Large feature', kind: 'a feature', rate: 8.8, why: 'over 300 changed lines', turn: 'user' },
        ],
      },
      {
        slug: 'hobkin-dev',
        name: 'hobkin.dev',
        on: false,
        ready: false,
        needs: [],
        changes: [
          { item: 'dev-ready', title: 'Blog update', kind: 'a small change', rate: 9, why: 'YOLO mode is off on its project' },
        ],
      },
    ],
  },
  ...overrides,
})

test('partitionReviews keeps YOLO-owned changes and unstarted backlog out of forUser while preserving urgent user rows', () => {
  const list: ReviewList = {
    reviews: [
      item('change:finances:auto-1'),
      item('change:finances:hobkin-1', { state: 'idle', waiting: true, turn: { ahead: 1, why: 'Waits its turn: 1 ahead in Finances.' } }),
      item('change:finances:agent-1'),
      item('pr:acme/finances/226', { kind: 'pull', project: 'acme/finances' }),
      item('change:finances:user-1'),
      item('change:finances:auto-merge-fail', { mergeAsked: { at: AT, state: 'failed', why: 'Conflict on main.' } }),
      item('change:hobkin-dev:dev-ready', { project: 'hobkin.dev' }),
      item('change:hobkin-dev:dev-backlog', { project: 'hobkin.dev', state: 'idle', waiting: true, turn: { ahead: 3, why: 'Waits its turn: 3 ahead in hobkin.dev.' } }),
    ],
    requested: [
      { repo: 'acme/other', number: 9, title: 'External review', url: 'https://github.com/acme/other/pull/9', labels: [], updatedAt: AT, draft: false, author: 'teammate', review: 'waiting', checks: 'passing' },
    ],
  }
  const work = workWithYolo()
  // Also mark auto-merge-fail as YOLO-owned in work to prove failed user merge still wins.
  work.yolo!.projects[0]!.changes!.push({ item: 'auto-merge-fail', title: 'Failed merge', kind: 'a bug fix', rate: 9, why: null, turn: 'yolo' })

  const { forUser, yolo, queued } = partitionReviews(queueRowsOf(list), work)

  assert.deepEqual(
    forUser.map((row) => row.item.id).sort(),
    ['change:finances:auto-merge-fail', 'change:finances:user-1', 'change:hobkin-dev:dev-ready', 'pr:acme/other/9'],
  )
  assert.deepEqual(
    yolo.map((row) => row.item.id).sort(),
    ['change:finances:agent-1', 'change:finances:auto-1', 'change:finances:hobkin-1', 'pr:acme/finances/226'],
  )
  assert.deepEqual(queued.map((row) => row.item.id), ['change:hobkin-dev:dev-backlog'])

  // Turning YOLO off globally immediately returns all YOLO-managed ready rows to forUser.
  const off = partitionReviews(queueRowsOf(list), workWithYolo({ yolo: { ...work.yolo!, on: false } }))
  assert.equal(off.yolo.length, 0)
  assert.ok(off.forUser.some((row) => row.item.id === 'change:finances:auto-1'))

  // Pausing Work mode keeps YOLO-owned rows in the YOLO drawer instead of flooding forUser.
  const paused = partitionReviews(queueRowsOf(list), workWithYolo({ yolo: { ...work.yolo!, waits: 'work mode is paused' } }))
  assert.deepEqual(
    paused.yolo.map((row) => row.item.id).sort(),
    ['change:finances:agent-1', 'change:finances:auto-1', 'change:finances:hobkin-1', 'pr:acme/finances/226'],
  )
  assert.deepEqual(
    paused.forUser.map((row) => row.item.id).sort(),
    ['change:finances:auto-merge-fail', 'change:finances:user-1', 'change:hobkin-dev:dev-ready', 'pr:acme/other/9'],
  )
})

test('ChangeReviewScreen badge counts only forUser and renders collapsed YOLO and queued drawers that expand on demand', async (t) => {
  const saved = hostStore.getState()
  const frame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 0 })
  t.after(() => {
    if (frame) Object.defineProperty(globalThis, 'requestAnimationFrame', frame)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    hostStore.setState(saved, true)
  })

  const list: ReviewList = {
    reviews: [
      item('change:finances:auto-1', { head: '1'.repeat(40), title: 'Auto fix title' }),
      item('change:finances:hobkin-1', { head: '2'.repeat(40), title: 'Rating now title', state: 'idle', waiting: true, turn: { ahead: 1, why: 'Waits its turn: 1 ahead in Finances.' } }),
      item('change:hobkin-dev:dev-backlog', { head: '3'.repeat(40), project: 'hobkin.dev', title: 'Queued dev title', state: 'idle', waiting: true, turn: { ahead: 4, why: 'Waits its turn: 4 ahead in hobkin.dev.' } }),
    ],
  }
  t.mock.method(HostConnection.prototype, 'command', async (name: string) => {
    if (name === 'review.list') return list
    return null
  })
  hostStore.setState({
    home: '/test/yolo-inbox',
    link: 'open',
    snapshotReady: true,
    work: workWithYolo(),
    owner: { state: 'live', limits: { images: 4, imageBytes: 1 } },
  })

  const mounted = await mountView(() => createElement('section', null, createElement('output', null, useReviewCount()), createElement(ChangeReviewScreen)), true)
  try {
    const page = mounted.container
    assert.equal(page.querySelector('output')?.textContent, '0', 'badge excludes YOLO-handled and unstarted backlog rows')
    assert.match(page.textContent, /Nothing needs your review/)
    assert.match(page.textContent, /Handled by YOLO/)
    assert.match(page.textContent, /Waiting in queue/)
    assert.doesNotMatch(page.textContent, /Auto fix title/, 'YOLO rows stay collapsed by default')
    assert.doesNotMatch(page.textContent, /Queued dev title/, 'queued rows stay collapsed by default')

    const yoloToggle = page.querySelectorAll('button').find((button) => button.textContent.includes('Handled by YOLO'))!
    await mounted.change(() => yoloToggle.click())
    assert.match(page.textContent, /Auto fix title/, 'expanding Handled by YOLO reveals YOLO rows')

    const queuedToggle = page.querySelectorAll('button').find((button) => button.textContent.includes('Waiting in queue'))!
    await mounted.change(() => queuedToggle.click())
    assert.match(page.textContent, /Queued dev title/, 'expanding Waiting in queue reveals queued rows')
  } finally {
    await mounted.unmount()
  }
})

test('background merging rows stay visible in forUser while dropping out of the waiting review count and story queue', () => {
  const list: ReviewList = {
    reviews: [
      item('change:finances:merging-1', { mergeAsked: { at: AT, state: 'merging', phase: 'merging', message: 'Merging into main…' } }),
      item('change:finances:user-1'),
    ],
  }
  const work = workWithYolo()
  work.yolo!.projects[0]!.changes!.push({ item: 'merging-1', title: 'Merging now', kind: 'a bug fix', rate: 9, why: null, turn: 'yolo' })
  const { forUser, yolo } = partitionReviews(queueRowsOf(list), work)
  assert.deepEqual(forUser.map((row) => row.item.id).sort(), ['change:finances:merging-1', 'change:finances:user-1'])
  assert.equal(yolo.length, 0)
})
