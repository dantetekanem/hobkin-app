import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { captureChange } from '#shared/review/capture.ts'
import { lines, memoryReader, type Tree } from '#shared/review/memory.ts'
import { prepareReview } from '#shared/review/prepare.ts'
import type { Review, ReviewFileContents, ReviewNode } from '#shared/review/types.ts'
import { validateReview } from '#shared/review/validate.ts'
import type { Vicinity } from '#shared/review/vicinity.ts'
import { assessmentFolder, Assessments, withAttention } from '../src/review/assessment.ts'
import { readEngineFacts } from '../src/review/engine-facts.ts'
import { temporaryDirectory } from './support.ts'

const TARGET = { kind: 'change' as const, slug: 'hobkin', item: '7d02c9' }

// The change: doingAfter says a tool means research. Its unit test was there before; a request test was too.
const base: Tree = { 'src/doing.ts': lines('export function doingAfter(previous: string) {', '  return previous;', '}') }
const head: Tree = { 'src/doing.ts': lines('export function doingAfter(previous: string, event: string) {', "  if (event === 'tool') return 'researching';", '  return previous;', '}') }
const testFile = lines(
  "import { doingAfter } from '../src/doing.ts';",
  "test('says researching', () => {",
  "  expect(doingAfter('idle', 'tool')).toBe('researching');",
  '});',
  "test('keeps idle', () => {",
  "  expect(doingAfter('idle', 'read')).toBe('idle');",
  '});',
)
const around: Tree = { 'test/doing.test.ts': testFile }
/** A test file the change deletes, whose one test reaches doingAfter by no name the host can see. */
const oldTest = lines("test('old way', () => {", "  expect(globalThis.app.run('tool')).toBe('idle');", '});')
const saysResearching: Vicinity = { links: [], tests: [{ changed: { path: 'src/doing.ts', line: 2 }, test: { path: 'test/doing.test.ts', symbol: 'says researching', line: 3, changed: false } }] }

async function prepared(vicinity: Vicinity = saysResearching, removed: Tree = {}) {
  const atHead = { ...head, ...around }
  const capture = await captureChange(memoryReader({ ...base, ...around, ...removed }, atHead), 'base', 'head')
  const review = await prepareReview({
    id: 'change:hobkin:7d02c9',
    change: { project: 'hobkin', item: '7d02c9', title: 'Say a tool is research', branch: 'hobkin/7d02c9' },
    capture,
    spec: null,
    readHead: async (path) => (typeof atHead[path] === 'string' ? (atHead[path] as string) : null),
    vicinity,
  })
  const before: Tree = { ...base, ...around, ...removed }
  const files: ReviewFileContents[] = review.files.map((file) => ({ fileId: file.id, path: file.path, base: (before[file.path] as string | undefined) ?? null, head: (atHead[file.path] as string | undefined) ?? null, binary: false }))
  return { review, files }
}

/** What the change review left in the home for the review's commit: one unit over doingAfter, and `graph`. */
function reviewed(t: TestContext, review: Review, graph: object, repo: string | null = null, narrative?: { why: string; what: string; reasons: string[]; experiment?: unknown }): Assessments {
  const root = temporaryDirectory(t)
  const folder = assessmentFolder(root, TARGET, review.change.head)
  mkdirSync(folder, { recursive: true })
  const write = (name: string, value: unknown) => writeFileSync(join(folder, name), typeof value === 'string' ? value : JSON.stringify(value))
  const facts = { effect: { value: 'behaviour', evidence: '' }, proof: { value: 'lifecycle', evidence: '' }, exposure: { value: 'everyone', evidence: '' }, undo: { value: 'rollback', evidence: '' } }
  write('summary.json', {
    level: 'mid',
    critical: false,
    needsYou: 0,
    worthALook: 1,
    safe: 0,
    storyBy: narrative ? 'model' : 'host',
    ...(narrative ? { why: narrative.why, deploy: 'risky' } : {}),
    at: '2026-11-23T10:00:00.000Z',
    range: { base: review.change.base, head: review.change.head },
  })
  write('units.json', {
    schema: 'review-units/1',
    map: 'node-level',
    attention: { units: 1, reading_minutes: 1 },
    units: [{ id: 'u1', title: 'A tool is research', level: 'mid', critical: false, nodes: ['n1'], grouping: 'single', story_order: 1, where: '', what: '', code: [], facts, why_level: narrative?.reasons ?? [], would_change: [], watch: 'not assessed', questions: [], reading_minutes: 1 }],
  })
  if (narrative) write('story-words.json', { experiment: narrative.experiment, units: { u1: { what: narrative.what } } })
  write('story.md', '# Say a tool is research\n' + (narrative ? `**Risky to deploy.** ${narrative.why}\n` : ''))
  write('graph.json', graph)
  return new Assessments({ root, run: async () => Promise.reject(new Error('not run here')), repoOf: () => repo })
}

