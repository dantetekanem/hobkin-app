import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ReviewNeeds } from '#shared/review/needs.ts'
import type { Review } from '#shared/review/types.ts'
import { assessmentFolder, Assessments } from '../src/review/assessment.ts'
import { Reviews } from '../src/review/reviews.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

/** Visibility asked again of a finished review, once something is known of its project's monitoring (spec 106). */

const [BASE, HEAD] = ['b'.repeat(40), 'a'.repeat(40)]
const DAY = 24 * 60 * 60 * 1000
const LINES = ['Error tracking: its log shows an error at once.']
const given = (score: number, more: object = {}) => ({ score, evidence: 'Because.', ...more })
const BY_RULE = given(3, { byRule: true })
const SEEN = {
  score: 8, evidence: 'Its log shows a failure at once.', facts: ['monitoring'],
  items: [{ at: 'n1', do: 'Add an alert on a wrong total.', why: 'Nobody is told of one.', gain: 2, effort: 'small' }],
}
const ANSWER = JSON.stringify({ needs: { scores: { visibility: SEEN, coverage: given(1) } } })
const NODE = {
  id: 'n1', kind: 'function', symbol: 'total', path: 'src/total.ts', lines: [1, 9], change: 'modified', changed_lines: [4],
  entries: [], tests: [], conditions: [], hosts_condition: false, runs: [], sensitive: [], findings: [], questions: [],
  extras: {}, critical: false, watch: null, level: { floor: 'mid', rule: 5, current: 'mid', why: ['It is new.'], if: [] },
  facts: {
    effect: { value: 'behaviour', evidence: 'lines changed' }, proof: { value: 'isolated', evidence: 'total.test.ts' },
    exposure: { value: 'everyone', evidence: 'no condition' }, undo: { value: 'rollback', evidence: 'revert' },
  },
}

interface Asked {
  out: string
  pass: string
  prompt: string
}

/**
 * A home with a finished review of each change, made while nothing was known of the monitoring of its project, and hosts over it. `lines` is what
 * is known of the monitoring now, and `answers` what the Reviewer says to each question, in turn.
 */
function home(
  t: TestContext,
  { items = ['a1'], files = [{ path: 'src/total.ts', status: 'modified' }], needs = {}, repo = null, head = HEAD }:
    { items?: string[]; files?: { path: string; status: string }[]; needs?: object; repo?: string | null; head?: string } = {},
) {
  const root = temporaryDirectory(t)
  const now = { lines: undefined as string[] | undefined, at: Date.parse('2026-12-28T10:00:00.000Z'), answers: [] as (string | null | Promise<string>)[] }
  const asked: Asked[] = []
  const graded: { item: string; needs: ReviewNeeds }[] = []
  const folderOf = (item: string) => assessmentFolder(root, { kind: 'change', slug: 'shop', item }, head)
  const saved = (item = 'a1') => JSON.parse(readFileSync(join(folderOf(item), 'graph.json'), 'utf8'))
  const finish = (item: string, at: string, more: object = {}) => {
    mkdirSync(folderOf(item), { recursive: true })
    writeFileSync(join(folderOf(item), 'story.md'), 'The totals are rounded.')
    const scores = { coverage: given(8), proof: given(8), safety: given(9), visibility: BY_RULE, rollback: given(9) }
    const rated = { kind: 'bug-fix', head, by: 'change-review', monitoring: 'unknown', scores, ...needs, ...more }
    writeFileSync(join(folderOf(item), 'graph.json'), JSON.stringify({ base: BASE, head, nodes: [NODE], needs: rated }))
    const summary = { level: 'mid', critical: false, needsYou: 0, worthALook: 1, safe: 0, storyBy: 'model', at, range: { base: BASE, head } }
    writeFileSync(join(folderOf(item), 'summary.json'), JSON.stringify(summary))
  }
  for (const item of items) {
    const context = { path: 'src/other.ts', status: 'unchanged' }
    const change = { title: 'Round the totals', project: 'shop', head, base: BASE }
    const review = { change, files: [...files, context].map((file) => ({ id: file.path, ...file })) } as unknown as Review
    reviewStore(root).write({ kind: 'change', slug: 'shop', item }, review, [])
    finish(item, '2026-12-20T10:00:00.000Z')
  }
  const open = () => {
    const assessments = new Assessments({
      root,
      run: async () => Promise.reject(new Error('no review is built here')),
      repoOf: () => repo,
      now: () => now.at,
      visibility: {
        monitoring: () => now.lines,
        model: (out) => async ({ pass, prompt }) => {
          asked.push({ out, pass, prompt })
          return now.answers[asked.length - 1] ?? null
        },
        tries: () => 2,
      },
    })
    const reviews = new Reviews({
      store: reviewStore(root),
      sources: {
        change: { head: async () => head, start: async () => BASE, read: async () => Promise.reject(new Error('its map is kept')) },
        pull: { head: async () => null, read: async () => Promise.reject(new Error('no')) },
      },
      work: () => ({ workAction: async () => ({}) }),
      card: () => null,
      head: () => head,
      assessments,
      graded: ({ item }, _head, ratings) => graded.push({ item, needs: ratings }),
      now: () => now.at,
    })
    t.after(() => reviews.close())
    /** One look of the background, as each change of Work brings, and all it started. */
    const look = async () => {
      reviews.watch(items.map((item) => ({ id: `change:shop:${item}`, head, reviewHead: head, project: 'shop', at: '2026-12-20T09:00:00.000Z' })))
      await reviews.settled()
      await assessments.settled()
    }
    const due = (base = BASE) => assessments.visibilityDue({ kind: 'change', slug: 'shop', item: 'a1' }, head, base)
    return { look, due }
  }
  return { now, asked, graded, saved, finish, folderOf, open }
}

