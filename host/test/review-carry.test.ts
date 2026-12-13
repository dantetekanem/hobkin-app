import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { AssessmentSummary } from '#shared/review/assessment.ts'
import type { Review } from '#shared/review/types.ts'
import type { Vicinity } from '#shared/review/vicinity.ts'
import type { ChecksMode, HostedChecks } from '../../packages/change-review/src/types.ts'
import { assessmentFolder, Assessments } from '../src/review/assessment.ts'
import { carryReview, runTests, type TestRun } from '../src/review/carry.ts'
import { reviewedAt, Reviews } from '../src/review/reviews.ts'
import { reviewStore } from '../src/review/store.ts'
import { recordUsage, tokensIn } from '../src/review/usage.ts'
import { temporaryDirectory } from './support.ts'

const TARGET = { kind: 'change' as const, slug: 'shop', item: '4c9e21' }
const BRANCH = 'hobkin/4c9e21-round-the-total'

/** The changed file: it imports the rate, and names the receipt's words it reads. */
const TOTAL_AT_BASE = "import { rate } from './rate.js'\nexport const receipt = 'prompts/receipt.md'\nexport const total = (a, b) => (a + b) * rate\n"
const TOTAL_AT_HEAD = "import { rate } from './rate.js'\nexport const receipt = 'prompts/receipt.md'\nexport const total = (a, b) => Math.round((a + b) * rate)\n"

/** A project with main and a finished branch on it, and the change's review and change review built at the branch's commit. */
function reviewed(t: TestContext, { callers = [] }: { callers?: { path: string; title: string }[] } = {}) {
  const repo = join(temporaryDirectory(t), 'repo')
  const root = temporaryDirectory(t)
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  const write = (path: string, text: string) => {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  git('init', '--quiet', '--initial-branch=main')
  write('src/total.js', TOTAL_AT_BASE)
  write('src/rate.js', 'export const rate = 1\n')
  write('src/other.js', 'export const other = 1\n')
  write('prompts/receipt.md', 'Total\n')
  write('test/support/items.js', 'export const items = []\n')
  write('test/total.test.js', "import { items } from './support/items.js'\nimport { total } from '../src/total.js'\ntest('total', () => {})\n")
  write('test/rate.test.js', "import { rate } from '../src/rate.js'\ntest('rate', () => {})\n")
  git('add', '.')
  git('commit', '--quiet', '-m', 'Start')
  const start = git('rev-parse', 'HEAD')
  git('checkout', '--quiet', '-b', BRANCH)
  write('src/total.js', TOTAL_AT_HEAD)
  git('commit', '--quiet', '-am', 'Round the total')
  const built = git('rev-parse', 'HEAD')
  git('checkout', '--quiet', 'main')

  const review = {
    change: { project: 'shop', item: TARGET.item, title: 'Round the total', branch: BRANCH, base: start, head: built },
    nodes: callers.map(({ path, title }, index) => ({ id: `v${index + 1}`, kind: 'context', title, subtitle: path, change: 'unchanged', summary: '', lifecycle: { role: 'caller', hops: 1 }, anchors: [], position: { x: 0, y: 0 } })),
  } as unknown as Review
  const files = [{ fileId: 'src/total.js', path: 'src/total.js', base: TOTAL_AT_BASE, head: TOTAL_AT_HEAD, binary: false }]
  const store = reviewStore(root)
  store.write(TARGET, review, files, { preparedAt: '2026-11-22T10:00:00.000Z', storyBy: 'host' })
  const folder = assessmentFolder(root, TARGET, built)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'graph.json'), JSON.stringify({ nodes: [], runs: [{ kind: 'baseline', tests: ['test/total.test.js'], failed: [], outcome: 'passed', exit_code: 0 }] }))
  writeFileSync(join(folder, 'units.json'), JSON.stringify({ units: [] }))
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({ level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '2026-11-22T10:00:00.000Z' } satisfies AssessmentSummary))

  /** main moves on with `files`, and the branch is rebased onto it: its commits are the same ones on a newer start. */
  const rebaseOnto = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) write(path, text)
    git('add', '.')
    git('commit', '--quiet', '-m', 'Main moves on')
    git('checkout', '--quiet', BRANCH)
    git('rebase', '--quiet', 'main')
    const head = git('rev-parse', 'HEAD')
    git('checkout', '--quiet', 'main')
    return head
  }
  /** The branch gets one commit of `files` on top. */
  const commitOnBranch = (files: Record<string, string>) => {
    git('checkout', '--quiet', BRANCH)
    for (const [path, text] of Object.entries(files)) write(path, text)
    git('add', '.')
    git('commit', '--quiet', '-m', 'More')
    const head = git('rev-parse', 'HEAD')
    git('checkout', '--quiet', 'main')
    return head
  }
  return { repo, root, store, built, folder, rebaseOnto, commitOnBranch }
}