/** The project's repository, with `files` committed: the review's head is that commit. */
function committed(t: TestContext, files: Record<string, string>): { repo: string; sha: string } {
  const repo = temporaryDirectory(t)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=main')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'head')
  return { repo, sha: git('rev-parse', 'HEAD') }
}

/** A request test the review does not hold: the change review found it through the way in, by its file alone. */
const flowTest = lines("import { doingAfter } from '../../src/doing.ts';", "test('a turn says what it does', () => {", "  expect(doingAfter('idle', 'tool')).toBe('researching');", '});', '')

const doingAfterNode = { id: 'n1', kind: 'function', symbol: 'doingAfter', path: 'src/doing.ts', lines: [1, 4], change: 'modified', level: { current: 'mid' }, critical: false, findings: [], questions: [], sensitive: [] }
const titled = (nodes: readonly ReviewNode[], title: string) => nodes.find((node) => node.title === title)!

test('a suggested experiment travels with the exact comparison only, without changing test evidence', async (t) => {
  const { review, files } = await prepared()
  const experiment = { question: 'What appears in the activity label?', why: 'Tool events now have their own label.',
    choices: [{ input: 'Tool', before: 'Idle', after: 'Researching' }, { input: 'Read', before: 'Idle', after: 'Idle' }],
    base: { path: 'src/doing.ts', line: 1 }, head: { path: 'src/doing.ts', line: 2 } }
  const narrative = { why: 'Check the labels.', what: 'Mark tools as research.', reasons: [], experiment }
  const graph = { head: review.change.head, base: review.change.base, nodes: [doingAfterNode] }
  const present = (g: object, words = narrative) => reviewed(t, review, g, null, words).present(TARGET, review, files)
  const paired = present(graph)
  assert.ok(paired)
  assert.equal(paired.prediction?.kind, 'prediction')
  assert.deepEqual(paired.prediction?.choices, experiment.choices)
  assert.equal(present({ ...graph, base: 'old' })?.prediction, undefined)
  assert.equal(present({ ...graph, head: 'old' })?.prediction, undefined)
  const broken = present(graph, { ...narrative, experiment: { ...experiment, choices: [] } })
  assert.ok(broken)
  assert.equal(broken.prediction, undefined)
  assert.deepEqual(paired.nodes, broken.nodes)
  assert.deepEqual(paired.story, broken.story)
})

test('only model evidence recorded for the presented commit reaches the window', async (t) => {
  const { review, files } = await prepared()
  const models = [{ spec: 'Spec.tla', run: 'checked', result: 'holds', states: 5, unfired: [] }]
  for (const head of [review.change.head, 'older']) {
    const seat = reviewed(t, review, { head, nodes: [], model_checks: models })
    assert.deepEqual(seat.present(TARGET, review, files)?.models, head === 'older' ? undefined : models)
  }
})

test("an unchanged test that covered the code before takes its status from the engine's case result", async (t) => {
  const { review, files } = await prepared()
  const tests = [{
    path: 'test/doing.test.ts',
    symbol: 'says researching',
    line: 2,
    relation: 'before',
    found: 'scan',
    lifecycle: false,
    at_head: 'passed',
  }]
  const assessments = reviewed(t, review, {
    nodes: [{ ...doingAfterNode, tests }],
    runs: [{ kind: 'baseline', tests: ['test/doing.test.ts'], failed: [], exit_code: 0, outcome: 'passed' }],
  })

  const shown = assessments.present(TARGET, review, files)!

  const before = titled(shown.nodes, 'says researching')
  assert.deepEqual([before.change, before.status], ['unchanged', 'passed'])
})