test("a change rated while nothing was known of its project's monitoring has that one score asked for once something is, and never a third time", async (t) => {
  const { now, asked, graded, saved, folderOf, open } = home(t)
  const host = open()
  await host.look()
  await host.look()
  assert.deepEqual([asked.length, host.due()], [0, false], 'nothing is known yet')
  assert.equal(graded.at(-1)?.needs.scores.visibility?.score, 3)

  now.lines = LINES
  now.answers = [ANSWER]
  assert.deepEqual([host.due(), host.due('c'.repeat(40))], [true, false], 'a review of another range is not this change\'s')
  const before = saved()
  await host.look()
  assert.equal(asked.length, 1)
  assert.deepEqual([asked[0]!.out, asked[0]!.pass], [folderOf('a1'), 'review'], 'its tokens are kept beside this review')
  const { missing, monitoring, review } = JSON.parse(asked[0]!.prompt.slice(asked[0]!.prompt.indexOf('\n') + 1))
  assert.deepEqual({ missing, monitoring, review }, { missing: ['visibility'], monitoring: LINES, review: 'The totals are rounded.' })

  const { items: _items, ...score } = SEEN
  const kept = saved().needs.scores.visibility
  assert.deepEqual({ ...kept, items: undefined }, { ...score, items: undefined })
  const moved = { ...before.needs, monitoring: 'given', scores: { ...before.needs.scores, visibility: kept } }
  assert.equal(typeof saved().monitoringHash, 'string')
  assert.deepEqual({ ...saved(), monitoringHash: undefined }, { ...before, monitoringHash: undefined, needs: moved }, 'nothing else of the review moved')
  const { rate, base, scores: { visibility, coverage } } = graded.at(-1)!.needs
  assert.deepEqual([visibility?.score, visibility?.byRule, visibility?.items?.[0]?.at], [8, undefined, 'src/total.ts:4'])
  assert.deepEqual([coverage?.score, rate, base], [8, 8.4, BASE])

  await host.look()
  const next = open()
  await next.look()
  await next.look()
  assert.equal(asked.length, 1, 'neither a second look at that commit nor another host asks again')

  // When the project later records new monitoring parts (e.g. Sentry alerts), visibility re-rates once with the new lines.
  now.lines = [...LINES, 'Alerts: Sentry emails on new production exceptions.']
  now.answers = [ANSWER, JSON.stringify({ needs: { scores: { visibility: { score: 9, evidence: 'Sentry error tracking and alerts cover total.', facts: ['monitoring'], items: [{ at: 'src/total.ts:4', do: 'Add a latency alert.', why: 'Surfaces slow totals.', gain: 1, effort: 'small' }] } } } })]
  assert.equal(next.due(), true, 'new monitoring lines mark visibility due once')
  await next.look()
  assert.equal(asked.length, 2)
  assert.equal(graded.at(-1)?.needs.scores.visibility?.score, 9)
  assert.equal(next.due(), false, 'settled after re-rating with the new monitoring lines')
})