/**
 * The carry, with a stand-in scan and test run that count what they are asked, and the repository as its checkout.
 * `checks` is how much of the project's checks hobkin runs itself, and `hosted` what its code host says of a commit.
 */
function carrier(
  { repo, root, store }: ReturnType<typeof reviewed>,
  { scan = { links: [] }, passes = true, checks, hosted }: { scan?: Vicinity; passes?: boolean; checks?: ChecksMode; hosted?: (head: string) => Promise<HostedChecks | null> } = {},
) {
  const ran: string[][] = []
  const tests: TestRun = async (_tree, files) => {
    ran.push([...files])
    return passes ? { passed: true } : { passed: false, why: 'test/total.test.js failed.' }
  }
  const carry = (head: string) =>
    carryReview({ root, store, inTree: (_target, _repo, _head, use) => use(repo), target: TARGET, repo, into: 'main', head, scan: async () => scan, tests, ...(checks ? { checks } : {}), ...(hosted ? { hostedAt: hosted } : {}) })
  return { carry, ran }
}

const JOB = 'https://github.com/acme/shop/actions/runs/7/job/9'
/**
 * What the code host says of a commit: one CI check there, ended as given, or still running, whose job's log names
 * each of `passed` as a test file it ran and passed, on the commit itself or, with `mergeBase`, merged with that base.
 */
const checkedAt = (head: string, conclusion: string | null = 'success', { passed = ['test/total.test.js'], mergeBase }: { passed?: string[]; mergeBase?: string } = {}): HostedChecks => ({
  status: 'available',
  headSha: head,
  truncated: false,
  checks: [{ name: 'test', status: conclusion === null ? 'in_progress' : 'completed', conclusion, headSha: head }],
  ci: [{ name: 'test', url: JOB, conclusion, files: passed.map((path) => ({ path, outcome: 'passed' as const })), wholeSuites: [], ...(mergeBase ? { merge: true, mergeHead: head, mergeBase, checkedOut: 'd'.repeat(40) } : { merge: false, checkedOut: head }) }],
})
const carriedSummary = (project: ReturnType<typeof reviewed>, head: string) => (JSON.parse(readFileSync(join(assessmentFolder(project.root, TARGET, head), 'summary.json'), 'utf8')) as AssessmentSummary).carried

test('a change rebased with the same commits onto a main that changed nothing it read is carried: no model call, one test run at the new commit', async (t) => {
  const project = reviewed(t)
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
  const { carry, ran } = carrier(project)

  const carried = await carry(head)

  const start = readHeadOf(project.repo, 'main')
  assert.deepEqual(carried, { carried: true, from: project.built, why: `Only its start moved: the same commits on ${start.slice(0, 7)}, and nothing it depends on changed.` })
  assert.deepEqual(ran, [['test/total.test.js']])
  assert.ok(project.store.has(TARGET, head))
  const summary = JSON.parse(readFileSync(join(assessmentFolder(project.root, TARGET, head), 'summary.json'), 'utf8')) as AssessmentSummary
  assert.deepEqual(summary.carried, { from: project.built, why: carried.why, tests: 1 })
  assert.deepEqual(summary.range, { base: start, head }, 'the newly validated range, not the range that was graded')
  assert.deepEqual(JSON.parse(readFileSync(join(assessmentFolder(project.root, TARGET, head), 'units.json'), 'utf8')), { units: [] }, 'its units come along')
})

test("a new commit where CI's jobs passed each of the change's tests carries with no test run", async (t) => {
  for (const checks of ['once', 'hosted'] as const) {
    const project = reviewed(t)
    const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
    const read: string[] = []
    const { carry, ran } = carrier(project, { checks, hosted: async (at) => (read.push(at), checkedAt(at)) })

    const carried = await carry(head)

    assert.equal(carried.carried, true, checks)
    assert.deepEqual(ran, [], `${checks}: no test ran here`)
    assert.deepEqual(read, [head], `${checks}: CI was read at the new commit, and nowhere else`)
    assert.ok(project.store.has(TARGET, head), checks)
    assert.deepEqual([carriedSummary(project, head)?.from, carriedSummary(project, head)?.tests], [project.built, 0], `${checks}: the summary counts no test run at the new commit`)
  }
})