test('a review prepared before zones, covers and ways in, with an older graph.json, reads as it did', async (t) => {
  const { review: now, files } = await prepared({ links: [] })
  const older: Review = {
    ...now,
    nodes: now.nodes.map(({ zone: _zone, covers: _covers, lifecycle: _lifecycle, ...node }) => node),
  }
  delete older.zones
  const assessments = reviewed(t, older, { nodes: [doingAfterNode] })

  const shown = assessments.present(TARGET, older, files)!

  assert.equal(shown.zones, undefined)
  for (const node of shown.nodes) assert.deepEqual([node.zone, node.covers, node.lifecycle], [undefined, undefined, undefined], node.id)
})

test('an unchanged test only the change review found joins the review when its file is there to show, wired to the code it covered', async (t) => {
  const { review, files } = await prepared()
  const tests = [
    { path: 'test/doing.test.ts', symbol: 'keeps idle', line: 6, relation: 'before', found: 'scan', lifecycle: false, at_head: 'passed' },
    // Its file is not one the review holds, so the window could not show it.
    { path: 'test/elsewhere.test.ts', symbol: 'goes elsewhere', line: 3, relation: 'before', found: 'scan', lifecycle: false, at_head: 'passed' },
  ]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] })

  const shown = assessments.present(TARGET, review, files)!

  const doingAfter = titled(shown.nodes, 'doingAfter')
  const keepsIdle = titled(shown.nodes, 'keeps idle')
  assert.deepEqual([keepsIdle.change, keepsIdle.status, keepsIdle.covers, keepsIdle.anchors.map(({ startLine, endLine }) => [startLine, endLine])], ['unchanged', 'passed', [doingAfter.id], [[5, 7]]])
  assert.ok(shown.zones?.some((zone) => zone.id === keepsIdle.zone))
  assert.equal(titled(shown.nodes, 'goes elsewhere'), undefined)
  assert.deepEqual(validateReview(shown), [])
})

test("a test the host shows takes the change review's result at the change's commit when no run told it", async (t) => {
  const { review, files } = await prepared()
  const tests = [{ path: 'test/doing.test.ts', symbol: 'says researching', line: 3, relation: 'before', found: 'scan', lifecycle: false, at_head: 'failed' }]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] })

  const shown = assessments.present(TARGET, review, files)!

  assert.equal(titled(shown.nodes, 'says researching').status, 'failed')
})

test('runner errors are not assertion failures, even when the engine marked the named case or whole file failed', async (t) => {
  const { review, files } = await prepared()
  const path = 'test/doing.test.ts'
  const tests = [
    { path, relation: 'before', found: 'scan', at_head: 'failed' },
    { path, relation: 'before', symbol: 'says researching', line: 2, found: 'scan', at_head: 'failed' },
    { path, relation: 'before', symbol: 'keeps idle', line: 5, found: 'scan', at_head: 'passed' },
  ]
  const baseline = { kind: 'baseline', outcome: 'failed', tests: [path], failed: [path], exit_code: 1 }
  const runs = [
    { ...baseline, tests: [path, 'test/other.test.ts'], output_tail: '3 tests, 1 assertion, 0 failures, 2 errors, 0 skips' },
    { ...baseline, output_tail: 'private details\n\u001b[31m2 tests, 1 assertion, 0 failures, 1 error, 0 skips\u001b[0m', cases: [
      { path, name: 'says researching', status: 'failed' }, { path, name: 'keeps idle', status: 'passed' },
    ] },
  ]
  const assessment = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests, runs }], runs })
  const shown = assessment.present(TARGET, review, files)!
  assert.equal(shown.runnerErrors, 1, 'count the isolated run once, not the batch or duplicate records on nodes')
  for (const title of ['says researching', 'doing.test.ts']) {
    const node = titled(shown.nodes, title)
    assert.equal(node.status, 'not-run')
    assert.equal(node.runnerError, true)
    assert.match(node.summary, /suite.*1 error.*0 failures/i)
    assert.doesNotMatch(node.summary, /private details|it fails|runner|inconclusive/i)
  }
  assert.equal(titled(shown.nodes, 'keeps idle').status, 'passed')
  assert.equal(titled(shown.nodes, 'keeps idle').runnerError, undefined)
  assert.deepEqual(validateReview(shown), [])
})

