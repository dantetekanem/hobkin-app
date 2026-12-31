import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import type { WorkState } from '#shared/protocol/work.ts'
import { shownAsRow } from '#shared/review/status.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import type { AssessJob } from '../src/review/assessment.ts'
import { assessmentFolder, Assessments, type AssessRequest, type AssessRun } from '../src/review/assessment.ts'
import { Reviews } from '../src/review/reviews.ts'
import { sampleReviewSource } from '../src/review/sample-source.ts'
import { toPrepare } from '../src/review/seat.ts'
import { changeSource } from '../src/review/sources.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

const ID = 'change:shop:4c9e21'
const TARGET = { kind: 'change' as const, slug: 'shop', item: '4c9e21' }
const BRANCH = 'hobkin/4c9e21-round-the-total'

test('a chat merge pin suppresses preparation for both names of its head, not a later head', async (t) => {
  const data = temporaryDirectory(t)
  const head = 'a'.repeat(40)
  mkdirSync(join(data, 'work', 'shop'), { recursive: true })
  writeFileSync(join(data, 'work', 'projects.jsonl'), '{"slug":"shop"}\n')
  writeFileSync(join(data, 'work', 'shop', 'items.jsonl'), JSON.stringify({ id: TARGET.item, state: 'pr', pr: 'https://github.com/acme/shop/pull/12', explicitMergeHead: head }) + '\n')
  const { hostReviews } = await import('../src/review/seat.ts')
  const reviews = hostReviews({ root: temporaryDirectory(t), live: false, data: () => data, work: () => null, app: () => ({ workAction: async () => ({}) }), runtime: async () => undefined })
  t.after(() => reviews.close())
  const { reviewHandlers } = await import('../src/review/seat.ts')
  await reviewHandlers(reviews, 'hobkin')['review.stop']!({ id: 'pr:acme/shop/13', mergeHead: head })
  for (const id of [ID, 'pr:acme/shop/12', 'pr:acme/shop/13']) assert.equal(reviews.prepare(id, { head }).state, 'idle')
  assert.equal(reviews.prepare('pr:acme/shop/12', { head: 'b'.repeat(40) }).state, 'preparing')
  await reviews.settled()
})

/** A project with main and a finished Hobkin branch on it. Only this test's folders are touched. */
function project(t: TestContext) {
  const repo = join(temporaryDirectory(t), 'repo')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  const write = (path: string, text: string) => {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  git('init', '--quiet', '--initial-branch=main')
  write('src/total.js', 'export const total = (a, b) => a + b\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Start')
  git('checkout', '--quiet', '-b', BRANCH)
  write('src/total.js', 'export const total = (a, b) => Math.round(a + b)\n')
  git('commit', '--quiet', '-am', 'Round the total')
  const head = git('rev-parse', 'HEAD')
  git('checkout', '--quiet', 'main')
  /** An agent reworks the change on its branch: a new commit there, which the card does not know yet. */
  const rework = (text: string) => {
    git('checkout', '--quiet', BRANCH)
    write('src/total.js', text)
    git('commit', '--quiet', '-am', 'Rework the total')
    git('checkout', '--quiet', 'main')
    return git('rev-parse', BRANCH)
  }
  return { repo, head, rework }
}

/** An engine that writes its progress as the real one does, then finishes, fails, or runs until it is stopped. */
function engineThat(does: 'finishes' | 'fails' | 'runs') {
  const runs: AssessRequest[] = []
  const engine: AssessRun = (request) => {
    runs.push(request)
    writeFileSync(join(request.out, 'progress.json'), '{}')
    if (does === 'fails') return Promise.reject(new Error('the test command was not found'))
    if (does === 'runs') return new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new Error('stopped'))))
    writeFileSync(join(request.out, 'story.md'), '# Round the total\n')
    return Promise.resolve({ units: { units: [{ level: 'safe', critical: false }] }, storyBy: 'host' })
  }
  return { engine, runs }
}