test('CI that did not pass at exactly the new commit carries nothing: checking once, the tests run there as before; with hosted checks, the review is built again', async (t) => {
  const notPassed: [string, (head: string, built: string) => HostedChecks | null][] = [
    ['still running', (head) => checkedAt(head, null)],
    ['skipped', (head) => checkedAt(head, 'skipped')],
    ['cancelled', (head) => checkedAt(head, 'cancelled')],
    ['passed at the commit the review was built for', (_head, built) => checkedAt(built)],
    ['a list that was cut short', (head) => ({ ...checkedAt(head), truncated: true })],
    ['could not be read', () => null],
  ]
  for (const [name, said] of notPassed) {
    const project = reviewed(t)
    const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
    const { carry, ran } = carrier(project, { checks: 'once', hosted: async (at) => said(at, project.built) })

    assert.equal((await carry(head)).carried, true, name)
    assert.deepEqual(ran, [['test/total.test.js']], `${name}: its tests ran at the new commit`)
    assert.equal(carriedSummary(project, head)?.tests, 1, name)
  }

  const project = reviewed(t)
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
  const { carry, ran } = carrier(project, { checks: 'hosted', hosted: async (at) => checkedAt(at, null) })
  const left = await carry(head)
  assert.equal(left.carried, false)
  assert.deepEqual(ran, [], 'hosted checks run no test here')
  assert.equal(project.store.has(TARGET, head), false, 'so the review is built again in its turn')
})

test("CI stands only for the test files its jobs' logs name as passed at the new commit: checking once, the rest run here; with hosted checks, any left builds the review again", async (t) => {
  const twoTests = { nodes: [], runs: ['test/total.test.js', 'test/rate.test.js'].map((path) => ({ kind: 'baseline', tests: [path], failed: [], outcome: 'passed', exit_code: 0 })) }
  const named = (passed: string[]) => async (at: string) => checkedAt(at, 'success', { passed })

  const cases: [string, ReturnType<typeof named>, string[][]][] = [
    ['a green CI that ran no test, such as a lint alone', named([]), [['test/rate.test.js', 'test/total.test.js']]],
    ['a green CI that ran one of the two', named(['test/total.test.js']), [['test/rate.test.js']]],
  ]
  for (const [name, hosted, runHere] of cases) {
    const project = reviewed(t)
    writeFileSync(join(project.folder, 'graph.json'), JSON.stringify(twoTests))
    const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
    const { carry, ran } = carrier(project, { checks: 'once', hosted })

    const carried = await carry(head)
    assert.equal(carried.carried, true, `${name}: ${carried.why}`)
    assert.deepEqual(ran, runHere, `${name}: what CI did not name ran at the new commit`)
    assert.equal(carriedSummary(project, head)?.tests, runHere[0]!.length, `${name}: the summary counts what ran here`)

    const hostedProject = reviewed(t)
    writeFileSync(join(hostedProject.folder, 'graph.json'), JSON.stringify(twoTests))
    const hostedHead = hostedProject.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
    const hostedCarry = carrier(hostedProject, { checks: 'hosted', hosted })
    assert.equal((await hostedCarry.carry(hostedHead)).carried, false, `${name}: hosted`)
    assert.deepEqual(hostedCarry.ran, [], `${name}: hosted checks run no test here`)
  }

  const project = reviewed(t)
  writeFileSync(join(project.folder, 'graph.json'), JSON.stringify(twoTests))
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
  const { carry, ran } = carrier(project, { checks: 'once', hosted: named(['test/rate.test.js', 'test/total.test.js']) })
  const carried = await carry(head)
  assert.deepEqual([carried.carried, ran, carriedSummary(project, head)?.tests], [true, [], 0], 'both named: nothing runs here')
  assert.match(carried.why, /CI passed its 2 test files at [0-9a-f]{7}, so they were not run again here\.$/)
})

test("a job that tested the pull request merged with its base stands for the new commit only when that commit holds the base", async (t) => {
  for (const [name, holds] of [['a base the new commit holds', true], ['a base it does not hold', false]] as const) {
    const project = reviewed(t)
    const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
    const mergeBase = holds ? readHeadOf(project.repo, 'main') : 'f'.repeat(40)
    const { carry, ran } = carrier(project, { checks: 'once', hosted: async (at) => checkedAt(at, 'success', { mergeBase }) })

    assert.equal((await carry(head)).carried, true, name)
    assert.deepEqual(ran, holds ? [] : [['test/total.test.js']], name)
  }
})