test('an isolated suite error exposes only observed Rails responses and Sprockets frames, never raw output', async (t) => {
  const { review, files } = await prepared()
  const { base, head } = review.change
  const path = 'test/doing.test.ts'
  const tests = [{ path, relation: 'before', found: 'scan', at_head: 'failed' }]
  const totals = '17 tests, 7 assertions, 0 failures, 16 errors, 0 skips'
  const frames = "    /private/path/sprockets/base.rb:81:in 'Sprockets::Base#find_asset'\n    /private/path/sprockets/manifest.rb:125:in 'block in Sprockets::Manifest#find'"
  const run = (tail: string) => ({ kind: 'baseline', outcome: 'failed', tests: [path], failed: [path], output_tail: `${tail}\n${totals}` })
  const show = (...runs: object[]) => reviewed(t, review, { base, head, nodes: [{ ...doingAfterNode, tests }], runs }).present(TARGET, review, files)!
  const suite = { tests: 17, errors: 16 }
  const stack = show(run(frames))
  for (const name of ['says researching', 'doing.test.ts']) {
    const node = titled(stack.nodes, name)
    assert.equal(node.runnerError, true)
    assert.deepEqual(node.testError, { suite, assetLookup: true })
    assert.match(node.summary, /17 tests.*16 errors.*0 failures.*Sprockets.*asset/i)
    assert.equal(node.attention?.tier, 'safe', 'unchanged tests do not gain attention')
    const changed = withAttention({ ...stack, nodes: [{ ...node, change: 'modified' }] }, { nodes: [] }, new Map()).nodes[0]!
    assert.equal(changed.attention?.tier, 'needs-you')
    assert.match(changed.attention!.reasons.join(' '), /suite.*errors/i)
    assert.doesNotMatch(changed.attention!.reasons.join(' '), /did not run/i)
    assert.doesNotMatch(node.summary, /HTTP|500|build|missing|runner|inconclusive/i)
  }
  const both = show(run(`\u001b[31mCompleted 503 Service Unavailable in 32ms\u001b[0m\n${frames}`))
  assert.deepEqual(titled(both.nodes, 'doing.test.ts').testError, { suite, assetLookup: true, httpStatus: 503 })
  assert.match(titled(both.nodes, 'doing.test.ts').summary, /HTTP 503/)
  assert.doesNotMatch(JSON.stringify(both), /private\/path|Service Unavailable|output_tail/)
  const status = run('Completed 500 Internal Server Error in 5ms')
  assert.deepEqual(titled(show(status).nodes, 'doing.test.ts').testError, { suite, httpStatus: 500 })
  const unscoped = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }], runs: [status] }).present(TARGET, review, files)!
  assert.equal(titled(unscoped.nodes, 'doing.test.ts').testError, undefined)
  const conflicting = { ...status, output_tail: status.output_tail.replace('16 errors', '15 errors') }
  assert.equal(titled(show(status, conflicting).nodes, 'doing.test.ts').testError?.suite, undefined)
  for (const runs of [
    [run('HTTP 500\nExpected: Completed 500\nSprockets::Base#find_asset\nCompleted 400 Bad Request in 5ms')],
    [run('Completed 500 Internal Server Error in 2ms\nCompleted 502 Bad Gateway in 5ms')],
    [status, run('Completed 502 Bad Gateway in 5ms')],
  ]) assert.deepEqual(titled(show(...runs).nodes, 'doing.test.ts').testError, { suite })
  for (const runs of [
    [{ ...status, kind: 'probe' }], [{ ...status, node: 'n1' }], [{ ...status, outcome: 'setup-failed' }],
    [{ ...status, tests: [path, 'other.rb'] }], [{ ...status, failed: ['other.rb'] }], [{ ...status, not_run: 'stopped' }],
    [{ ...status, cases: [{ path: 'other.rb', name: 'another', status: 'failed' }] }],
    [status, { ...status, output_tail: status.output_tail.replace('0 failures', '1 failure') }],
    [{ ...status, output_tail: status.output_tail.replace('0 failures', '1 failure') }],
  ]) assert.equal(titled(show(...runs).nodes, 'doing.test.ts').testError, undefined)
})