/** A host on `root`: its reviews of the shop's finished change, with the card naming `card` and the engine given. */
function hostOn(t: TestContext, { root, repo, card, engine, now, pullHead, notice }: { root: string; repo: string; card: () => string; engine: AssessRun; now?: () => number; pullHead?: () => string | null; notice?: () => void }) {
  const assessments = new Assessments({ root, run: engine, repoOf: () => repo })
  const reads: string[] = []
  const source = changeSource({ find: () => ({ project: 'shop', title: 'Round the total', branch: BRANCH, head: card() }), repoOf: () => repo, baseOf: async () => 'main' })
  const reviews = new Reviews({
    store: reviewStore(root),
    sources: {
      change: {
        head: (target) => source.head(target),
        read: (target, at) => {
          reads.push(at)
          return source.read(target, at)
        },
      },
      pull: { head: async () => pullHead?.() ?? null, read: async () => Promise.reject(new Error('no pull requests here')) },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: () => pullHead ? { branch: BRANCH, pr: 'https://github.com/acme/shop/pull/3', landing: 'mergePr', yes: 'Merge pull request' } : null,
    head: () => card(),
    ...(notice ? { onReady: notice } : {}),
    assessments,
    ...(now ? { now } : {}),
  })
  t.after(() => reviews.close())
  return { reviews, assessments, reads }
}

async function until(ready: () => boolean) {
  for (let turn = 0; turn < 400 && !ready(); turn += 1) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(ready(), 'it came to pass in time')
}

test("a finished change's review that was cut short starts again by itself, once for its commit", async (t) => {
  const { repo, head } = project(t)
  const root = temporaryDirectory(t)

  // The host quits while the change's AI review is under way.
  const quitting = engineThat('runs')
  const first = hostOn(t, { root, repo, card: () => head, engine: quitting.engine })
  first.reviews.prepare(ID)
  await until(() => quitting.runs.length === 1)
  first.reviews.close()
  await first.assessments.settled()

  // The next host's background starts it again, with no click.
  const finishing = engineThat('finishes')
  const second = hostOn(t, { root, repo, card: () => head, engine: finishing.engine })
  assert.equal(second.reviews.status(ID).assessment?.state, 'failed', 'until then it reads as stopped before it finished')
  second.reviews.watch([{ id: ID, head }])
  await second.assessments.settled()
  assert.equal(finishing.runs.length, 1)
  assert.equal(second.reviews.status(ID).assessment?.state, 'ready')

  // Cut short again after it was started again: the next host leaves it, so a review that keeps dying costs one more run.
  rmSummary(root, head)
  const third = hostOn(t, { root, repo, card: () => head, engine: finishing.engine })
  third.reviews.watch([{ id: ID, head }])
  await third.assessments.settled()
  assert.equal(finishing.runs.length, 1, 'not started a second time for the same commit')
  assert.match(third.reviews.status(ID).assessment?.error ?? '', /stopped before it finished twice/)
})

/** As a run that was cut short after it took the place of a finished one: its progress stays, and no answer. */
function rmSummary(root: string, head: string) {
  rmSync(join(assessmentFolder(root, TARGET, head), 'summary.json'), { force: true })
}

test('a review that failed with a reason of its own is not started again by itself, after a restart either', async (t) => {
  const { repo, head } = project(t)
  const root = temporaryDirectory(t)
  const failing = engineThat('fails')
  const first = hostOn(t, { root, repo, card: () => head, engine: failing.engine })
  first.reviews.prepare(ID)
  await first.reviews.settled(ID)
  await first.assessments.settled()
  assert.equal(failing.runs.length, 1)
  first.reviews.close()

  const later = engineThat('finishes')
  const second = hostOn(t, { root, repo, card: () => head, engine: later.engine })
  second.reviews.watch([{ id: ID, head }])
  await second.assessments.settled()
  assert.equal(later.runs.length, 0)
  const { assessment } = second.reviews.status(ID)
  assert.deepEqual([assessment?.state, assessment?.error], ['failed', 'the test command was not found'], 'it says its own reason')
})

test('a review the user stopped is not started again by itself after a restart', async (t) => {
  const { repo, head } = project(t)
  const root = temporaryDirectory(t)
  const running = engineThat('runs')
  const first = hostOn(t, { root, repo, card: () => head, engine: running.engine })
  first.reviews.prepare(ID)
  await until(() => running.runs.length === 1)
  first.reviews.stop(ID)
  await first.assessments.settled()
  first.reviews.close()

  const later = engineThat('finishes')
  const second = hostOn(t, { root, repo, card: () => head, engine: later.engine })
  second.reviews.watch([{ id: ID, head }])
  await second.assessments.settled()
  assert.equal(later.runs.length, 0)
  assert.equal(second.reviews.status(ID).assessment?.error, 'Stopped before it finished, as you asked.')
})

test('a branch and card moving without a tracked pull do not start a review or send a notice, but a manual ask still works', async (t) => {
  const { repo, head, rework } = project(t)
  const root = temporaryDirectory(t)
  let card = head
  let notices = 0
  const finishing = engineThat('finishes')
  const { reviews, assessments, reads } = hostOn(t, { root, repo, card: () => card, engine: finishing.engine, notice: () => { notices++ } })
  reviews.watch([{ id: ID, head }])
  await reviews.settled()
  await assessments.settled()
  assert.deepEqual(reads, [head])
  const before = notices
  card = rework('export const total = (a, b) => a + b + 1\n')
  reviews.watch([{ id: ID, head: card }])
  await reviews.settled()
  await assessments.settled()
  assert.deepEqual(reads, [head])
  assert.equal(finishing.runs.length, 1)
  assert.equal(notices, before)
  reviews.prepare(ID, { asked: true })
  await reviews.settled()
  await assessments.settled()
  assert.deepEqual(reads, [head, card])
})

test('a tracked open pull moving is reviewed at its exact new head, once, until it closes', async (t) => {
  const { repo, head, rework } = project(t)
  const root = temporaryDirectory(t)
  let now = 1_000_000
  const finishing = engineThat('finishes')
  let pull: string | null = head
  const { reviews, assessments, reads } = hostOn(t, { root, repo, card: () => head, engine: finishing.engine, now: () => now, pullHead: () => pull })
  reviews.prepare(ID)
  await reviews.settled(ID)
  await assessments.settled()
  assert.deepEqual(reads, [head])

  // An agent reworks the change. Hobkin's card still names the commit it last published.
  const moved = rework('export const total = (a, b) => Math.round((a + b) * 100) / 100\n')
  pull = moved
  const again = rework('export const total = (a, b) => Math.round(a + b + 0)\n')
  reviews.watch([{ id: ID, head }])
  await Promise.resolve()
  await reviews.settled()
  assert.deepEqual(reads, [head], 'a new hosted commit waits ten minutes')
  now += 600_000
  reviews.watch([{ id: ID, head }])
  await until(() => reads.length === 2)
  await reviews.settled()
  await assessments.settled()
  assert.equal(reads[1], moved, 'the graph is drawn at the commit the branch is at')
  assert.equal(finishing.runs.at(-1)?.head, moved, 'and the AI review runs there')
  assert.equal(reviews.status(ID).head, moved)
  assert.equal(reviews.get(ID).review.change.head, moved)

  // The branch moves again within the minute: the background does not ask git again until the minute is up.
  pull = again
  now += 30_000
  reviews.watch([{ id: ID, head }])
  await new Promise((resolve) => setTimeout(resolve, 50))
  await reviews.settled()
  assert.equal(reads.length, 2)
  now += 31_000
  reviews.watch([{ id: ID, head }])
  await Promise.resolve()
  await reviews.settled()
  assert.equal(reads.length, 2)
  now += 600_000
  reviews.watch([{ id: ID, head }])
  await until(() => reads.length === 3)
  await reviews.settled()
  await assessments.settled()
  assert.equal(reads[2], again)
  assert.equal(existsSync(join(assessmentFolder(root, TARGET, again), 'summary.json')), true)
  pull = null
  rework('export const total = (a, b) => a + b + 2\n')
  now += 61_000
  reviews.watch([{ id: ID, head }])
  await reviews.settled()
  await assessments.settled()
  assert.deepEqual(reads, [head, moved, again])
})

test('a finished change whose review has not started is listed as waiting its turn, and one the user removed is not', async (t) => {
  const root = temporaryDirectory(t)
  const sample = sampleReviewSource()
  const head = await sample.head(TARGET)
  const reviews = new Reviews({
    store: reviewStore(root),
    sources: { change: sample, pull: sample },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
    head: () => head,
  })
  t.after(() => reviews.close())
  const [first, second] = ['change:shop:a1', 'change:shop:b2']

  // The background takes one at a time here: the second waits for a later publish, and nothing of it has started.
  reviews.watch([{ id: first, head }, { id: second, head }], 1)
  const waiting = reviews.list().reviews.find((item) => item.id === second)
  assert.deepEqual([waiting?.state, waiting?.waiting], ['idle', true])
  assert.equal(reviews.list().reviews.find((item) => item.id === first)?.waiting, undefined, 'the first is under way')

  await reviews.settled()
  reviews.watch([{ id: first, head }, { id: second, head }], 1)
  assert.equal(reviews.list().reviews.find((item) => item.id === second)?.waiting, undefined, 'its turn came')
  await reviews.settled()

  // Removed by the user: the background does not build it again at the same commit, so it does not wait for anything.
  await reviews.remove(second)
  reviews.watch([{ id: first, head }, { id: second, head }], 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(!reviews.list().reviews.some((item) => item.id === second), 'nothing is listed for it: following its branch makes no row')
})

test('a pull request a finished change opened is listed while that change has no row the window shows, as once the user removed or stopped its review', async (t) => {
  const root = temporaryDirectory(t)
  const sample = sampleReviewSource()
  const head = await sample.head(TARGET)
  const url = (number: number) => `https://github.com/acme/shop/pull/${number}`
  const review = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
  const files = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8')) as ReviewFileContents[]
  const store = reviewStore(root)
  for (const number of [12, 13]) store.write({ kind: 'pull', owner: 'acme', repo: 'shop', number }, review, files)
  const reviews = new Reviews({
    store,
    sources: { change: sample, pull: sample },
    work: () => ({ workAction: async () => ({}) }),
    card: (_slug, item) => ({ landing: 'mergePr', yes: 'Merge its pull request.', branch: null, pr: url(item === 'a1' ? 12 : 13) }),
    head: () => head,
  })
  t.after(() => reviews.close())
  const [removed, stopped] = ['change:shop:a1', 'change:shop:b2']
  // What the window shows of the list: a review that only is known, as one stopped before anything ran, is no row.
  const listed = () => reviews.list().reviews.filter(shownAsRow).map((item) => item.id)

  // The background prepares both; the second is stopped while it waits behind the first, so nothing of it ran.
  reviews.watch([{ id: removed, head }, { id: stopped, head }])
  await Promise.resolve() // Both linked PR head lookups must confirm the queued commits first.
  reviews.stop(stopped)
  await reviews.settled()
  assert.deepEqual(listed().sort(), [removed, 'pr:acme/shop/13'].sort(), 'the stopped change has no row, so its pull request has')

  await reviews.remove(removed)
  reviews.watch([{ id: removed, head }, { id: stopped, head }])
  await new Promise((resolve) => setTimeout(resolve, 20))
  await reviews.settled()
  assert.deepEqual(listed().sort(), ['pr:acme/shop/12', 'pr:acme/shop/13'])
})

const pull = (number: number, over: Partial<PullRequest> = {}): PullRequest => ({
  repo: 'acme/shop',
  number,
  title: `Pull ${number}`,
  labels: [],
  updatedAt: '2026-11-20T10:00:00Z',
  url: `https://github.com/acme/shop/pull/${number}`,
  draft: false,
  author: 'someone',
  review: 'none',
  checks: 'passing',
  ...over,
})

/** The pull requests a code host lists: the user's own, and those waiting for the user's review. */
interface Lists { pulls: PullRequest[]; reviews: PullRequest[]; sample: boolean }
/** The lists as Change Review's background takes them. */
const known = (lists: Lists) => ({ mine: lists.pulls, waiting: lists.reviews, sample: lists.sample })
function githubWith(lists: Partial<Pick<Lists, 'pulls' | 'reviews'>>, sample = false): Lists {
  return { pulls: [], reviews: [], sample, ...lists }
}

const workWith = (pr: string | null = null) => ({ finished: [{ changes: [{ slug: 'shop', item: '4c9e21', head: 'a'.repeat(40), pr }] }] }) as unknown as WorkState

test('only the opted-in YOLO head starts a change review on publish; repeated publishes join it', async (t) => {
  const { repo, head, rework } = project(t)
  let card = head
  const engine = engineThat('finishes')
  const { reviews, assessments, reads } = hostOn(t, { root: temporaryDirectory(t), repo, card: () => card, engine: engine.engine })
  const publish = ({ global = true, on = true, ready = true, reviewHead = card, branch = BRANCH, paused = false, linkedBot = false } = {}) => {
    const bot = pull(12, { author: 'app/dependabot' })
    const work = {
      finished: [{ changes: [{ ...TARGET, head: card, branch, pr: linkedBot ? `${bot.url}/files` : null }] }],
      workload: { reviewOnFinish: false },
      yolo: { on: global, waits: paused ? 'work mode is paused' : null, projects: [{ slug: 'shop', on, ready, changes: [{ item: TARGET.item, reviewHead }] }] },
    } as unknown as WorkState
    reviews.watch(toPrepare(work, known(githubWith({ reviews: [bot] })), { pulls: 'both' }))
  }
  publish({ global: false })
  publish({ on: false })
  publish({ ready: false })
  publish({ reviewHead: '' })
  publish({ reviewHead: 'b'.repeat(40) })
  publish({ branch: 'dependabot/npm_and_yarn/pkg-2' })
  publish({ linkedBot: true })
  publish({ paused: true })
  await reviews.settled()
  await assessments.settled()
  assert.deepEqual(reads, [])

  const publishTwice = async () => {
    publish()
    publish()
    await reviews.settled()
    await assessments.settled()
  }
  await publishTwice()
  card = rework('export const total = (a, b) => a - b\n')
  await publishTwice()
  assert.deepEqual(reads, [head, card])
  assert.equal(engine.runs.length, 2)
})

test('automatic PR selection coalesces distinct pushes, not polls; restart keeps the deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = Date.now()
  const advance = (ms: number) => { now += ms; t.mock.timers.tick(ms) }
  const root = temporaryDirectory(t)
  const sample = sampleReviewSource()
  const reads: string[] = []
  const sha = (n: number) => n.toString(16).padStart(2, '0').repeat(20)
  const heads = new Map([[1, sha(0)], [2, sha(12)]])
  const source: typeof sample = {
    head: async (target) => target.kind === 'pull' ? heads.get(target.number) ?? null : null,
    read: async (target, head) => {
      reads.push(head)
      const input = await sample.read(target, head)
      return { ...input, capture: { ...input.capture, head } }
    },
  }
  const host = () => new Reviews({ store: reviewStore(root), sources: { pull: source, change: source }, now: () => now, work: () => ({ workAction: async () => null }), card: () => null })
  let reviews = host()
  t.after(() => reviews.close())
  const poll = () => {
    const listed = [...heads].map(([number, head]) => pull(number, { head, updatedAt: new Date(now).toISOString() }))
    reviews.watch(toPrepare(null, { mine: listed, waiting: listed, sample: false }, { pulls: 'both' }))
    return reviews.settled()
  }
  await poll()
  for (let push = 1; push <= 10; push++) {
    advance(59_000)
    heads.set(1, sha(push))
    if (push === 1) heads.set(2, sha(13))
    await poll()
  }
  assert.deepEqual(reads, [sha(0), sha(12)])
  reviews.close()
  reviews = host()
  await poll()
  advance(69_000)
  await reviews.settled()
  assert.deepEqual(reads, [sha(0), sha(12), sha(13)], 'the other PR settled first')
  advance(530_999)
  await poll()
  advance(1)
  await reviews.settled()
  assert.deepEqual(reads, [sha(0), sha(12), sha(13), sha(10)], 'no extra event needed at the deadline')
  heads.set(1, sha(11))
  heads.set(2, sha(14))
  await poll()
  reviews.prepare('pr:acme/shop/1', { byAgent: true })
  await reviews.settled()
  assert.equal(reads.length, 4, 'the background agent waits too')
  await reviews.refresh('pr:acme/shop/1')
  await reviews.settled()
  heads.delete(2)
  await poll()
  advance(600_000)
  await reviews.settled()
  assert.deepEqual(reads.slice(4), [sha(11)], 'manual review bypassed the wait; no repeat or closed PR')

  heads.set(1, sha(15))
  await poll()
  heads.set(1, sha(16)) // The exact-head check learns of a push before the integration refreshes.
  advance(600_000)
  await reviews.settled()
  assert.equal(reads.at(-1), sha(11))
  advance(600_000)
  await reviews.settled()
  assert.equal(reads.at(-1), sha(16), 'the verified head gets its own quiet period and wake')
})

test('a failed obsolete read and a superseded queued read do not block the settled commits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = Date.now()
  const first = 'a'.repeat(40)
  const latest = 'b'.repeat(40)
  let head = first
  let reject!: (error: Error) => void
  const reads: string[] = []
  const sample = sampleReviewSource()
  const source: typeof sample = {
    head: async () => head,
    read: async (target, at) => {
      reads.push(at)
      if (at === first) await new Promise<void>((_, fail) => { reject = fail })
      const input = await sample.read(target, at)
      return { ...input, capture: { ...input.capture, head: at } }
    },
  }
  const reviews = new Reviews({ store: reviewStore(temporaryDirectory(t)), sources: { change: source, pull: source }, now: () => now, card: () => null, work: () => ({ workAction: async () => null }) })
  t.after(() => reviews.close())
  const publish = () => reviews.watch([1, 2].map(n => ({ id: `pr:acme/shop/${n}`, head })), 2)
  publish()
  await Promise.resolve()
  head = latest
  publish()
  reject(new Error('old commit disappeared'))
  await reviews.settled()
  assert.deepEqual(reads, [first])
  now += 600_000
  t.mock.timers.tick(600_000)
  await reviews.settled()
  assert.deepEqual(reads, [first, latest, latest])
})