test('with every check run again, CI at the new commit is not read: the tests run there as before', async (t) => {
  const project = reviewed(t)
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
  const read: string[] = []
  const { carry, ran } = carrier(project, { checks: 'again', hosted: async (at) => (read.push(at), checkedAt(at)) })

  const carried = await carry(head)

  assert.equal(carried.carried, true)
  assert.deepEqual([ran, read], [[['test/total.test.js']], []])
  assert.equal(carriedSummary(project, head)?.tests, 1)
})

test("a review that left its tests to CI holds the change to those files at a new commit, as it does the ones it ran", async (t) => {
  const leftToCi = { nodes: [], runs: [], checks: 'once', passed_in_ci: [{ path: 'test/total.test.js', job: 'test', url: 'https://github.com/acme/shop/actions/runs/7/job/9' }] }
  const project = reviewed(t)
  writeFileSync(join(project.folder, 'graph.json'), JSON.stringify(leftToCi))
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
  const { carry, ran } = carrier(project)
  assert.equal((await carry(head)).carried, true)
  assert.deepEqual(ran, [['test/total.test.js']], 'run at the new commit, where nothing says CI passed')

  const changed = reviewed(t)
  writeFileSync(join(changed.folder, 'graph.json'), JSON.stringify(leftToCi))
  const moved = changed.rebaseOnto({ 'test/total.test.js': "test('total', () => { expect(1).toBe(1) })\n" })
  assert.deepEqual(await carrier(changed, { checks: 'once', hosted: async (at) => checkedAt(at) }).carry(moved), { carried: false, why: 'The test test/total.test.js changed since.' })
})

test('main changed a file the review read, or a caller of a changed definition: it is built again', async (t) => {
  const changedTest = reviewed(t)
  const head = changedTest.rebaseOnto({ 'test/total.test.js': "test('total', () => { expect(1).toBe(1) })\n" })
  assert.deepEqual(await carrier(changedTest).carry(head), { carried: false, why: 'The test test/total.test.js changed since.' })

  const newCaller = reviewed(t)
  const moved = newCaller.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
  const caller: Vicinity = { links: [{ near: { changed: { path: 'src/total.js', line: 1 } }, other: { path: 'src/other.js', symbol: 'other', startLine: 1, endLine: 1 }, direction: 'caller', hops: 1, call: { line: 1, name: 'total' }, proven: true }] }
  const { carry, ran } = carrier(newCaller, { scan: caller })
  assert.deepEqual(await carry(moved), { carried: false, why: 'The scan finds other callers of the changed code now.' })
  assert.deepEqual(ran, [], 'nothing runs once it does not hold')
})

test('a carried review whose tests fail at the new commit is built again in its turn', async (t) => {
  const project = reviewed(t)
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })

  const carried = await carrier(project, { passes: false }).carry(head)

  assert.deepEqual(carried, { carried: false, why: `Its tests did not pass at ${head.slice(0, 7)}: test/total.test.js failed.` })
  assert.equal(project.store.has(TARGET, head), false)
})

test('commits of specs or docs alone carry the review and say so', async (t) => {
  const project = reviewed(t)
  const head = project.commitOnBranch({ '_specs/058/spec.md': '# The line\n', 'docs/notes.md': 'Notes.\n' })

  const carried = await carrier(project).carry(head)

  assert.deepEqual(carried, { carried: true, from: project.built, why: 'Only specs or docs nothing reads changed since the commit it was built for, so the code it read is the same.' })
  // Code on top is no carry.
  const coded = project.commitOnBranch({ 'src/other.js': 'export const other = 3\n' })
  assert.deepEqual(await carrier(project).carry(coded), { carried: false, why: 'Its code changed since the commit it was built for: src/other.js is no spec or document nothing reads.' })
})