test('saved failure prose does not overrule exact error-only receipts in the walkthrough, code panel or attention reasons', async (t) => {
  const { review, files } = await prepared()
  const { base, head } = review.change
  const path = 'test/doing.test.ts'
  const error = { kind: 'baseline', outcome: 'failed', tests: [path], failed: [path], exit_code: 1, output_tail: '2 runs, 1 assertion, 0 failures, 1 error, 0 skips' }
  const failure = { ...error, output_tail: '2 runs, 1 assertion, 1 failure, 0 errors, 0 skips' }
  const reason = `${path} fails here with the change in place.`
  const unchanged = 'The test fails when the change is put back.'
  const what = 'A tool changes the label. The request still fails at head.'
  const why = 'Baseline: the runner reported test failures.'
  const node = { ...doingAfterNode, findings: [{ rule: 'failing-test', text: reason, by: 'proof' }] }
  const project = (runs: object[], at = head) => reviewed(t, review, { base, head: at, nodes: [node], runs }, null, { why, what, reasons: [reason, unchanged] })
  const a = project([error, { ...failure, kind: 'revert', node: 'n1' }])
  const assessment = a.read(TARGET, head, base)!
  const shown = a.present(TARGET, review, files)!
  assert.match(assessment.summary.why!, /suite.*errors/i)
  assert.doesNotMatch(assessment.summary.why!, /runner|inconclusive/i)
  assert.equal(a.status(TARGET, head, base).summary?.why, assessment.summary.why)
  assert.equal(assessment.summary.deploy, 'risky')
  const unit = assessment.units!.units[0]!
  assert.ok(unit.why_level.includes(unchanged))
  assert.ok(!unit.why_level.includes(reason))
  assert.match(unit.what, /^A tool changes the label\..*errors/i)
  assert.doesNotMatch(JSON.stringify(unit), /runner|inconclusive/i)
  assert.equal(shown.story.find(s => s.unit === 'u1')!.text, unit.what)
  const code = titled(shown.nodes, 'doingAfter')
  assert.equal(code.summary, unit.what)
  assert.doesNotMatch(code.attention!.reasons.join(' '), /fails with this change/)
  assert.equal(a.notRatedOf(TARGET, head, base)?.why, assessment.summary.why)
  assert.equal(project([error], 'different').read(TARGET, head, base), null, 'a graph for another head is rejected outright')
  for (const other of [project([error, failure]), project([{ ...error, output_tail: 'no totals' }])]) {
    const saved = other.read(TARGET, head, base)!
    assert.equal(saved.summary.why, why)
    assert.equal(saved.units!.units[0]!.what, what)
    assert.ok(saved.nodes[0]!.findings?.some(f => f.rule === 'failing-test'))
  }
})

test('an isolated setup error keeps the paths that could not start separate from green suites and mutation probes', async (t) => {
  const { review, files } = await prepared()
  const problem = { kind: 'baseline', outcome: 'setup-failed', tests: ['test/doing.test.ts'], not_run: 'private setup details' }
  const rows = [problem, { ...problem, node: 'n1', tests: ['other.ts'] }, { ...problem, kind: 'revert', tests: ['else.ts'] }]
  const a = reviewed(t, review, { nodes: [{ ...doingAfterNode, runs: rows }], runs: rows })
  assert.deepEqual(a.present(TARGET, review, files)!.setupFailed, problem.tests)
})

test('a sibling failure never turns a retry error into a failed criterion', async (t) => {
  const { review, files } = await prepared()
  const path = 'test/doing.test.ts'
  const name = 'says researching'
  const named = titled(review.nodes, name)
  const criterion: ReviewNode = { ...named, id: 'A1', kind: 'criterion', title: 'A1', status: 'proven', warning: "The named test failed, contradicting this criterion's proof: old result." }
  const graph: Review = {
    ...review, nodes: [...review.nodes, criterion],
    edges: [...review.edges, { id: 'proved', kind: 'proves', from: 'A1', to: named.id, certainty: 'host' }],
  }
  const tests = [name, 'keeps idle'].map((symbol, i) => ({ path, symbol, line: i ? 5 : 2, relation: 'before', found: 'scan', at_head: 'failed' }))
  const run = { kind: 'baseline', outcome: 'failed', tests: [path], failed: [path], exit_code: 1 }
  const failure = { ...run, cases: [{ path, name, status: 'skipped' }, { path, name: 'keeps idle', status: 'failed' }] }
  const errors = { ...run, cases: [{ path, name, status: 'failed' }, { path, name: 'keeps idle', status: 'passed' }], output_tail: '2 runs, 1 assertion, 0 failures, 1 error, 0 skips' }
  const places = tests.map(({ symbol, line }, i) => ({ id: 't' + i, kind: 'test', path, symbol, lines: [line, line + 2], change: 'modified' }))
  for (const runs of [[failure, errors], [errors, failure]]) {
    const a = reviewed(t, graph, { nodes: [{ ...doingAfterNode, tests }, ...places], runs })
    const shown = a.present(TARGET, graph, files)!
    assert.equal(titled(shown.nodes, name).status, 'not-run')
    assert.equal(titled(shown.nodes, name).runnerError, true)
    assert.equal(titled(shown.nodes, 'keeps idle').status, 'failed')
    assert.equal(titled(shown.nodes, 'A1').status, 'unproven')
    assert.doesNotMatch(titled(shown.nodes, 'A1').warning ?? '', /named test failed/)
  }
})