test('a running Work assessment cannot rate a newer hosted head or duplicate its native review', async (t) => {
  const { repo, head, rework } = project(t)
  let now = 1_000_000
  let card = head
  let finish!: () => void
  const runs: string[] = []
  const engine: AssessRun = async (request) => {
    runs.push(request.head)
    if (request.head === head) await new Promise<void>((resolve) => { finish = resolve })
    return { units: { units: [] }, storyBy: 'host' }
  }
  const { reviews, assessments } = hostOn(t, { root: temporaryDirectory(t), repo, card: () => card, pullHead: () => card, now: () => now, engine })
  const publish = () => {
    const pr = pull(3, { head: card })
    const work = { finished: [{ changes: [{ ...TARGET, head: card, pr: pr.url }] }], yolo: { on: true, projects: [{ slug: 'shop', on: true, ready: true, changes: [{ item: TARGET.item, reviewHead: card }] }] } } as unknown as WorkState
    reviews.watch(toPrepare(work, { mine: [pr], waiting: [pr], sample: false }, { pulls: 'both' }))
  }
  publish()
  await until(() => runs.length > 0)
  card = rework('export const total = () => 2\n')
  publish()
  await Promise.resolve()
  await reviews.settled()
  card = rework('export const total = () => 3\n')
  publish()
  await Promise.resolve()
  await reviews.settled()
  finish()
  await assessments.settled()
  assert.deepEqual(runs, [head])
  assert.equal(reviews.status(ID).assessment?.state, 'idle', 'the old result is not published as the latest')
  now += 600_000
  publish()
  await until(() => runs.length === 2)
  await assessments.settled()
  assert.deepEqual(runs, [head, card])
  assert.equal(reviews.status(ID).assessment?.head, card)
})