test('the background carries a change whose tracked pull moved instead of building it again, and says where from', async (t) => {
  const project = reviewed(t)
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })
  const { carry } = carrier(project)
  const reads: string[] = []
  // A pull request that just moved waits ten minutes for its pushes to settle before the background looks again.
  let clock = Date.parse('2026-11-22T11:00:00.000Z')
  const assessments = new Assessments({ root: project.root, run: async () => Promise.reject(new Error('no model is asked')), repoOf: () => project.repo })
  const reviews = new Reviews({
    store: project.store,
    sources: {
      change: { head: async () => head, read: async (_target, at) => (reads.push(at), Promise.reject(new Error('not built here'))) },
      pull: { head: async () => head, read: async () => Promise.reject(new Error('no')) },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: () => ({ branch: null, pr: 'https://github.com/acme/shop/pull/3', landing: 'mergePr', yes: 'Merge pull request' }),
    head: () => head,
    assessments,
    carry: (_target, at) => carry(at),
    now: () => clock,
  })
  t.after(() => reviews.close())

  const watched = [{ id: 'change:shop:4c9e21', head, project: 'Shop' }]
  reviews.watch(watched)
  await new Promise((resolve) => setTimeout(resolve, 50))
  clock += 10 * 60_000 + 1
  reviews.watch(watched)
  for (let turn = 0; turn < 100 && !project.store.has(TARGET, head); turn += 1) await new Promise((resolve) => setTimeout(resolve, 20))

  assert.deepEqual(reads, [], 'nothing was built again')
  const status = reviews.status('change:shop:4c9e21')
  assert.deepEqual([status.state, status.stale, status.carried?.from], ['ready', false, project.built])
  assert.equal(reviews.list().reviews.find((row) => row.id === 'change:shop:4c9e21')?.carried?.from, project.built)
})