test('a mixed failure survives an error-only retry; an ambiguous isolated error total is omitted', async (t) => {
  const { review, files } = await prepared()
  const path = 'test/doing.test.ts'
  const test = { path, relation: 'before', symbol: 'says researching', line: 2, found: 'scan', at_head: 'failed' }
  const baseline = { kind: 'baseline', outcome: 'failed', tests: [path], failed: [path], exit_code: 1 }
  const runs = [
    { ...baseline, cases: [{ path, name: test.symbol, status: 'failed' }], output_tail: '2 runs, 1 assertion, 1 failure, 1 error, 0 skips' },
    { ...baseline, output_tail: '2 runs, 1 assertion, 0 failures, 1 error, 0 skips' },
    { ...baseline, output_tail: '2 runs, 1 assertion, 0 failures, 2 errors, 0 skips' },
  ]
  const shown = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests: [test] }], runs }).present(TARGET, review, files)!
  const node = titled(shown.nodes, 'says researching')
  assert.equal(node.status, 'failed')
  assert.equal(node.runnerError, undefined)
  assert.equal(shown.runnerErrors, undefined)
})

test('a test that did not run here but ran in CI shows how it went there, with its job (spec 087)', async (t) => {
  const { review, files } = await prepared()
  const ci = { outcome: 'passed', job: 'javascript-tests', url: 'https://github.com/o/r/actions/runs/1/job/7' }
  const tests = [{ path: 'test/doing.test.ts', symbol: 'says researching', line: 3, relation: 'before', found: 'scan', lifecycle: false, at_head: 'not-run', ci }]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] })

  const shown = assessments.present(TARGET, review, files)!

  const test = titled(shown.nodes, 'says researching')
  assert.equal(test.status, 'passed')
  assert.deepEqual(test.ranIn, { place: 'ci', job: 'javascript-tests', url: ci.url })
  assert.match(test.summary, /It passed in CI \(javascript-tests\) at the change's commit; hobkin did not run it here\.$/)
  assert.deepEqual(validateReview(shown), [])
})

test('a test the change removed is wired to what it covered, and code it alone covered says so', async (t) => {
  const { review, files } = await prepared({ links: [] }, { 'test/old.test.ts': oldTest })
  const assessments = reviewed(t, review, { nodes: [doingAfterNode], removed_tests: [{ path: 'test/old.test.ts', symbol: "test('old way')", base_line: 1, names: ['doingAfter'] }] })

  const shown = assessments.present(TARGET, review, files)!

  const doingAfter = titled(shown.nodes, 'doingAfter')
  const oldWay = titled(shown.nodes, 'old way')
  assert.deepEqual([oldWay.change, oldWay.covers], ['deleted', [doingAfter.id]])
  assert.ok(doingAfter.attention?.reasons.includes('The change removed the only test that covered it.'))
})

test("the change review's way in stands where the host found none, its words whole and its steps where the host shows them", async (t) => {
  const { review, files } = await prepared({ links: [] })
  const origin = (label: string) => ({ kind: 'route', label, exact: true, by: 'scan', chain: [{ symbol: 'DoingController#show', path: 'src/controller.ts', line: 1 }], hops: 2 })
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, runs_from: { found: 'origins', origins: [origin('GET /doing'), origin('POST /doing')] } }] })

  const shown = assessments.present(TARGET, review, files)!

  assert.deepEqual(titled(shown.nodes, 'doingAfter').lifecycle, {
    role: 'changed',
    hops: 2,
    path: 'GET /doing → DoingController#show → doingAfter',
    origin: { kind: 'route', label: 'GET /doing', exact: true, chain: [], more: 1 },
  })
})