test('a project still getting ready has only its own readiness work rated by itself', () => {
  const head = 'a'.repeat(40)
  const work = (change: object, ready = false) => ({
    finished: [{ changes: [{ slug: 'shop', item: '4c9e21', head, branch: 'hobkin/ready-tests', pr: null }] }],
    yolo: { on: true, waits: null, projects: [{ slug: 'shop', on: true, ready, changes: [{ item: '4c9e21', reviewHead: head, ...change }] }] },
  }) as unknown as WorkState
  const admitted = (state: WorkState) => toPrepare(state)[0].reviewHead

  assert.equal(admitted(work({})), null, 'any other change waits for its project to be ready')
  assert.equal(admitted(work({ readiness: true })), head, 'what makes the project ready is rated now')
  assert.equal(admitted(work({}, true)), head)
})

test('reviewOnFinish admits eligible unrated finished Work changes even without a YOLO reviewHead, while honoring exclusions', () => {
  const head = 'a'.repeat(40)
  const base = 'b'.repeat(40)
  const draft = pull(21, { draft: true })
  const botPr = pull(22, { author: 'app/dependabot' })
  const readyPr = pull(23)
  const pulls = known(githubWith({ pulls: [draft, botPr, readyPr] }))
  const makeWork = ({
    reviewOnFinish = true,
    enabled = true,
    waits = null as string | null,
    holding = null as { kind: string } | null,
    projectPaused = false,
    yoloOn = false,
    yoloReviewHead = undefined as string | undefined,
    change = {} as Record<string, unknown>,
  } = {}) => ({
    enabled,
    holding,
    projects: [{ slug: 'shop', paused: projectPaused }],
    finished: [{ changes: [{ slug: 'shop', item: '4c9e21', head, branch: BRANCH, pr: readyPr.url, conflict: false, ...change }] }],
    workload: { reviewOnFinish },
    yolo: { on: yoloOn, waits, projects: [{ slug: 'shop', on: yoloOn, ready: true, changes: [{ item: '4c9e21', ...(yoloReviewHead ? { reviewHead: yoloReviewHead } : {}) }] }] },
  }) as unknown as WorkState

  const admitted = (opts?: Parameters<typeof makeWork>[0]) => toPrepare(makeWork(opts), pulls, { pulls: 'both' })[0]?.reviewHead

  assert.equal(admitted(), head, 'admits finished PR when YOLO is off / mergePulls is off and reviewOnFinish is on')
  assert.equal(admitted({ yoloOn: true }), head, 'admits finished PR when YOLO emitted no reviewHead')
  assert.equal(admitted({ reviewOnFinish: false }), null, 'does not admit when reviewOnFinish is off')
  assert.equal(admitted({ enabled: false }), null, 'does not admit when work mode is off')
  assert.equal(admitted({ waits: 'work mode is paused' }), null, 'does not admit when work mode is paused')
  assert.equal(admitted({ holding: { kind: 'paused' } }), null, 'does not admit when holding is paused')
  assert.equal(admitted({ projectPaused: true }), null, 'does not admit when project is paused')
  assert.equal(admitted({ change: { head: 'shortsha' } }), null, 'requires a full 40-char commit SHA')
  assert.equal(admitted({ change: { head: null } }), null, 'requires a commit SHA')
  assert.equal(admitted({ change: { branch: 'dependabot/npm/pkg-1' } }), null, 'skips bot branches')
  assert.equal(admitted({ change: { branch: 'renovate/typescript-7' } }), null, 'skips renovate branches')
  assert.equal(admitted({ change: { pr: draft.url } }), null, 'skips draft PRs')
  assert.equal(admitted({ change: { pr: botPr.url } }), null, 'skips bot-authored PRs')
  assert.equal(admitted({ change: { conflict: true } }), null, 'skips conflicted changes')

  const nativeScoring = { kind: 'Bug fix', rate: 9, scores: [], floors: [], stale: false, head, base }
  assert.equal(admitted({ change: { scoring: nativeScoring } }), null, 'skips changes already rated natively at this head to free queue slots')
  assert.equal(admitted({ change: { scoring: { ...nativeScoring, stale: true } } }), head, 'admits changes with stale native grades')
  assert.equal(admitted({ change: { scoring: { ...nativeScoring, head: 'c'.repeat(40) } } }), head, 'admits changes whose native grade is for an older head')
  assert.equal(admitted({ change: { scoring: { ...nativeScoring, needs: { by: 'hobkin' } } } }), head, 'admits changes that only have legacy Hobkin run scores')
  assert.equal(admitted({ yoloOn: true, yoloReviewHead: head, change: { scoring: nativeScoring } }), head, 'YOLO visibility re-rate still admits even when already rated')
})