/** Reviews over the project's review, whose builds are only counted, by the commit each would read. */
function rebuilding(t: TestContext, project: ReturnType<typeof reviewed>) {
  const reads: string[] = []
  const reviews = new Reviews({
    store: project.store,
    sources: {
      change: { head: async () => project.built, read: async (_target, at) => (reads.push(at), Promise.reject(new Error('not built here'))) },
      pull: { head: async () => null, read: async () => Promise.reject(new Error('no')) },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
    head: () => project.built,
    assessments: new Assessments({ root: project.root, run: async () => Promise.reject(new Error('no model is asked')), repoOf: () => project.repo }),
  })
  t.after(() => reviews.close())
  return { reviews, reads }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

test('Review again with nothing changed says so, and that it costs a whole review, and builds only on a second press', async (t) => {
  const project = reviewed(t)
  const { reviews, reads } = rebuilding(t, project)

  const first = reviews.prepare('change:shop:4c9e21', { refresh: true, asked: true })
  await settle()

  assert.equal(first.again?.why, 'Nothing changed since this review: building it again costs a whole review, with its tests and its model calls. Ask again to build it.')
  assert.deepEqual(reads, [])

  reviews.prepare('change:shop:4c9e21', { refresh: true, asked: true })
  await settle()
  assert.deepEqual(reads, [project.built], 'the second press builds it')
})

test("Run again on a review that gave no deployment verdict, or whose tests did not run, builds on the first press: that is hobkin's to fix", async (t) => {
  const unrun = { nodes: [], runs: [{ kind: 'baseline', tests: ['test/total.test.js'], failed: [], outcome: 'setup-failed', exit_code: 1, not_run: 'Could not find rack-3.2.9 (Bundler::GemNotFound).' }] }
  const noVerdict = { level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '2026-11-22T10:00:00.000Z', deploy: null, why: 'Baseline: setup failed; tests did not run.' } satisfies AssessmentSummary
  for (const [file, saved] of [['graph.json', unrun], ['summary.json', noVerdict]] as const) {
    const project = reviewed(t)
    writeFileSync(join(project.folder, file), JSON.stringify(saved))
    const { reviews, reads } = rebuilding(t, project)

    const first = reviews.prepare('change:shop:4c9e21', { refresh: true, asked: true })
    await settle()

    assert.equal(first.again, undefined, file)
    assert.deepEqual(reads, [project.built], file)
  }
})

test('main changed something the change imports, calls or names, or that its tests import: it is built again', async (t) => {
  const refusals: [Record<string, string>, Vicinity | undefined, RegExp][] = [
    [{ 'src/rate.js': 'export const rate = 2\n' }, undefined, /src\/rate\.js, which the change or its tests use, changed/],
    [{ 'src/tax.js': 'export const tax = 2\n' }, { links: [{ near: { changed: { path: 'src/total.js', line: 3 } }, other: { path: 'src/tax.js', symbol: 'tax', startLine: 1, endLine: 1 }, direction: 'callee', hops: 1, call: { line: 3, name: 'tax' }, proven: true }] }, /src\/tax\.js, which the change or its tests use, changed/],
    [{ 'test/support/items.js': 'export const items = [1]\n' }, undefined, /the test test\/support\/items\.js changed/],
    [{ 'prompts/receipt.md': 'Total due\n' }, undefined, /prompts\/receipt\.md, which the change or its tests name, changed/],
  ]
  for (const [files, scan, why] of refusals) {
    const project = reviewed(t)
    const head = project.rebaseOnto(files)
    const { carry, ran } = carrier(project, scan ? { scan } : {})
    const carried = await carry(head)
    assert.equal(carried.carried, false, Object.keys(files)[0])
    assert.match(carried.why, why)
    assert.deepEqual(ran, [], 'nothing runs once it does not hold')
  }
})

test('main changed a manifest, a lockfile, a config, a migration, a schema or added a test: it is built again', async (t) => {
  for (const path of ['package.json', 'pnpm-lock.yaml', 'config/limits.json', 'db/migrate/20261123_add_cents.rb', 'db/schema.rb', 'test/rounding.test.js']) {
    const project = reviewed(t)
    const head = project.rebaseOnto({ [path]: '{}\n' })
    const carried = await carrier(project).carry(head)
    assert.equal(carried.carried, false, path)
    assert.match(carried.why, new RegExp(path.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')), path)
  }
})

test('a Markdown file the code reads is code, so a branch commit of it alone builds the review again', async (t) => {
  const project = reviewed(t)
  const head = project.commitOnBranch({ 'prompts/receipt.md': 'Total due\n' })

  const carried = await carrier(project).carry(head)

  assert.deepEqual(carried, { carried: false, why: 'Its code changed since the commit it was built for: prompts/receipt.md is no spec or document nothing reads.' })
})

test("the change's tests carry it only when the runner counts every one passed: none skipped, and at least one", async (t) => {
  const tree = temporaryDirectory(t)
  writeFileSync(join(tree, 'package.json'), JSON.stringify({ name: 'shop', type: 'module', scripts: { test: 'node --test' } }))
  mkdirSync(join(tree, 'test'))
  writeFileSync(join(tree, 'test', 'passes.test.js'), "import { test } from 'node:test'\ntest('adds', () => {})\n")
  writeFileSync(join(tree, 'test', 'skips.test.js'), "import { test } from 'node:test'\ntest('adds', { skip: true }, () => {})\n")
  writeFileSync(join(tree, 'test', 'empty.test.js'), "// No test here.\n")

  assert.deepEqual(await runTests(tree, ['test/passes.test.js']), { passed: true })
  const skipped = await runTests(tree, ['test/skips.test.js'])
  assert.deepEqual([skipped.passed, skipped.why], [false, 'test/skips.test.js: 1 test skipped, so the change\'s tests did not all run.'])
  const none = await runTests(tree, ['test/empty.test.js'])
  assert.deepEqual([none.passed, none.why], [false, 'test/empty.test.js: no test ran.'])
})

function readHeadOf(repo: string, ref: string): string {
  return execFileSync('git', ['-C', repo, 'rev-parse', ref], { encoding: 'utf8' }).trim()
}

test('a verdict on a carried review says it was carried, from which commit, and that its tests ran at the one it merges', () => {
  const at = 'd'.repeat(40)

  assert.equal(reviewedAt(at), 'At commit ddddddd, the one this review was built from.')
  assert.equal(reviewedAt(at, { from: 'c'.repeat(40), why: 'Only its start moved.' }), 'Carried from ccccccc to ddddddd, its tests run at ddddddd: this review was built from ccccccc.')
})

test("a carried review keeps no copy of the model calls it was built with, so their tokens count once: its own usage is its test run", async (t) => {
  const project = reviewed(t)
  recordUsage(assessmentFolder(project.root, TARGET, project.built), { pass: 'review', tier: 'high', model: 'a', at: '2026-11-22T10:00:00.000Z', input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, tokens: 1100 })
  const head = project.rebaseOnto({ 'src/other.js': 'export const other = 2\n' })

  await carrier(project).carry(head)

  const folder = assessmentFolder(project.root, TARGET, head)
  assert.equal(tokensIn(folder), null)
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'usage.json'), 'utf8')), { calls: [], carried: { from: project.built, tests: 1, at: JSON.parse(readFileSync(join(folder, 'summary.json'), 'utf8')).at } })
})