test('a review whose Reviewer was handed the monitoring is never asked again, however low the score, and neither is one a rule already gave a 10', async (t) => {
  const scores = { coverage: given(8), proof: given(8), safety: given(9), visibility: given(10, { byRule: true }), rollback: given(9) }
  for (const needs of [{ monitoring: 'given' }, { scores }]) {
    const { now, asked, saved, open } = home(t, { needs })
    now.lines = LINES
    const before = saved()
    const host = open()
    await host.look()
    await host.look()
    assert.equal(asked.length, 0)
    assert.deepEqual(saved(), before)
  }
})

test('an ask that gave nothing leaves the review as it was, and is made again a day later and not before', async (t) => {
  const { now, asked, graded, saved, open } = home(t)
  now.lines = LINES
  now.answers = [null, 'no ratings in this', ANSWER]
  const before = saved()
  const host = open()
  await host.look()
  await host.look()
  await host.look()
  await open().look()
  assert.equal(asked.length, 2, 'its tries, once')
  assert.deepEqual(saved(), before)
  assert.equal(graded.at(-1)?.needs.scores.visibility?.byRule, true)

  now.at += DAY
  await host.look()
  assert.equal(asked.length, 3)
  assert.equal(saved().needs.scores.visibility.score, 8)
})

test('changes whose ask gave nothing today keep no other change from being asked', async (t) => {
  const items = ['a1', 'b2', 'c3', 'd4']
  const { now, asked, graded, folderOf, open } = home(t, { items })
  now.lines = LINES
  // Two tries for each of the first three, and none of them says a number.
  now.answers = [...Array.from({ length: 6 }, () => null), ANSWER]
  const host = open()
  for (let looks = 0; looks < 3; looks += 1) await host.look()
  assert.deepEqual([...new Set(asked.map(({ out }) => out))], items.map(folderOf))
  assert.equal(graded.findLast(({ item }) => item === 'd4')?.needs.scores.visibility?.score, 8)
  assert.equal(asked.length, 7, 'and none of the three is asked twice in a day')
})

test('where nothing that runs changed the rule answers and nobody is asked: tests alone, and notes nothing reads', async (t) => {
  const tests = home(t, { files: [{ path: 'src/total.test.ts', status: 'modified' }, { path: 'src/cart.test.ts', status: 'added' }] })
  const repo = temporaryDirectory(t)
  const as = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false']
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...as, ...args], { encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=main')
  writeFileSync(join(repo, 'NOTES.md'), 'How totals are rounded.\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Notes')
  const notes = home(t, { files: [{ path: 'NOTES.md', status: 'modified' }], repo, head: git('rev-parse', 'HEAD') })

  for (const { now, asked, saved, graded, open } of [tests, notes]) {
    now.lines = LINES
    const host = open()
    await host.look()
    await host.look()
    assert.equal(asked.length, 0)
    const { monitoring, scores } = saved().needs
    assert.deepEqual([monitoring, scores.visibility.score, graded.at(-1)?.needs.scores.visibility?.byRule], ['given', 10, true])
  }
})

test('an answer that comes once the review was built again is not written over it', async (t) => {
  const { now, saved, finish, open } = home(t)
  now.lines = LINES
  let answer = (_text: string) => {}
  now.answers = [new Promise((resolve) => (answer = resolve))]
  const host = open()
  await host.look()
  const looking = host.look()
  await new Promise((resolve) => setImmediate(resolve))
  finish('a1', '2026-12-28T10:05:00.000Z', { scores: { coverage: given(6), visibility: BY_RULE } })
  const built = saved()
  answer(ANSWER)
  await looking
  assert.deepEqual(saved(), built)
})