test('pull requests are prepared by themselves only as the setting names them: the user’s own, those waiting for their review, both, or none', () => {
  const github = githubWith({ pulls: [pull(1), pull(2, { draft: true }), pull(3), pull(4, { author: 'app/dependabot' })], reviews: [pull(7), pull(1), pull(5, { author: 'dependabot[bot]' })] })
  const ids = (watched: { id: string }[]) => watched.map(({ id }) => id)

  assert.deepEqual(ids(toPrepare(workWith(), known(github))), [ID], 'none, unless the setting says so')
  assert.deepEqual(ids(toPrepare(workWith(), known(github), { pulls: 'none' })), [ID])
  assert.deepEqual(ids(toPrepare(workWith(), known(github), { pulls: 'mine' })), [ID, 'pr:acme/shop/1', 'pr:acme/shop/3'], 'a draft is not ready for a review')
  assert.deepEqual(ids(toPrepare(workWith(), known(github), { pulls: 'waiting' })), [ID, 'pr:acme/shop/7', 'pr:acme/shop/1'])
  assert.deepEqual(ids(toPrepare(workWith(), known(github), { pulls: 'both' })), [ID, 'pr:acme/shop/1', 'pr:acme/shop/3', 'pr:acme/shop/7'], 'each once')
  assert.deepEqual(toPrepare(workWith(), known(github), { pulls: 'mine' })[1], { id: 'pr:acme/shop/1', updatedAt: '2026-11-20T10:00:00Z' }, 'watched again when it changes on GitHub')

  // A finished change's own pull request is that change's review, and made-up data is never reviewed.
  assert.deepEqual(ids(toPrepare(workWith('https://github.com/Acme/Shop/pull/3'), known(github), { pulls: 'mine' })), [ID, 'pr:acme/shop/1'])
  assert.deepEqual(ids(toPrepare(workWith(), known(githubWith({ pulls: [pull(1)] }, true)), { pulls: 'both' })), [ID])
})