test('a zone the Reviewer named is shown by its name', async (t) => {
  const { review, files } = await prepared()
  const zone = titled(review.nodes, 'doingAfter').zone!
  const assessments = reviewed(t, review, { nodes: [doingAfterNode], zones: [{ id: zone, layer: 'root', subject: 'doing', label: 'Top level · doing', told: 'What hobkin is doing' }] })

  const shown = assessments.present(TARGET, review, files)!

  assert.equal(shown.zones?.find((entry) => entry.id === zone)?.label, 'What hobkin is doing')
})

test('named unchanged test results do not collapse onto an earlier aggregate file node', async (t) => {
  const { review: preparedReview, files } = await prepared({ links: [] })
  const { repo, sha } = committed(t, { 'test/doing.test.ts': testFile })
  const review = { ...preparedReview, change: { ...preparedReview.change, head: sha } }
  const tests = [
    { path: 'test/doing.test.ts', relation: 'before', found: 'scan', lifecycle: false, at_head: 'passed' },
    { path: 'test/doing.test.ts', symbol: 'says researching', line: 2, relation: 'before', found: 'scan', lifecycle: false, at_head: 'failed' },
    { path: 'test/doing.test.ts', symbol: 'keeps idle', line: 5, relation: 'before', found: 'scan', lifecycle: false, at_head: 'passed' },
  ]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] }, repo)

  const shown = assessments.present(TARGET, review, files)!

  const aggregate = titled(shown.nodes, 'doing.test.ts')
  const researching = titled(shown.nodes, 'says researching')
  const idle = titled(shown.nodes, 'keeps idle')
  assert.deepEqual([aggregate.status, researching.status, idle.status], ['passed', 'failed', 'passed'])
  assert.equal(shown.nodes.filter((node) => node.kind === 'test' && node.subtitle === 'test/doing.test.ts').length, 3)
  assert.deepEqual(validateReview(shown), [])
})

test('a test the change review found through the way in, with no name, joins as its whole file, read at the change\'s commit', async (t) => {
  const { repo, sha } = committed(t, { 'test/e2e/flow.test.ts': flowTest })
  const { review: prepared_, files } = await prepared({ links: [] })
  const review = { ...prepared_, change: { ...prepared_.change, head: sha } }
  const tests = [{ path: 'test/e2e/flow.test.ts', relation: 'before', found: 'entry', lifecycle: true, at_head: 'not-run' }]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] }, repo)

  const shown = assessments.present(TARGET, review, files)!

  const doingAfter = titled(shown.nodes, 'doingAfter')
  const flow = titled(shown.nodes, 'flow.test.ts')
  assert.deepEqual([flow.kind, flow.change, flow.covers, flow.anchors.map(({ fileId, startLine, endLine }) => [fileId, startLine, endLine])], ['test', 'unchanged', [doingAfter.id], [['test/e2e/flow.test.ts', 1, 4]]])
  assert.ok(shown.files.some((file) => file.path === 'test/e2e/flow.test.ts' && file.status === 'unchanged'))
  assert.equal(assessments.shownFile(TARGET, sha, 'test/e2e/flow.test.ts')?.head, flowTest, 'the window can open it')
  assert.deepEqual(validateReview(shown), [])
})

test('a test the change review names in a file the review does not hold joins as that test, read at the change\'s commit', async (t) => {
  const { repo, sha } = committed(t, { 'test/e2e/flow.test.ts': flowTest })
  const { review: prepared_, files } = await prepared({ links: [] })
  const review = { ...prepared_, change: { ...prepared_.change, head: sha } }
  const tests = [{ path: 'test/e2e/flow.test.ts', symbol: 'a turn says what it does', line: 3, relation: 'before', found: 'entry', lifecycle: true, at_head: 'passed' }]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] }, repo)

  const shown = assessments.present(TARGET, review, files)!

  const turn = titled(shown.nodes, 'a turn says what it does')
  assert.deepEqual([turn.change, turn.status, turn.anchors.map(({ startLine, endLine }) => [startLine, endLine])], ['unchanged', 'passed', [[2, 4]]])
})

