import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import * as hobkinControls from 'hobkin/src/cli/work/controls.mjs'
import * as hobkinStore from 'hobkin/src/cli/work/store.mjs'
import type { WorkState } from '#shared/protocol/work.ts'
import type { ReviewNeeds } from '#shared/review/needs.ts'
import { assessmentFolder } from '../src/review/assessment.ts'
import { GradesBridge, gradesOf } from '../src/review/grades.ts'
import { engineNeeds } from '../src/review/ratings.ts'
import { hostReviews, syncPullGrades } from '../src/review/seat.ts'
import { temporaryDirectory } from './support.ts'

/**
 * The grades' door against Hobkin's own `recordGrades`, in a home of the test's own (063-yolo-settings-and-grades):
 * the seam the fakes in `review-grades-bridge.test.ts` stand in for. No review is built and no model is called: the
 * ratings are handed in as a finished review holds them.
 */

type Score = { score: number; evidence: string; items?: unknown; byRule?: unknown }
type Item = { id: string; review?: { by?: string; kind?: string; head?: string; scores?: Record<string, Score> } }
interface Store {
  fileItem: (root: string, slug: string, item: Record<string, unknown>) => { id: string }
  updateItem: (root: string, slug: string, id: string, change: Record<string, unknown>) => unknown
  readItems: (root: string, slug: string) => Item[]
}
interface Controls {
  newProject: (root: string, request: { path: string; kind: 'code' }) => Promise<{ slug: string }>
}
const store = hobkinStore as unknown as Store
const controls = hobkinControls as unknown as Controls