test('with "my pull requests" on, a pull request of the user’s gets an AI review with no click; with it off, none starts', async (t) => {
  const started: AssessJob[] = []
  const assessments = {
    status: () => ({ state: 'idle', head: null }),
    cutShort: () => false,
    start: (job: AssessJob) => {
      started.push(job)
      return { state: 'queued', head: job.head }
    },
    stop: () => false,
    pending: () => [],
    present: () => null,
    read: () => null,
    busy: () => false,
    forget: () => {},
    close: () => {},
  } as unknown as Assessments
  const sample = sampleReviewSource()
  const reviews = new Reviews({ store: reviewStore(temporaryDirectory(t)), sources: { change: sample, pull: sample }, work: () => ({ workAction: async () => ({}) }), card: () => null, assessments })
  t.after(() => reviews.close())
  const github = githubWith({ pulls: [pull(12), pull(13, { author: 'dependabot[bot]' })] })
  const empty = { finished: [] } as unknown as WorkState

  reviews.watch(toPrepare(empty, known(github)))
  await reviews.settled()
  assert.equal(started.length, 0, 'off: nothing starts')

  reviews.watch(toPrepare(empty, known(github), { pulls: 'mine' }))
  await reviews.settled()
  assert.deepEqual(started.map((job) => [job.target, job.head]), [[{ kind: 'pull', owner: 'acme', repo: 'shop', number: 12 }, await sample.head(TARGET)]])

  reviews.prepare('pr:acme/shop/13', { asked: true })
  await reviews.settled()
  assert.deepEqual(started.map((job) => job.target.kind === 'pull' && job.target.number), [12, 13], 'the bot exclusion does not block an explicit review')
})