test('changes that wait for it are asked one at a time, each in its turn', async (t) => {
  const { now, asked, graded, open } = home(t, { items: ['a1', 'b2'] })
  now.lines = LINES
  let answer = (_text: string) => {}
  now.answers = [new Promise((resolve) => (answer = resolve)), ANSWER]
  const host = open()
  await host.look()
  const looking = host.look()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(asked.length, 1)
  answer(ANSWER)
  await looking
  assert.equal(new Set(asked.map(({ out }) => out)).size, 2)
  assert.deepEqual(['a1', 'b2'].map((item) => graded.findLast((one) => one.item === item)?.needs.scores.visibility?.score), [8, 8])
})

test('a Work change whose assessment lives under its linked pull request has its visibility re-rated and forwarded immediately', async (t) => {
  const root = temporaryDirectory(t)
  const pullTarget = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 139 }
  const prUrl = 'https://github.com/acme/shop/pull/139'
  const folder = assessmentFolder(root, pullTarget, HEAD)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'story.md'), 'The totals are rounded.')
  const scores = { coverage: given(8), proof: given(8), safety: given(9), visibility: BY_RULE, rollback: given(9) }
  writeFileSync(join(folder, 'graph.json'), JSON.stringify({
    base: BASE,
    head: HEAD,
    nodes: [NODE],
    needs: { kind: 'bug-fix', head: HEAD, by: 'change-review', monitoring: 'unknown', scores },
  }))
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({
    level: 'mid', critical: false, needsYou: 0, worthALook: 1, safe: 0, storyBy: 'model',
    at: '2026-12-20T10:00:00.000Z', range: { base: BASE, head: HEAD },
  }))
  const changeReview = { change: { title: 'Round the totals', project: 'shop', head: HEAD, base: BASE }, files: [{ id: 'src/total.ts', path: 'src/total.ts', status: 'modified' }] } as unknown as Review
  reviewStore(root).write(pullTarget, changeReview, [])

  const asked: Asked[] = []
  const graded: { item: string; needs: ReviewNeeds }[] = []
  const assessments = new Assessments({
    root,
    run: async () => Promise.reject(new Error('no review is built here')),
    repoOf: () => null,
    visibility: {
      monitoring: (target) => (target.kind === 'pull' && target.number === 139 ? LINES : undefined),
      model: (out) => async ({ pass, prompt }) => {
        asked.push({ out, pass, prompt })
        return ANSWER
      },
      tries: () => 2,
    },
  })
  const reviews = new Reviews({
    store: reviewStore(root),
    sources: {
      change: { head: async () => HEAD, start: async () => BASE, read: async () => Promise.reject(new Error('no rebuild')) },
      pull: { head: async () => HEAD, read: async () => Promise.reject(new Error('no rebuild')) },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: () => ({ branch: 'hobkin/a1', pr: prUrl, landing: 'mergePr', yes: 'Merge PR' }),
    head: () => HEAD,
    assessments,
    graded: ({ item }, _head, ratings) => graded.push({ item, needs: ratings }),
  })
  t.after(() => reviews.close())

  reviews.watch([{ id: 'change:shop:a1', head: HEAD, reviewHead: HEAD, yolo: true, project: 'shop', at: '2026-12-20T09:00:00.000Z' }])
  await new Promise((resolve) => setTimeout(resolve, 20))
  await reviews.settled()
  await assessments.settled()

  assert.equal(asked.length, 1)
  assert.equal(asked[0]!.out, folder)
  const saved = JSON.parse(readFileSync(join(folder, 'graph.json'), 'utf8'))
  assert.equal(saved.needs.monitoring, 'given')
  assert.equal(saved.needs.scores.visibility.score, 8)
  const forwarded = graded.findLast((entry) => entry.item === 'a1')
  assert.equal(forwarded?.needs.scores.visibility?.score, 8)
  assert.equal(forwarded?.needs.scores.visibility?.byRule, undefined)
  assert.equal(forwarded?.needs.base, BASE)
})