const git = (folder: string, ...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim()

/** A temporary Hobkin home with one code project and one finished change on a branch of its own. */
async function world(t: Parameters<typeof temporaryDirectory>[0]) {
  const base = temporaryDirectory(t)
  const root = join(base, 'hobkin-home')
  const repository = join(base, 'shop')
  mkdirSync(root, { recursive: true })
  mkdirSync(repository, { recursive: true })
  git(repository, 'init', '--quiet', '--initial-branch=main')
  writeFileSync(join(repository, 'readme.md'), '# shop\n')
  git(repository, 'add', '--all')
  git(repository, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'Start')
  git(repository, 'switch', '--quiet', '-c', 'hobkin/fix-cart')
  writeFileSync(join(repository, 'cart.txt'), 'fixed\n')
  git(repository, 'add', '--all')
  git(repository, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'Fix the cart')
  const head = git(repository, 'rev-parse', 'HEAD')
  git(repository, 'switch', '--quiet', 'main')

  const { slug } = await controls.newProject(root, { path: repository, kind: 'code' })
  const { id } = store.fileItem(root, slug, { key: 'fix:cart', kind: 'fix', title: 'Fix the cart', brief: 'Evidence and the first change.' })
  store.updateItem(root, slug, id, { state: 'branch', branch: 'hobkin/fix-cart', proof: 'It passes.' })

  const itemNow = () => store.readItems(root, slug).find((item) => item.id === id)
  return { root, slug, id, head, start: git(repository, 'rev-parse', 'main'), itemNow }
}

/** A finished review's ratings as the host holds them: the change review's own, complete, made at `head`. */
function ratingsAt(head: string, base: string, evidence = 'The cart spec fails without the change and passes with it.'): ReviewNeeds {
  const score = (value: number) => ({ score: value, evidence })
  const scores = { coverage: score(9), proof: score(8), safety: score(9), visibility: score(7), rollback: score(9) }
  return { by: 'change-review', kind: 'bug-fix', head, base, scores } as ReviewNeeds
}

test('a finished review’s five ratings are kept by Hobkin as the change’s review, marked as Change Review’s', async (t) => {
  const { root, slug, id, head, start, itemNow } = await world(t)
  const bridge = new GradesBridge({ root: () => root })

  const outcome = await bridge.send({ kind: 'change', slug, item: id }, ratingsAt(head, start), head)

  assert.deepEqual(outcome, { state: 'recorded' })
  const kept = itemNow()?.review
  assert.deepEqual({ by: kept?.by, kind: kept?.kind, head: kept?.head }, { by: 'change-review', kind: 'bug-fix', head })
  assert.deepEqual(Object.fromEntries(Object.entries(kept?.scores ?? {}).map(([name, { score }]) => [name, score])), { coverage: 9, proof: 8, safety: 9, visibility: 7, rollback: 9 })
})

test('what a review wrote would raise each score, and whose rule set one, reach the item from the graph the engine wrote', async (t) => {
  const { root, slug, id, head, start, itemNow } = await world(t)
  const score = (value: number, more: object = {}) => ({ score: value, evidence: 'Because.', ...more })
  const kept = { do: 'Add a test of the empty cart.', why: 'No test runs it.', gain: 3, effort: 'small' }
  const items = (at: string) => [{ at, ...kept, by: 'rule', lifts: { most: 5, why: 'no test' } }]
  const visible = score(3, { byRule: true, items: items('project') })
  const scores = { coverage: score(5, { items: items('n1') }), proof: score(8), safety: score(9), visibility: visible, rollback: score(9) }
  const graph = {
    nodes: [{ id: 'n1', path: 'cart.txt', lines: [1, 4], changed_lines: [2], change: 'modified' }],
    needs: { kind: 'bug-fix', head, by: 'change-review', monitoring: 'unknown', scores },
  }

  const outcome = await new GradesBridge({ root: () => root }).send({ kind: 'change', slug, item: id }, { ...engineNeeds(graph)!, base: start }, head)

  assert.deepEqual(outcome, { state: 'recorded' })
  const { coverage, proof, visibility } = itemNow()!.review!.scores!
  assert.deepEqual(coverage, score(5, { items: [{ at: 'cart.txt:2', ...kept }] }))
  assert.deepEqual(visibility, score(3, { byRule: true, items: [{ at: 'project', ...kept }] }))
  assert.deepEqual(proof, score(8))
})

test('starting a replacement review withdraws the old grade until that exact range is verified again', async t => {
  const { root, slug, id, head, start, itemNow } = await world(t)
  const bridge = new GradesBridge({ root: () => root })
  const target = { kind: 'change', slug, item: id } as const
  const send = () => bridge.send(target, ratingsAt(head, start), head)
  await send()
  bridge.withdraw(target, head, start)
  assert.equal(itemNow()?.review, null)
  assert.equal((await send()).state, 'recorded')
  assert.equal(itemNow()?.review?.head, head)
})

test('ratings with a score that has no line of evidence are not sent, since Hobkin would refuse them', async (t) => {
  const { root, slug, id, head, start, itemNow } = await world(t)
  const bridge = new GradesBridge({ root: () => root })

  assert.equal(gradesOf(ratingsAt(head, start, ''), head), null)
  const outcome = await bridge.send({ kind: 'change', slug, item: id }, ratingsAt(head, start, '  '), head)

  assert.equal(outcome.state, 'skipped')
  assert.equal(itemNow()?.review, undefined, 'nothing was written, and the same review can be sent once it is whole')
})

test('a completed pull request Change Review whose URL matches a Work change records its verified grades into items.jsonl', async (t) => {
  const { root, slug, id, head, start, itemNow } = await world(t)
  const prUrl = 'https://github.com/acme/shop/pull/140'
  store.updateItem(root, slug, id, { state: 'pr', pr: prUrl })

  const pullTarget = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 140 }
  const folder = assessmentFolder(root, pullTarget, head)
  mkdirSync(folder, { recursive: true })
  const score = (value: number) => ({ score: value, evidence: `Verified at ${value}.` })
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({
    at: '2026-12-30T23:34:03.324Z',
    deploy: 'safe',
    storyBy: 'model',
    range: { base: start, head },
  }))
  writeFileSync(join(folder, 'graph.json'), JSON.stringify({
    base: start,
    head,
    nodes: [{ id: 'n1', path: 'cart.txt', lines: [1, 1], changed_lines: [1], change: 'added' }],
    needs: {
      by: 'change-review',
      kind: 'bug-fix',
      head,
      monitoring: 'unknown',
      scores: { coverage: score(9), proof: score(8), safety: score(9), visibility: score(7), rollback: score(9) },
    },
  }))

  let refreshes = 0
  const work = {
    finished: [{ changes: [{ slug, item: id, head, pr: prUrl, branch: 'hobkin/fix-cart', project: 'shop', scoring: null }] }],
  } as unknown as WorkState
  const reviews = hostReviews({
    root,
    live: true,
    data: () => root,
    work: () => work,
    app: () => ({ workAction: async () => ({}), requestRefresh: () => { refreshes += 1 } }),
    runtime: async () => undefined,
  })
  t.after(() => reviews.close())

  await syncPullGrades(reviews, work)
  const kept = itemNow()?.review
  assert.deepEqual({ by: kept?.by, kind: kept?.kind, head: kept?.head }, { by: 'change-review', kind: 'bug-fix', head })
  assert.deepEqual(Object.fromEntries(Object.entries(kept?.scores ?? {}).map(([name, { score: value }]) => [name, value])), {
    coverage: 9,
    proof: 8,
    safety: 9,
    visibility: 7,
    rollback: 9,
  })
  assert.equal(refreshes, 1, 'Work refreshes once when new grades are recorded')

  // Repeated sync at the same commit deduplicates without refreshing again.
  await syncPullGrades(reviews, work)
  assert.equal(refreshes, 1)

  // A change whose PR review is for another commit or whose PR has no review does not record grades.
  const other = store.fileItem(root, slug, { key: 'fix:other', kind: 'fix', title: 'Other fix', brief: 'Other.' })
  store.updateItem(root, slug, other.id, { state: 'pr', pr: 'https://github.com/acme/shop/pull/141', branch: 'hobkin/fix-other' })
  const staleFolder = assessmentFolder(root, { kind: 'pull', owner: 'acme', repo: 'shop', number: 141 }, 'd'.repeat(40))
  mkdirSync(staleFolder, { recursive: true })
  writeFileSync(join(staleFolder, 'summary.json'), JSON.stringify({
    at: '2026-12-30T23:34:03.324Z',
    deploy: 'safe',
    storyBy: 'model',
    range: { base: start, head: 'd'.repeat(40) },
  }))
  writeFileSync(join(staleFolder, 'graph.json'), JSON.stringify({
    base: start,
    head: 'd'.repeat(40),
    nodes: [{ id: 'n1', path: 'cart.txt', lines: [1, 1], changed_lines: [1], change: 'added' }],
    needs: {
      by: 'change-review',
      kind: 'bug-fix',
      head: 'd'.repeat(40),
      monitoring: 'unknown',
      scores: { coverage: score(9), proof: score(8), safety: score(9), visibility: score(7), rollback: score(9) },
    },
  }))
  const workWithOther = {
    finished: [{
      changes: [
        { slug, item: id, head, pr: prUrl, branch: 'hobkin/fix-cart', project: 'shop', scoring: null },
        { slug, item: other.id, head, pr: 'https://github.com/acme/shop/pull/141', branch: 'hobkin/fix-other', project: 'shop', scoring: null },
      ],
    }],
  } as unknown as WorkState
  await syncPullGrades(reviews, workWithOther)
  assert.equal(store.readItems(root, slug).find((item) => item.id === other.id)?.review, undefined, 'mismatched PR review head is never written')
  assert.equal(refreshes, 1)

  // Updating the PR assessment on disk with monitoring: 'given' (after visibility re-rating) forwards the refreshed score even though the item was already rated natively.
  writeFileSync(join(folder, 'graph.json'), JSON.stringify({
    base: start,
    head,
    nodes: [{ id: 'n1', path: 'cart.txt', lines: [1, 1], changed_lines: [1], change: 'added' }],
    needs: {
      by: 'change-review',
      kind: 'bug-fix',
      head,
      monitoring: 'given',
      scores: { coverage: score(9), proof: score(8), safety: score(9), visibility: score(9), rollback: score(9) },
    },
  }))
  const workAlreadyRated = {
    finished: [{ changes: [{ slug, item: id, head, pr: prUrl, branch: 'hobkin/fix-cart', project: 'shop', scoring: { kind: 'Bug fix', rate: 8.4, scores: [], floors: [], stale: false, head, base: start } }] }],
  } as unknown as WorkState
  await syncPullGrades(reviews, workAlreadyRated)
  assert.equal(itemNow()?.review?.scores?.visibility?.score, 9)
  assert.equal(refreshes, 2)
})