test('while Hobkin cannot say whether a pull request is its own, that pull request waits, and is looked at again once Hobkin can', async (t) => {
  const sample = sampleReviewSource()
  let own: boolean | null = null
  const reviews = new Reviews({ store: reviewStore(temporaryDirectory(t)), sources: { change: sample, pull: sample }, work: () => ({ workAction: async () => ({}) }), card: () => null, ownPull: () => own })
  t.after(() => reviews.close())
  const wanted = toPrepare({ finished: [] } as unknown as WorkState, known(githubWith({ pulls: [pull(12)] })), { pulls: 'mine' })

  reviews.watch(wanted)
  await reviews.settled()
  assert.equal(reviews.status('pr:acme/shop/12').state, 'idle', 'Hobkin could not be read: nothing is prepared for a pull request that may be its own')

  own = false
  reviews.watch(wanted)
  await reviews.settled()
  assert.equal(reviews.status('pr:acme/shop/12').state, 'ready', 'not Hobkin’s: it is prepared on the next look, at the same version')
  assert.equal(reviews.list().reviews.some((row) => row.id === 'pr:acme/shop/12'), true)

  // Once Hobkin owns that PR as a Work change, any stored standalone `pr:` review is omitted from the list.
  own = true
  assert.equal(reviews.list().reviews.some((row) => row.id === 'pr:acme/shop/12'), false)
})