test("how the change review found each test, and how each did at the change's commit, are read as it wrote them", () => {
  const read = (key: 'found' | 'at_head', values: readonly string[]) =>
    readEngineFacts({ nodes: [{ ...doingAfterNode, tests: values.map((value) => ({ path: 'test/doing.test.ts', relation: 'before', [key]: value })) }] }).parts[0]!.tests.map((test) => test[key])
  // A word the change review does not have is no word at all.
  assert.deepEqual(read('found', ['scan', 'import', 'convention', 'entry', 'diff', 'guessed']), ['scan', 'import', 'convention', 'entry', 'diff', undefined])
  const atHead = ['passed', 'passed-with-skips', 'failed', 'skipped', 'timed-out', 'not-run']
  assert.deepEqual(read('at_head', atHead), atHead)
})

test('a test file the change review matched to the code by its name alone joins only once it ran, and says just that and how it did', async (t) => {
  const { repo, sha } = committed(t, { 'test/doing.test.ts': testFile, 'test/doing.spec.ts': testFile })
  const { review: prepared_, files } = await prepared({ links: [] })
  const review = { ...prepared_, change: { ...prepared_.change, head: sha } }
  const byName = { relation: 'before', found: 'convention', lifecycle: false }
  const tests = [
    { path: 'test/doing.test.ts', ...byName, at_head: 'passed' },
    { path: 'test/doing.test.ts', symbol: 'keeps idle', line: 5, ...byName, at_head: 'not-run' },
    // Not named, not run and shown to do nothing: only its name ties it to doingAfter.
    { path: 'test/doing.spec.ts', ...byName, at_head: 'not-run' },
  ]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] }, repo)

  const shown = assessments.present(TARGET, review, files)!

  const doingAfter = titled(shown.nodes, 'doingAfter')
  const [file, idle] = [titled(shown.nodes, 'doing.test.ts'), titled(shown.nodes, 'keeps idle')]
  assert.deepEqual([file.status, file.covers, idle.status, idle.covers], ['passed', [doingAfter.id], 'not-run', [doingAfter.id]])
  assert.deepEqual([file.summary, idle.summary], [
    "This test file did not change. Its name matches this code's file. It passes at the change's commit.",
    "This test did not change. It is in a test file whose name matches this code's file. It did not run at the change's commit.",
  ])
  assert.equal(titled(shown.nodes, 'doing.spec.ts'), undefined)
  assert.equal(shown.files.some((entry) => entry.path === 'test/doing.spec.ts'), false)
  assert.deepEqual(validateReview(shown), [])
})

test('a test the change removed has no result at the change\'s commit, and says it was removed', async (t) => {
  const withZero = `${testFile}${lines("test('formats zero', () => {", "  expect(doingAfter('', 'read')).toBe('');", '});')}`
  const { review, files } = await prepared(saysResearching, { 'test/doing.test.ts': withZero })
  const assessments = reviewed(t, review, { nodes: [doingAfterNode], runs: [{ kind: 'baseline', tests: ['test/doing.test.ts'], failed: [], exit_code: 0, outcome: 'passed' }] })

  const shown = assessments.present(TARGET, review, files)!

  const zero = titled(shown.nodes, 'formats zero')
  assert.deepEqual([zero.change, zero.status, zero.summary], ['deleted', undefined, 'Removed by this change. It covered doingAfter.'])
  assert.deepEqual(validateReview(shown), [])
})

test('an edited test that lost assertions says how many the change took out of it, and asks for a look', async (t) => {
  const stronger = testFile.replace("  expect(doingAfter('idle', 'tool')).toBe('researching');\n", "  expect(doingAfter('idle', 'tool')).toBe('researching');\n  expect(doingAfter('busy', 'tool')).toBe('researching');\n")
  const { review, files } = await prepared({ links: [] }, { 'test/doing.test.ts': stronger })
  const tests = [{ path: 'test/doing.test.ts', symbol: 'says researching', line: 3, relation: 'edited', found: 'scan', lifecycle: false, at_head: 'passed', shows: 'still-passes', weakened: { assertions_removed: 1, lines: [4] } }]
  const assessments = reviewed(t, review, { nodes: [{ ...doingAfterNode, tests }] })

  const shown = assessments.present(TARGET, review, files)!

  const weakened = titled(shown.nodes, 'says researching')
  assert.equal(weakened.change, 'modified')
  assert.equal(weakened.assertionsRemoved, 1)
  assert.match(weakened.summary, /The change took 1 assertion out of it\.$/)
  assert.deepEqual([weakened.attention?.tier, weakened.attention?.reasons[0]], ['worth-a-look', 'The change took 1 assertion out of it.'])
  assert.deepEqual(validateReview(shown), [])
})