test('a pull request one of Hobkin’s changes opened is never reviewed by itself, wherever that change stands: finished, left with a note, or sent back to work', async (t) => {
  const data = temporaryDirectory(t)
  const url = (number: number) => `https://github.com/acme/shop/pull/${number}`
  mkdirSync(join(data, 'work', 'shop'), { recursive: true })
  writeFileSync(join(data, 'work', 'projects.jsonl'), `${JSON.stringify({ slug: 'shop' })}\n`)
  // As Hobkin writes them: one change sent back and being reworked, one whose run left a note, one finished.
  const items = [
    { id: 'a1', title: 'Rework the total', state: 'doing', pr: url(12) },
    { id: 'b2', title: 'Left a note', state: 'branch', pr: url(13) },
    { id: 'c3', title: 'Finished', state: 'pr', pr: url(14) },
  ]
  writeFileSync(join(data, 'work', 'shop', 'items.jsonl'), items.map((item) => `${JSON.stringify(item)}\n`).join(''))
  const { hostReviews } = await import('../src/review/seat.ts')
  const reviews = hostReviews({ root: temporaryDirectory(t), live: false, data: () => data, work: () => null, app: () => ({ workAction: async () => ({}) }), runtime: async () => undefined })
  t.after(() => reviews.close())

  const github = githubWith({ pulls: [pull(12), pull(13), pull(14), pull(15)] })
  reviews.watch(toPrepare({ finished: [] } as unknown as WorkState, known(github), { pulls: 'mine' }), 10)
  await reviews.settled()
  assert.deepEqual(
    [12, 13, 14, 15].map((number) => [number, reviews.status(`pr:acme/shop/${number}`).state]),
    [[12, 'idle'], [13, 'idle'], [14, 'idle'], [15, 'ready']],
    'only the user’s own pull request is reviewed by itself',
  )
})
