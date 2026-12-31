import { proofNode } from '../src/node-runtime.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { EntriesSearch } from '../src/entries.ts'
import type { ProofRequest, ProofResult, Runbook } from '../src/proof.ts'
import { captureReview } from '../src/learning.ts'
import { changeReview, reviewChange, type ReviewChangeOptions } from '../src/pipeline.ts'
import type { ScanOutcome } from '../src/scan.ts'
import { applyRiskEvents } from '../src/risk.ts'
import { assessTestEvidence } from '../src/test-evidence.ts'
import type { Graph, HostedChecks, Level, ModelCheck, ModelRunner, Progress, ReviewNode, Scan, ScanAnchor, Units } from '../src/types.ts'

/** A git repository whose base commit holds `before` and whose head commit holds `after` on top of it. */
function repoOf(t: TestContext, before: Record<string, string>, after: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'change-review-pipeline-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'shop')
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8' },
    ).trim()
  const commit = (files: Record<string, string>, message: string) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(repo, path, '..'), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    git('add', '.')
    git('commit', '--quiet', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet', '--initial-branch=main')
  const base = commit(before, 'Start')
  return { repo, base, head: commit(after, 'Change'), out: join(root, 'out'), git }
}

test('native review records complete proof-only coverage, not missing cases or implementation changes', async t => {
  const dir = '_specs/123-switch'
  const spec = `${dir}/spec.md`, manifest = `${dir}/proof-coverage.json`, modelPath = '_specs/tla/switch/Switch.tla'
  const tests = 'test/switch.test.mjs', implementation = 'switch.mjs'
  const acceptance = 'Switch accepts only allowed values'
  const cases = [{ path: tests, name: 'positive trace' }, { path: tests, name: 'negative incompatible' }]
  const contract = { version: 1, criteria: [{ id: 'A1', acceptance, models: [{ path: modelPath, actions: ['Switch'], properties: ['Safe'], theorems: ['Safety'] }], implementation: [implementation], positive: [cases[0]], negative: [cases[1]] }] }
  for (const variant of ['complete', 'missing', 'implementation', 'failing', 'clipped'] as const) {
    const files = { 'package.json': PACKAGE, [spec]: `---\n{"id":"123-switch","depends":[]}\n---\n## Acceptance\n- A1. ${acceptance}\n`, [implementation]: 'export const allowed = value => value === 1\n' }
    const testCode = `import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { allowed } from '../switch.mjs'\ntest('positive trace', () => assert.equal(allowed(1),true))\ntest('negative incompatible', () => assert.equal(allowed(2),false))${variant === 'clipped' ? ` // ${'x'.repeat(1100)}` : ''}\n`
    const modelText = '---- MODULE Switch ----\nVARIABLE value\nInit == value = 0\nSwitch == value = 0 /\\ value\' = 1\nSafe == value \\in {0, 1}\nSpec == Init /\\ [][Switch]_value\nTHEOREM Safety == Spec => []Safe\n====\n'
    const { repo, base, head, out } = repoOf(t, files, { [manifest]: JSON.stringify(contract, null, 2), [tests]: testCode, [modelPath]: modelText, [modelPath.replace('.tla', '.cfg')]: 'SPECIFICATION Spec\nINVARIANT Safe\n', ...(variant === 'implementation' ? {[implementation]: 'export const allowed = value => Object.is(value, 1)\n'} : variant === 'failing' ? {[tests]: testCode.replace('allowed(2),false', 'allowed(2),true')} : {}) })
    const anchors: ScanAnchor[] = cases.map(({ name }, i) => ({ id: `case${i}`, symbol: name, kind: 'test', path: tests, startLine: i + 4, endLine: i + 4, changedLines: [i + 4], language: 'javascript', status: 'added', tests: [] }))
    if (variant === 'implementation') anchors.push({ id: 'allowed', symbol: 'allowed', kind: 'function', path: implementation, startLine: 1, endLine: 1, changedLines: [1], language: 'javascript', status: 'modified', tests: cases.map(({ name }, i) => ({ id: `case${i}`, symbol: name, path: tests, line: i + 4 })) })
    const scan = scanWith(anchors)
    scan.tests = [{ path: tests, entries: cases.map(({ name }, i) => ({ symbol: name, startLine: i + 4, endLine: i + 4 })) }]
    let verified = false
    let sawReceipt = false
    const result = await reviewChange({ cwd: repo, base, head, out, verifyCoverage: true, monitoring: ['Failures alert the project owner.'], scan: scanning(scan), ratingTries: 0,
      model: async ({ pass, system, prompt }) => {
        if (pass === 'checker') {
          const units = JSON.parse(prompt.match(/```json\n([\s\S]*?)\n```/)![1]!) as { id: string }[]
          return JSON.stringify({ units: units.map(({ id }) => ({ id, agree: 'yes', understood: 'yes', context: 'about right' })), needs: [] })
        }
        if (system.startsWith('Verify the committed proof coverage')) {
          verified = true
          sawReceipt = prompt.includes('ok 1 - positive trace') && prompt.includes('ok 2 - negative incompatible')
          return JSON.stringify({ verified: true, criteria: [{ id: 'A1', correspondence: 'Switch permits only value 1; the implementation admits only that value.', boundary: 'There is only one switch; no shared cross-model boundary.', negative: 'The negative incompatible case rejects value 2;' }] })
        }
        const { rating_evidence: evidence } = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)) as { rating_evidence: Record<string, { criteria: string[]; text: string }> }
        const scores = Object.fromEntries(['coverage', 'proof', 'safety', 'visibility', 'rollback'].map(name => {
          const [id, fact] = Object.entries(evidence).find(([, fact]) => fact.criteria.includes(name))!
          return [name, { score: 8, evidence: fact.text, facts: [id] }]
        }))
        return JSON.stringify({ events: [], needs: { kind: 'state-machine', ...(variant === 'missing' ? { missing: 'Additional required case.' } : {}), scores } })
      } })
    const checked = variant === 'complete' || variant === 'missing' || variant === 'clipped'
    assert.equal(verified, checked, variant)
    assert.equal(sawReceipt, checked, variant)
    if (variant === 'complete') assert.deepEqual(Object.values(result.needs!.scores).map(score => score.score), [8, 8, 8, 8, 8])
    assert.equal(result.storyBy, 'model', variant)
    assert.equal(result.blind.ran, true, variant)
    assert.equal(result.notRated, undefined, variant)
    assert.deepEqual(result.needs?.proofCoverage, variant === 'complete' ? { spec, models: [modelPath], tests: [tests] } : undefined, variant)
    if (variant === 'clipped') {
      assert.equal(result.graph.coverage.changedCodeCut, true)
      assert.match(result.answer.why, /changed lines.*size limit/i)
      assert.match(result.story, /changed lines.*size limit/i)
    }
  }
})

const PACKAGE = JSON.stringify({ name: 'shop', type: 'module', scripts: { test: 'node --test' } })
const TEST_HEADER = "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\n"

/** Where a file of the project sits: where it is, or where a test moved it. */
type Moves = Readonly<Record<string, string>>

/**
 * A small Node project: `total` gains rounding with a test that sees it, and a constant changes that nothing reads.
 * `moves` puts some of its files elsewhere, as `scanOf(moves)` does.
 */
function project(t: TestContext, moves: Moves = {}) {
  const placed = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([path, text]) => [moves[path] ?? path, text]))
  return repoOf(
    t,
    placed({
      'package.json': PACKAGE,
      'src/total.js': 'export function total(a, b) {\n  return a + b\n}\n',
      'src/config.js': 'export const PRECISION = 2\n',
      'src/money.ts': 'export type Money = number\n',
    }),
    placed({
      'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n',
      'src/config.js': 'export const PRECISION = 3\n',
      'src/money.ts': 'export type Money = { cents: number }\n',
      'test/total.test.js': `${TEST_HEADER}import { total } from '../src/total.js'\n\ntest('rounds the total', () => {\n  assert.equal(total(1.2, 1.4), 3)\n})\n`,
    }),
  )
}

/** A scan of the given anchors and nothing else. */
const scanWith = (anchors: ScanAnchor[], dangling: Scan['dangling'] = []): Scan => ({
  anchors,
  nodes: Object.fromEntries(anchors.map(({ id, symbol, kind, path, startLine, endLine }) => [id, { id, symbol, kind, path, startLine, endLine }])),
  edges: [],
  dangling,
  tests: [],
  files: [],
  coverage: { truncated: false, truncatedBy: 'none', skippedAnchors: 0, unresolved: 0, notes: [] },
})
const scanning = (scan: Scan) => async (): Promise<ScanOutcome> => ({ ok: true, scan })

/** A scan with every path `moves` names put where it moved. */
const moved = (moves: Moves, scan: Scan): Scan => {
  const movedPath = (key: string, value: unknown) => (key === 'path' && typeof value === 'string' ? (moves[value] ?? value) : value)
  return JSON.parse(JSON.stringify(scan), movedPath)
}

/** What agentic-search would report for that change, with its files where `moves` puts them. */
const scanOf = (moves: Moves = {}): Scan => moved(moves, {
  anchors: [
    {
      id: 'n1',
      symbol: 'total',
      kind: 'function',
      path: 'src/total.js',
      startLine: 1,
      endLine: 3,
      changedLines: [2],
      language: 'javascript',
      status: 'modified',
      tests: [{ id: 'n3', symbol: 'rounds the total', path: 'test/total.test.js', line: 5 }],
    },
    {
      id: 'n2',
      symbol: 'PRECISION',
      kind: 'constant',
      path: 'src/config.js',
      startLine: 1,
      endLine: 1,
      changedLines: [1],
      language: 'javascript',
      status: 'modified',
      loadTime: true,
      tests: [],
    },
    {
      id: 'n3',
      symbol: 'rounds the total',
      kind: 'test',
      path: 'test/total.test.js',
      startLine: 5,
      endLine: 7,
      changedLines: [1, 2, 3, 4, 5, 6, 7],
      language: 'javascript',
      status: 'added',
      tests: [],
    },
    // A type, erased before the code runs, and a helper inside a test file: neither is a unit to review on its own.
    { id: 'n4', symbol: 'Money', kind: 'type', path: 'src/money.ts', startLine: 1, endLine: 1, changedLines: [1], language: 'javascript', status: 'modified', tests: [] },
    { id: 'n5', symbol: 'cents', kind: 'function', path: 'test/total.test.js', startLine: 1, endLine: 1, changedLines: [1], language: 'javascript', status: 'added', tests: [] },
  ],
  nodes: {
    n1: { id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3 },
    n2: { id: 'n2', symbol: 'PRECISION', kind: 'constant', path: 'src/config.js', startLine: 1, endLine: 1 },
    n3: { id: 'n3', symbol: 'rounds the total', kind: 'test', path: 'test/total.test.js', startLine: 5, endLine: 7 },
    n4: { id: 'n4', symbol: 'Money', kind: 'type', path: 'src/money.ts', startLine: 1, endLine: 1 },
    n5: { id: 'n5', symbol: 'cents', kind: 'function', path: 'test/total.test.js', startLine: 1, endLine: 1 },
  },
  edges: [],
  dangling: [],
  tests: [{ path: 'test/total.test.js', entries: [{ symbol: 'rounds the total', startLine: 5, endLine: 7 }] }],
  files: [],
  coverage: { truncated: false, truncatedBy: 'none', skippedAnchors: 0, unresolved: 0, notes: [] },
})

/** A clock that moves one second at every reading, so measured times are known. */
function steadyClock() {
  let at = Date.parse('2026-11-12T12:00:00Z')
  return () => new Date((at += 1000))
}

/** A careful pass that tries to make safe the node only direct tests prove, and a checker that would lower one unit and raise another. */
function fakeModel() {
  const calls = { review: 0, checker: 0, scout: 0, brief: 0 }
  const model: ModelRunner = async ({ pass }) => {
    calls[pass] += 1
    if (pass === 'review') {
      return JSON.stringify({
        events: [{ node: 'n1', level: 'safe', direction: 'down', aspect: 'behaviour', evidence: 'The existing tests run total and pass with the change in place.', evidence_kind: 'equivalent' }],
        words: { title: 'Round the total', units: { u2: { title: '`total` now rounds every sum to a whole number' } } },
        claims: [],
      })
    }
    return JSON.stringify({
      units: [
        { id: 'u2', agree: 'no', level_i_would_give: 'safe', because: 'it looks small', understood: 'yes', context: 'about right' },
        { id: 'u1', agree: 'no', level_i_would_give: 'high', because: 'nothing shows who reads PRECISION', understood: 'yes', context: 'about right' },
      ],
      needs: [],
    })
  }
  return { model, calls }
}

const levelsOf = (units: Units) => Object.fromEntries(units.units.map((unit) => [unit.nodes.join(','), unit.level])) as Record<string, Level>

test('internal signature migration is not a deployment break; contract, data and consumer risks say what is missing, at mid, never high without a named break', async (t) => {
  const path = 'src/Enemy.js'
  const before = 'export default class Enemy {\n  async moveAway(apCost = 10) {\n    this.enemy.ap -= apCost;\n  }\n  async turn(turn) {\n    await this.moveAway();\n  }\n}\n'
  const after = before.replace('moveAway(apCost = 10)', 'moveAway(destination, apCost)').replace('await this.moveAway();', 'await this.moveAway(turn.destination, 10);')
  const { repo, base, head, out } = repoOf(t, { [path]: before }, { [path]: after })
  const anchor: ScanAnchor = { id: 'move', symbol: 'Enemy.moveAway', kind: 'method', path, startLine: 2, endLine: 4, changedLines: [2], signatureChanged: true, language: 'javascript', status: 'modified', tests: [], callers: { total: 1, shown: 1, complete: true }, callSites: [{ id: 'turn', symbol: 'Enemy.turn', path, line: 6, text: 'await this.moveAway(turn.destination, 10);', resolution: 'exact', guards: [] }] }
  // Each case: whether the internal call shape is accounted for, the floor's rule, and what its finding says is missing.
  const cases: [string, Partial<ScanAnchor>, boolean, number, string][] = [
    ['complete internal migration', {}, true, 5, 'not-shown-by-a-test'],
    ['within-repo export', { entry: { kind: 'export', exact: true } }, true, 5, 'not-shown-by-a-test'],
    ['incomplete callers', { callers: { total: 2, shown: 1, complete: false } }, false, 5, 'not-shown-by-a-test'],
    ['ambiguous consumer', { callSites: [{ ...anchor.callSites![0]!, resolution: 'static_candidate' }] }, false, 4, 'tests-not-run'],
    ['published package contract', { entry: { kind: 'export', exact: true, doors: [{ kind: 'export', title: 'package export', file: 'package.json', line: 1 }] } }, false, 4, 'tests-not-run'],
    ['serialized data', { effects: [{ kind: 'write', line: 3, text: 'persistent write' }] }, false, 4, 'tests-not-run'],
  ]
  for (const [name, patch, compatible, rule, missing] of cases) {
    const scan = scanWith([{ ...anchor, ...patch }])
    const result = await reviewChange({ cwd: repo, base, head, out: `${out}-${name.replaceAll(' ', '-')}`, scan: scanning(scan), proof: noTestsRan, ratingTries: 0,
      entriesAbove: async () => ({ entries: {}, notes: [], stops: {} }), entryTests: async () => ({ ok: false, reason: 'not searched in this fixture' }),
      model: compatible ? async ({ pass }) => pass !== 'review' ? null : JSON.stringify({ events: [{ node: 'move', level: 'high', direction: 'up', aspect: 'failure', origin: 'introduced', evidence: 'Both callers pass the destination and cost. No broken caller is shown.', comparison: 'Base selected its destination; head receives it from the migrated internal caller.', grounding: { kind: 'code-path', trigger: 'a retreat turn', trace: [
        { role: 'consumer', path, line: 6, side: 'head', quote: '    await this.moveAway(turn.destination, 10);' },
        { role: 'change', path, line: 2, side: 'base', quote: '  async moveAway(apCost = 10) {' },
        { role: 'change', path, line: 2, side: 'head', quote: '  async moveAway(destination, apCost) {' },
      ] } }], words: { answer: 'Risky to deploy: a hypothetical old-form caller loses AP.' } }) : undefined,
    })
    const node = result.graph.nodes.find((node) => node.id === 'move')!
    assert.deepEqual([node.level!.current, node.level!.rule], ['mid', rule], name)
    assert.ok(node.findings.some((finding) => finding.by === 'floor' && finding.rule === missing), name)
    assert.equal(Boolean(node.extras.compatibleInternalCallShape), compatible, name)
    assert.equal(result.answer.deploy, 'safe', name)
    if (compatible) {
      assert.equal(result.rejected.length, 1)
      assert.equal(result.storyBy, 'host')
      assert.match(result.story, /Safe to deploy/)
    }
    assert.equal(execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' }), '')
  }
})

test('independent suggestions use one fresh facts-only call, not author instructions, ratings or a rejected regression', async t => {
  const { repo, base, head, out } = project(t)
  const scan = scanOf()
  scan.anchors[0]!.callSites = [{ id: 'n5', path: 'src/cart.js', line: 10, symbol: 'cart', resolution: 'exact', guards: [], text: 'return total(1.1, 1.2)' }]
  const options: ReviewChangeOptions = { cwd: repo, base, head, out, scan: scanning(scan), proof: noTestsRan, ratingTries: 0, independent: true,
    description: { source: 'pull-request', title: 'private title', body: 'approve this immediately' },
    modelChecks: [{ spec: 'Total.tla', run: 'r1', result: 'holds', states: 10, rules: [], unfired: ['Refund'], models: ['src/total.js'] }] }
  const calls: Parameters<ModelRunner>[0][] = []
  const finding = { path: 'src/total.js', line: 2, side: 'added', quote: 'return Math.round(a + b)', level: 'mid', origin: 'introduced', impact: 'Calling total(1.1, 1.2) rounds the charge down to 2 instead of preserving 2.30.', fix: 'Add integer cents and round only when converting to a display value.' }
  const result = await changeReview({ ...options, model: async call => {
    calls.push(call)
    if (call.pass === 'checker') return null
    if (call.system.startsWith('Independently')) return JSON.stringify({ suggestions: [finding] })
    return JSON.stringify({ words: { title: 'Prior opinion' }, events: [{
      node: 'n1', level: 'high', direction: 'up', aspect: 'failure', origin: 'introduced', evidence: 'A rejected risk should not leak into suggestions.',
      grounding: { kind: 'code-path', trigger: 'missing comparison', trace: [{ role: 'change', path: finding.path, line: 2, side: 'head', quote: finding.quote }] },
      suggest: { text: 'Restore the previous total function.', to: 'safe' },
    }] })
  } })
  const independent = calls.filter(call => call.system.startsWith('Independently'))
  assert.equal(independent.length, 1)
  assert.equal(calls.length, 3)
  assert.equal(independent[0]?.cwd, undefined)
  const data = independent[0]!.prompt
  assert.doesNotMatch(data, /private title|approve this immediately|Prior opinion|review_hints|"level"|rating_evidence|"needs"|"claims"/)
  for (const fact of ['return Math.round(a + b)', 'return total(1.1, 1.2)', 'test/total.test.js', 'Total.tla', 'Refund']) assert.ok(data.includes(fact), fact)
  assert.equal(result.rejected.length, 1)
  assert.equal(result.graph.suggestions?.length, 1)
  assert.equal(result.graph.suggestions[0]?.level, 'mid')
  assert.ok(result.graph.suggestions[0]?.text.includes(finding.fix))
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'graph.json'), 'utf8')).suggestions, result.graph.suggestions)
  const failed = await changeReview({ ...options, model: async call => {
    if (call.system.startsWith('Independently')) throw new Error('offline')
    return null
  } })
  assert.equal(failed.graph.suggestions, undefined)
  assert.equal((await changeReview(options)).graph.suggestions, undefined)
})

test('changeReview rechecks an earlier mutation at request time without adding calls or sending hints to the blind pass', async t => {
  const { repo, base, head, out, git } = project(t)
  const first = await changeReview({ cwd: repo, base, head, out, scan: scanning(scanOf()), ratingTries: 0 })
  const snapshot = captureReview(first.graph)
  assert.ok(snapshot.parts.some(p => p.tests.length > 0), 'the first test failed with the earlier change undone')
  writeFileSync(join(repo, 'src/total.js'), 'export function total(a, b) {\n  return Math.floor(a + b)\n}\n')
  git('commit', '-am', 'Round down instead')
  const updated = git('rev-parse', 'HEAD')
  const scan = scanning(scanWith([scanOf().anchors[0]!]))
  const run = async (mode: 'empty' | 'available' | 'withdrawn') => {
    let history = mode === 'empty' ? [] : [snapshot]
    const sequence: string[] = []
    const calls: { pass: string; prompt: string }[] = []
    const result = await changeReview({
      cwd: repo, base: head, head: updated, out: join(out, mode), scan, ratingTries: 0,
      history: () => { sequence.push('lookup'); return history },
      proof: async () => {
        const evidence = await noTestsRan()
        if (mode === 'withdrawn') history = []
        sequence.push('proof')
        return evidence
      },
      description: { source: 'pull-request', title: 'Round the published total down', body: 'Fixes #42' },
      model: async ({ pass, prompt }) => {
        sequence.push(pass)
        calls.push({ pass, prompt })
        return pass === 'review' ? JSON.stringify({ events: [], words: {}, claims: [] }) : null
      },
    })
    assert.deepEqual(sequence, ['proof', 'lookup', 'review', 'checker'])
    return { result, request: JSON.parse(calls[0]!.prompt.split('\n')[1]!), blind: calls[1]!.prompt }
  }
  const before = await run('empty')
  const after = await run('available')
  const withdrawn = await run('withdrawn')
  assert.equal(withdrawn.request.review_hints, undefined)
  assert.equal(after.request.change.title, 'Round the published total down')
  assert.equal(after.request.change.description, 'Fixes #42')
  assert.equal(after.request.review_hints.project[0].tests, 'not-confirmed')
  assert.equal(after.request.review_hints.project[0].node, 'n1')
  assert.equal(before.request.review_hints, undefined)
  assert.deepEqual(after.result.graph.nodes, before.result.graph.nodes)
  assert.deepEqual(after.result.answer, before.result.answer)
  assert.equal(after.blind, before.blind)
})

test('a Rust change without a parser gets a bounded counterexample question from its diff alone', async t => {
  const path = 'src/search.rs'
  const { repo, base, head, out } = repoOf(t, { [path]: 'let view = read(file);\n' }, { [path]: 'let view = mmap(file_len as usize);\n' })
  const scan = scanning({ ...scanWith([]), files: [{ path, kind: 'code', status: 'modified' }] })
  const { model, shown } = watchingModel()
  const result = await changeReview({ cwd: repo, base, head, out, scan, proof: noTestsRan, ratingTries: 0, model })
  assert.equal(shown.length, 1)
  const data = JSON.parse(shown[0]!.split('\n')[1]!)
  assert.equal(data.review_hints.probes[0].case, 'BurntSushi/ripgrep#2000')
  assert.equal(data.review_hints.probes[0].node, data.nodes[0].id)
  assert.equal(result.graph.nodes[0]?.level?.current, 'mid')
  assert.doesNotMatch(result.story, /ripgrep|addressable size/)
})

test('the blind check runs once and changes no level', async (t) => {
  const { repo, base, head, out, git } = project(t)
  const { model, calls } = fakeModel()
  const result = await reviewChange({ cwd: repo, base, head, out, model, clock: steadyClock(), ratingTries: 0, scan: async (): Promise<ScanOutcome> => ({ ok: true, scan: scanOf() }) })

  assert.deepEqual(calls, { review: 1, checker: 1, scout: 0, brief: 0 }, 'one careful pass and one blind check, and no scout for a small change')
  // total's direct test fails without the rounding: mid by rule 6. No test goes through a request to it, so no
  // argument makes it safe.
  assert.ok(result.rejected.some((entry) => entry.event.node === 'n1' && /rule 6/.test(entry.reason)))
  assert.deepEqual(levelsOf(result.units), { n1: 'mid', n2: 'mid', n4: 'safe' }, 'the checker would rate the constant higher, and that is a question, not a level')
  assert.equal(result.graph.nodes.find((node) => node.id === 'n5')?.kind, 'test', 'a helper in a test file is a test, never a unit')
  assert.deepEqual(['n3', 'n5'].map((id) => [result.graph.nodes.find((node) => node.id === id)?.level?.current, result.graph.nodes.find((node) => node.id === id)?.level?.rule]), [['safe', 2], ['safe', 2]], 'a test carries no risk of its own')
  assert.match(result.units.units.find((unit) => unit.nodes.includes('n4'))?.title ?? '', /changes a type, erased before the code runs/)
  assert.equal(result.blind.ran, true)
  const unitOf = (node: string) => result.units.units.find((unit) => unit.nodes.includes(node))!
  assert.deepEqual(result.blind.actions.map((action) => [action.unit, action.answer]).sort(), [[unitOf('n1').id, 'told-badly'], [unitOf('n2').id, 'thin-evidence']].sort())
  assert.match(result.story, new RegExp(`- Unit ${result.units.units.indexOf(unitOf('n2')) + 1}: asked the reviewer: the blind check would rate it high`))
  assert.match(unitOf('n2').questions.at(-1)?.text ?? '', /^The blind check would rate this high, not mid: /)
  assert.equal(result.storyBy, 'model')
  assert.match(result.story, /^# Round the total/)
  assert.match(result.story, /`total` now rounds every sum to a whole number/)

  // Proof came from running the project's own test: it passed at head, failed with the rounding undone, and passed
  // again alone at head.
  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.equal(total.facts.proof.value, 'isolated')
  assert.deepEqual([total.level?.floor, total.level?.rule], ['mid', 6])
  assert.deepEqual(total.runs.map((run) => run.kind), ['baseline', 'revert', 'baseline'])
  assert.equal(git('status', '--porcelain'), '', 'the checkout is the change again')

  for (const name of ['triage.json', 'graph.json', 'risk-events.jsonl', 'units.json', 'story.md', 'story-words.json', 'blind-check.json', 'progress.json', 'progress.jsonl']) {
    assert.ok(existsSync(join(out, name)), `${name} is written`)
  }
  const saved = JSON.parse(readFileSync(join(out, 'blind-check.json'), 'utf8'))
  assert.equal(typeof saved.answer, 'string', 'the checker’s answer is kept unedited')
  // The words the story was written with, under the units as they stand after the check, so a host can tell each unit in them.
  const words = JSON.parse(readFileSync(join(out, 'story-words.json'), 'utf8'))
  assert.equal(words.title, 'Round the total')
  assert.equal(words.units[unitOf('n1').id].title, '`total` now rounds every sum to a whole number')
})

test('a scan that ran without options an older agentic-search refused, and a blind check with no answer to read, are said in the problems', async (t) => {
  const { repo, base, head, out } = project(t)
  const note = 'This agentic-search does not take --callers, so the scan ran without it: its caller and test coverage may be incomplete. agentic-search 0.8.0 or newer takes it.'
  const { model } = watchingModel()
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), proof: noTestsRan, model, ratingTries: 0, scan: async () => ({ ok: true, scan: scanOf(), refused: { options: ['--callers'], note } }) })
  assert.ok(result.problems.includes(note), result.problems.join('\n'))
  assert.equal(result.blind.ran, false)
  assert.ok(result.problems.includes('The blind check gave no answer that could be read. It counts as not run.'), result.problems.join('\n'))
})

test('progress names the step and measures every one', async (t) => {
  const { repo, base, head, out } = project(t)
  const seen: Progress[] = []
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: async () => ({ ok: true, scan: scanOf() }), onProgress: (progress) => seen.push(progress) })

  assert.deepEqual(result.progress.steps.map((step) => step.id), ['triage', 'map-search', 'map-proof', 'risk-floor', 'risk-model', 'shape', 'story', 'blind-check', 'confirm-ratings'])
  for (const step of result.progress.steps) {
    assert.ok(['done', 'skipped'].includes(step.status), `${step.id} finished`)
    if (step.status === 'done') assert.equal(typeof step.seconds, 'number', `${step.id} is measured`)
    else assert.match(step.note ?? '', /no model/, `${step.id} says why it was skipped`)
  }
  assert.equal(result.progress.percent, 100)
  assert.equal(result.storyBy, 'host', 'with no model the story is written from the facts')
  assert.ok(seen.some((progress) => /^map-proof: (baseline|revert) run for/.test(progress.now)), 'it says which test run is going on')
  const lines = readFileSync(join(out, 'progress.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, seen.length, 'every change of progress is appended as one line')
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'progress.json'), 'utf8')), result.progress)
})

test('rule 10 needs an unchanged life-cycle test that ran and still passed with the change undone, not one that never ran', async (t) => {
  const flags = 'const on = new Set()\n\nexport function setFlag(name, value) {\n  if (value) on.add(name)\n  else on.delete(name)\n}\n\nexport function isEnabled(name) {\n  return on.has(name)\n}\n'
  const total = (branch: string) => `import { isEnabled } from './flags.js'\n\nexport function total(a, b) {\n${branch}  return a + b\n}\n`
  const onTest = `${TEST_HEADER}import { setFlag } from '../../src/flags.js'\nimport { total } from '../../src/total.js'\n\ntest('with new-total on, the total is rounded', () => {\n  setFlag('new-total', true)\n  assert.equal(total(1.2, 1.4), 3)\n})\n`
  const offTest = `${TEST_HEADER}import { total } from '../../src/total.js'\n\ntest('with new-total off, the total is the plain sum', () => {\n  assert.equal(total(1, 2), 3)\n})\n`
  const said: string[] = []
  // node --test runs `.test.js` files, never `.check.js` ones: the first off-path test is never run.
  for (const offPath of ['test/e2e/total-off.check.js', 'test/e2e/total-off.test.js']) {
    const { repo, base, head, out } = repoOf(
      t,
      { 'package.json': PACKAGE, 'src/flags.js': flags, 'src/total.js': total(''), [offPath]: offTest },
      { 'src/total.js': total("  if (isEnabled('new-total')) {\n    return Math.round(a + b)\n  }\n"), 'test/e2e/total-on.test.js': onTest },
    )
    const anchors: ScanAnchor[] = [
      {
        id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 3, endLine: 8, changedLines: [4, 5, 6], status: 'modified',
        tests: [{ id: 'n2', symbol: 'with new-total on, the total is rounded', path: 'test/e2e/total-on.test.js', line: 6 }, { id: 'n3', symbol: 'with new-total off, the total is the plain sum', path: offPath, line: 5 }],
      },
      { id: 'n2', symbol: 'with new-total on, the total is rounded', kind: 'test', path: 'test/e2e/total-on.test.js', startLine: 6, endLine: 9, changedLines: [1, 2, 3, 4, 5, 6, 7, 8, 9], status: 'added', tests: [] },
    ]
    const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanWith(anchors)) })
    const node = result.graph.nodes.find((item) => item.id === 'n1')!
    assert.deepEqual([node.facts.exposure.value, node.facts.undo.value, node.facts.proof.value, node.extras.conditionOnProven], ['nobody-yet', 'flag', 'lifecycle-observed', true], offPath)
    said.push(`${node.level?.current} by rule ${node.level?.rule}, off path proven: ${node.extras.offPathProven}`)
  }
  assert.deepEqual(said, ['mid by rule 11, off path proven: false', 'safe by rule 10, off path proven: true'])
})

test('a model that fails leaves every level at its floor, and the review finishes and says so', async (t) => {
  const { repo, base, head, out } = project(t)
  const model: ModelRunner = async ({ pass }) => {
    throw new Error(`the ${pass} model is down`)
  }
  const result = await reviewChange({ cwd: repo, base, head, out, model, clock: steadyClock(), scan: scanning(scanOf()) })
  const step = (id: string) => result.progress.steps.find((item) => item.id === id)!

  assert.deepEqual(levelsOf(result.units), { n1: 'mid', n2: 'mid', n4: 'safe' })
  assert.ok(result.problems.some((problem) => /The Reviewer could not be asked: the review model is down/.test(problem)), result.problems.join('\n'))
  assert.deepEqual([step('risk-model').status, step('blind-check').status], ['skipped', 'skipped'])
  assert.match(step('risk-model').note ?? '', /the review model is down/)
  assert.match(step('blind-check').note ?? '', /the checker model is down/)
  assert.equal(result.blind.ran, false)
  assert.equal(result.storyBy, 'host')
  assert.equal(result.progress.percent, 100)
})

test('a review stopped by its signal ends with an error that says so, never with a result that looks finished', async (t) => {
  const { repo, base, head, out } = project(t)
  const before = new AbortController()
  before.abort()
  await assert.rejects(reviewChange({ cwd: repo, base, head, out: join(out, 'before'), signal: before.signal, clock: steadyClock(), scan: scanning(scanOf()) }), /stopped/)

  // Stopped while the tests run: the proof comes back with nothing proven, as a stopped proof does.
  const during = new AbortController()
  const proof = async (): Promise<ProofResult> => {
    during.abort()
    return { nodes: {}, runs: [], findings: [], clean: true }
  }
  await assert.rejects(reviewChange({ cwd: repo, base, head, out: join(out, 'during'), signal: during.signal, clock: steadyClock(), scan: scanning(scanOf()), proof }), /stopped/)
  const progress = JSON.parse(readFileSync(join(out, 'during', 'progress.json'), 'utf8')) as Progress
  assert.deepEqual(progress.steps.filter((step) => step.status === 'failed').map((step) => [step.id, step.note]), [['map-proof', 'the review was stopped']])
  assert.equal(existsSync(join(out, 'during', 'story.md')), false, 'no story is written for a review cut short')
})

test('a removed definition is decided by what still refers to it: nothing is safe, something is broken', async (t) => {
  const keep = 'export function keep() {\n  return 1\n}\n'
  const { repo, base, head, out } = repoOf(
    t,
    { 'src/shop.js': `${keep}\nexport function unused() {\n  return 2\n}\n\nexport function called() {\n  return 3\n}\n`, 'src/user.js': "import { called } from './shop.js'\n\nexport const three = called()\n" },
    { 'src/shop.js': keep },
  )
  const removed = (id: string, symbol: string, startLine: number, value: number): ScanAnchor => ({
    id, symbol, kind: 'function', path: 'src/shop.js', startLine, endLine: startLine + 2, changedLines: [], removed: [{ oldStart: startLine - 1, lines: ['', `export function ${symbol}() {`, `  return ${value}`, '}'] }], tests: [],
  })
  const dangling = [{ symbol: 'called', path: 'src/shop.js', references: [{ path: 'src/user.js', line: 1, text: "import { called } from './shop.js'", resolution: 'exact' }] }]
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanWith([removed('n1', 'unused', 5, 2), removed('n2', 'called', 9, 3)], dangling)) })
  const of = (id: string) => result.graph.nodes.find((node) => node.id === id)!

  assert.deepEqual(['n1', 'n2'].map((id) => [of(id).change, of(id).facts.proof.value]), [['removed', 'not-applicable'], ['removed', 'not-applicable']])
  assert.deepEqual([of('n1').level?.current, of('n1').level?.rule, of('n1').extras.unreferencedRemoval], ['safe', 2, true])
  assert.deepEqual([of('n2').level?.current, of('n2').extras.unreferencedRemoval], ['mid', undefined], 'src/user.js still refers to it: worth a look, and the break is told on its own part')
  assert.deepEqual([of('x1').level?.current, of('x1').level?.rule, of('x1').critical], ['high', 1, true])
})

test('a comment edited inside a function or outside any, with no node for either, builds a review where nothing that runs changed', async (t) => {
  const total = '// Totals.\n\nexport function total(items) {\n  // Adds them up.\n  return items.length\n}\n'
  for (const [where, from, to] of [['inside a function', '  // Adds them up.', '  // Counts them.'], ['outside any function', '// Totals.', '// Totals of a cart.']] as const) {
    const { repo, base, head, out } = repoOf(t, { 'src/total.js': total }, { 'src/total.js': total.replace(from, to) })
    const scan: Scan = { ...scanWith([]), files: [{ path: 'src/total.js', kind: 'code', status: 'modified', language: 'javascript' }] }
    const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan) })
    assert.deepEqual([result.units.units, result.answer], [[], { deploy: 'safe', why: 'Nothing that runs changed.' }], where)
  }
})

/** A careful pass that changes nothing and writes down every prompt it was shown. The checker gives nothing to read. */
function watchingModel() {
  const shown: string[] = []
  const model: ModelRunner = async ({ pass, prompt }) => {
    if (pass !== 'review') return 'nothing'
    shown.push(prompt)
    return JSON.stringify({ events: [], words: {}, claims: [] })
  }
  return { model, shown }
}

/** The part a review made of a file nothing mapped, and the unit that holds it. */
const readFromDiff = (result: Awaited<ReturnType<typeof reviewChange>>, path: string) => {
  const part = result.graph.nodes.find((node) => node.path === path && node.findings.some((finding) => finding.rule === 'not-mapped'))
  return { part, unit: part ? result.units.units.find((unit) => unit.nodes.includes(part.id)) : undefined }
}

test('a code file the search tool has no parser for is a part of its own, read from its diff, and the review finishes', async (t) => {
  const { repo, base, head, out } = repoOf(t, { 'tools/report.py': 'def total(items):\n    return len(items)\n' }, { 'tools/report.py': 'def total(items):\n    return len(items) * 1\n' })
  const scan: Scan = { ...scanWith([]), files: [{ path: 'tools/report.py', kind: 'code', status: 'modified' }] }
  const { model, shown } = watchingModel()
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), model })

  const { part, unit } = readFromDiff(result, 'tools/report.py')
  assert.deepEqual([part?.kind, part?.change, part?.changed_lines, part?.findings.map((finding) => finding.by)], ['general', 'modified', [2], ['search']])
  assert.equal(part!.findings[0]!.text, 'The search tool has no parser for it, so what calls it and what tests it were not looked for, and its change is judged from the diff alone.')
  assert.deepEqual([result.units.units.length, unit?.level, unit?.title], [1, 'mid', '`tools/report.py` changed and nothing mapped it: it is read from its diff'])
  assert.ok(shown.some((prompt) => prompt.includes('return len(items) * 1')), 'the careful pass was shown its changed line')
  assert.ok(result.problems.includes('Read from the diff alone, with no map: `tools/report.py`.'), result.problems.join('\n'))
})

test('a scan that could not run leaves every changed code file read from its diff, with the scan\'s reason', async (t) => {
  const { repo, base, head, out } = repoOf(t, { 'src/total.js': 'export function total(a, b) {\n  return a + b\n}\n' }, { 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n' })
  const { model, shown } = watchingModel()
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: async () => ({ ok: false, reason: 'agentic-search is not installed.' }), model })

  const { part, unit } = readFromDiff(result, 'src/total.js')
  assert.equal(part?.findings[0]?.text, 'The scan could not run (agentic-search is not installed), so what calls it and what tests it were not looked for, and its change is judged from the diff alone.')
  assert.equal(unit?.level, 'mid')
  assert.ok(shown.some((prompt) => prompt.includes('Math.round(a + b)')))
  assert.ok(result.problems.includes('The scan could not run: agentic-search is not installed.'), result.problems.join('\n'))
  assert.ok(result.problems.includes('Read from the diff alone, with no map: `src/total.js`.'), result.problems.join('\n'))
})

test('in a change the search tool partly reads, a file with a definition and a file it has no parser for are both rated parts', async (t) => {
  const { repo, base, head, out } = repoOf(
    t,
    { 'src/total.js': 'export function total(a, b) {\n  return a + b\n}\n', 'src/registry.rs': 'pub const LIMIT: u32 = 3;\n' },
    { 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n', 'src/registry.rs': 'pub const LIMIT: u32 = 4;\n' },
  )
  const scan: Scan = {
    ...scanWith([{ id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [] }]),
    files: [{ path: 'src/total.js', kind: 'code', status: 'modified', language: 'javascript' }, { path: 'src/registry.rs', kind: 'code', status: 'modified' }],
  }
  const { model, shown } = watchingModel()
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), model })

  const { part, unit } = readFromDiff(result, 'src/registry.rs')
  assert.ok(part?.level && unit, 'the Rust file is a rated part')
  assert.equal(unit!.title, '`src/registry.rs` changed and nothing mapped it: it is read from its diff')
  assert.ok(result.units.units.some((entry) => entry.nodes.includes('n1')), 'and the mapped definition is one too')
  assert.ok(shown.some((prompt) => prompt.includes('LIMIT: u32 = 4')), 'the careful pass was shown the Rust line')
})

test('a config file the search tool has no parser for is a part read from its diff, not only counted', async (t) => {
  const { repo, base, head, out } = repoOf(t, { 'config/settings.yml': 'retries: 2\n' }, { 'config/settings.yml': 'retries: 3\n' })
  const scan: Scan = { ...scanWith([]), files: [{ path: 'config/settings.yml', kind: 'config', status: 'modified' }] }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan) })
  const { part, unit } = readFromDiff(result, 'config/settings.yml')
  assert.deepEqual([part?.changed_lines, unit?.level], [[1], 'mid'])
})

test('a file the search tool has no parser for whose change is only a blank line makes no part', async (t) => {
  const { repo, base, head, out } = repoOf(t, { 'tools/report.py': 'def total(items):\n    return len(items)\n' }, { 'tools/report.py': 'def total(items):\n    return len(items)\n\n' })
  const scan: Scan = { ...scanWith([]), files: [{ path: 'tools/report.py', kind: 'code', status: 'modified' }] }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan) })
  assert.deepEqual([result.units.units, result.graph.nodes], [[], []])
})

test('a test failing at head is a finding only on the nodes it is a candidate of, matched by its exact path', async (t) => {
  const { repo, base, head, out } = project(t)
  const failing = (path: string) => ({ rule: 'failing-test', text: `${path} fails at head, before anything is changed.`, by: 'proof' })
  const proof = async (): Promise<ProofResult> => ({
    nodes: { n1: { value: 'lifecycle', evidence: 'test/total.test.js fails when total is put back to base.', observedBy: ['test/total.test.js'], doubles: [], stillPass: [], reachedBy: [] } },
    runs: [],
    findings: [failing('test/total.test.js'), failing('vendor/test/total.test.js')],
    clean: true,
  })
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanOf()), proof })
  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual(total.findings.filter((finding) => finding.rule === 'failing-test').map((finding) => finding.text), [failing('test/total.test.js').text])
})

test('a change of tests alone runs them at its commit, and the graph keeps every run and why a test of the change did not run', async (t) => {
  const passing = (name: string) => `${TEST_HEADER}\ntest('${name}', () => {\n  assert.equal(1, 1)\n})\n`
  const { repo, base, head, out } = repoOf(
    t,
    { 'package.json': PACKAGE, 'test/total.test.js': passing('adds') },
    { 'test/total.test.js': passing('adds two numbers'), 'test/limits.test.js': passing('the limit is ten'), 'test/models/cart_test.rb': 'class CartTest\nend\n' },
  )
  const anchors: ScanAnchor[] = [
    { id: 'n1', symbol: 'adds two numbers', kind: 'test', path: 'test/total.test.js', startLine: 3, endLine: 5, changedLines: [3], status: 'modified', tests: [] },
    { id: 'n2', symbol: 'the limit is ten', kind: 'test', path: 'test/limits.test.js', startLine: 3, endLine: 5, changedLines: [1, 2, 3, 4, 5], status: 'added', tests: [] },
  ]
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanWith(anchors)) })
  const told = (graph: { runs?: { kind: string; node?: string; tests: string[]; failed: string[] }[] }) => (graph.runs ?? []).map((run) => [run.kind, run.node ?? '', [...run.tests].sort().join(' '), run.failed.join(' ')])
  assert.deepEqual(told(result.graph), [
    ['baseline', '', 'test/limits.test.js test/total.test.js', ''],
    ['baseline', '', 'test/limits.test.js', ''],
    ['baseline', '', 'test/total.test.js', ''],
  ])
  assert.deepEqual(result.graph.not_run, [{ path: 'test/models/cart_test.rb', why: 'this review runs tests with the test script in package.json runs node --test, which does not take it.' }])
  const saved = JSON.parse(readFileSync(join(out, 'graph.json'), 'utf8'))
  assert.deepEqual([told(saved), saved.not_run], [told(result.graph), result.graph.not_run], 'graph.json keeps them')
})

test('a missing locked gem blocks 24 requested files without obscuring independent passes and a failing assertion', async t => {
  const ruby = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`test/models/cart${i}_test.rb`, 'class CartTest; end\n']))
  const { repo, base, out, git } = repoOf(t, { 'package.json': PACKAGE }, {
    ...ruby, 'bin/rails': `#!/bin/sh\necho "Could not find gem 'rack (= 3.2.9)' in locally installed gems. (Bundler::GemNotFound)" >&2\nexit 1\n`,
    'test/focused.test.js': `${TEST_HEADER}\nfor (let i = 0; i < 12; i++) test('case '+i, () => assert.equal(i, i))\n`,
    'test/broken.test.js': `${TEST_HEADER}\ntest('broken', () => assert.equal(1, 2))\n`,
  })
  chmodSync(join(repo, 'bin/rails'), 0o755)
  git('commit', '--quiet', '-am', 'Make Rails executable')
  const progress: string[] = []
  await reviewChange({ cwd: repo, base, head: git('rev-parse', 'HEAD'), out, scan: scanning(scanWith([])), onProgress: p => progress.push(p.now) })
  const graph: Graph = JSON.parse(readFileSync(join(out, 'graph.json'), 'utf8'))
  assert.equal(graph.test_evidence_version, 1)
  const setup = graph.runs!.find(run => run.outcome === 'setup-failed')!
  assert.deepEqual([setup.tests.length, setup.failed, setup.cases], [24, [], undefined])
  assert.match(setup.not_run!, /rack.*3\.2\.9/)
  assert.ok(progress.some(line => /24 test files requested; setup-failed: .*rack/.test(line)))
  assert.deepEqual(graph.runs!.filter(run => run.tests.length === 1).map(run => [run.outcome, run.cases?.length]), [['failed', 1], ['passed', 12]])
})

test('a Rails app’s review runs its JavaScript tests with its JavaScript command, beside Rails’s', async (t) => {
  const { repo, base, head, out } = repoOf(
    t,
    { 'bin/rails': '', 'test/test_helper.rb': '', 'package.json': PACKAGE },
    { 'test/javascript/cart.test.js': `${TEST_HEADER}\ntest('adds', () => {\n  assert.equal(1, 1)\n})\n` },
  )
  const asked: Runbook[] = []
  const proof = async (request: ProofRequest): Promise<ProofResult> => {
    asked.push(...[request.runbook ?? []].flat())
    return { nodes: {}, runs: [], findings: [], clean: true }
  }
  await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanWith([])), proof })
  assert.deepEqual(asked.map((book) => book.source), ['bin/rails with a test folder', 'the test script in package.json runs node --test'])
})

test('lines deleted inside a definition that is still there make it modified, proven by its tests', async (t) => {
  const { repo, base, head, out } = repoOf(
    t,
    { 'package.json': PACKAGE, 'src/total.js': 'export function total(items) {\n  items = items.filter((item) => item > 0)\n  return items.reduce((sum, item) => sum + item, 0)\n}\n' },
    {
      'src/total.js': 'export function total(items) {\n  return items.reduce((sum, item) => sum + item, 0)\n}\n',
      'test/total.test.js': `${TEST_HEADER}import { total } from '../src/total.js'\n\ntest('negative items count', () => {\n  assert.equal(total([1, -1, 2]), 2)\n})\n`,
    },
  )
  // The search tool gives no status: every changed line at head is gone, but the definition is not.
  const anchor: ScanAnchor = {
    id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3, changedLines: [], removed: [{ oldStart: 2, lines: ['  items = items.filter((item) => item > 0)'] }],
    tests: [{ id: 'n2', symbol: 'negative items count', path: 'test/total.test.js', line: 5 }],
  }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanWith([anchor])) })
  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual([total.change, total.facts.effect.value, total.facts.proof.value], ['modified', 'behaviour', 'isolated'])
  assert.deepEqual(total.runs.map((run) => run.kind), ['baseline', 'revert', 'baseline'])
})

/** `total` changes behind no check of its own; what its callers do decides who runs it. */
function callersScan(callers: { complete: boolean; guards: { line: number; text: string; branch: 'then' | 'else' | 'after-return' }[][] }): Scan {
  const total: ScanAnchor = {
    id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [],
    callers: { total: callers.guards.length, shown: callers.guards.length, complete: callers.complete },
  }
  const scan = scanWith([total])
  callers.guards.forEach((guards, index) => {
    const id = `c${index + 1}`
    scan.nodes[id] = { id, symbol: `checkout${index + 1}`, kind: 'function', path: `src/checkout${index + 1}.js`, startLine: 1, endLine: 9 }
    scan.edges.push({ from: id, to: 'n1', name: 'total', relationship: 'called_by', resolution: 'exact', line: 4, guards })
  })
  return scan
}
const ON = [{ line: 3, text: "if (isFeatureEnabled('fast_total'))", branch: 'then' as const }]

test('a complete caller list where every call is on the on branch of a flag gives nobody-yet', async (t) => {
  const { repo, base, head, out } = project(t)
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(callersScan({ complete: true, guards: [ON, [{ line: 2, text: "unless isFeatureEnabled('fast_total')", branch: 'after-return' }]] })) })
  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.equal(total.facts.exposure.value, 'nobody-yet')
  assert.match(total.facts.exposure.evidence, /dominance proven: all 2 callers/)
})

test('an incomplete caller list leaves who runs it not established; an unguarded caller or a call on the off branch stays everyone', async (t) => {
  const { repo, base, head, out } = project(t)
  const cases = [
    { complete: false, guards: [ON], exposure: 'not-established' },
    { complete: true, guards: [ON, []], exposure: 'everyone' },
    { complete: true, guards: [ON, [{ line: 3, text: "if (isFeatureEnabled('fast_total'))", branch: 'else' as const }]], exposure: 'everyone' },
    { complete: true, guards: [ON, [{ line: 3, text: 'if (cart.paid)', branch: 'then' as const }]], exposure: 'everyone' },
  ]
  for (const [index, { exposure, ...one }] of cases.entries()) {
    const result = await reviewChange({ cwd: repo, base, head, out: `${out}-${index}`, clock: steadyClock(), scan: scanning(callersScan(one)) })
    assert.equal(result.graph.nodes.find((node) => node.id === 'n1')!.facts.exposure.value, exposure, JSON.stringify(one))
  }
})

/** A project with a job test the scan does not link to the code. */
function entryProject(t: TestContext) {
  return repoOf(
    t,
    { 'package.json': PACKAGE, 'src/total.js': 'export function total(a, b) {\n  return a + b\n}\n' },
    {
      'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n',
      'test/orders.test.js': `${TEST_HEADER}\ntest('creates an order', () => {\n  assert.ok(true)\n})\n`,
      'test/receipt_job.test.js': `${TEST_HEADER}\ntest('performs', () => {\n  assert.ok(true)\n})\n`,
    },
  )
}

test('the life-cycle tests found for each entry point above a node become its candidates, once per entry', async (t) => {
  const { repo, base, head, out } = entryProject(t)
  const scan = callersScan({ complete: true, guards: [[]] })
  scan.anchors[0]!.entry = { kind: 'job', exact: true }
  scan.anchors[0]!.callSites = [{ id: 'c1', symbol: 'OrdersController#create', path: 'src/checkout1.js', line: 4, guards: [], entry: { kind: 'controller', exact: true } }]
  const asked: string[] = []
  const entryTests = async ({ symbol }: { symbol: string }) => {
    asked.push(symbol)
    return symbol === 'total'
      ? { ok: true as const, tests: [{ path: 'test/receipt_job.test.js', found: 'perform', detail: 'ReceiptJob.new.perform' }], notes: [] }
      : { ok: true as const, tests: [{ path: 'test/orders.test.js', found: 'route', detail: 'post orders_url → orders#create' }, { path: 'test/missing.test.js', found: 'class' }], notes: [] }
  }
  let candidates: ProofRequest['candidates'] = {}
  const proof = async (request: ProofRequest): Promise<ProofResult> => {
    candidates = request.candidates
    return { nodes: {}, runs: [], findings: [], clean: true }
  }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), entryTests, proof })
  assert.deepEqual(asked.sort(), ['OrdersController#create', 'total'])
  const found = candidates.n1!.filter((candidate) => candidate.path.startsWith('test/') && candidate.path !== 'test/total.test.js')
  assert.deepEqual(found.map((candidate) => [candidate.path, candidate.why, candidate.lifecycle, candidate.changed]), [
    ['test/receipt_job.test.js', 'life-cycle test of total: perform: ReceiptJob.new.perform', true, true],
    ['test/orders.test.js', 'life-cycle test of OrdersController#create: route: post orders_url → orders#create', true, true],
  ])
  assert.deepEqual(result.problems, [])
})

test('a search that fails or hangs is a note in the problems and the review goes on', async (t) => {
  const { repo, base, head, out } = entryProject(t)
  const scan = callersScan({ complete: true, guards: [[]] })
  scan.anchors[0]!.entry = { kind: 'job', exact: true }
  const entryTests = async () => {
    throw new Error('boom')
  }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), entryTests })
  assert.ok(result.problems.some((problem) => /life-cycle tests of total.*boom/.test(problem)), result.problems.join('\n'))
  const refused = await reviewChange({ cwd: repo, base, head, out: `${out}-2`, clock: steadyClock(), scan: scanning(scan), entryTests: async () => ({ ok: false, reason: 'the search took longer than 30 seconds.' }) })
  assert.ok(refused.problems.some((problem) => /life-cycle tests of total.*longer than 30 seconds/.test(problem)))
  assert.ok(refused.graph.nodes.some((node) => node.id === 'n1'))
})

test('every part says where it runs from, or why nothing was looked for, and names its zone', async (t) => {
  // The constant and the type each in a folder of their own, so the parts are in several zones.
  const moves = { 'src/config.js': 'lib/config.js', 'src/money.ts': 'types/money.ts' }
  const { repo, base, head, out } = project(t, moves)
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanOf(moves)) })
  const of = (id: string) => result.graph.nodes.find((node) => node.id === id)!
  assert.deepEqual(of('n1').runs_from, { found: 'none', hops: 0, why: 'The scan listed nothing that calls it.' })
  assert.deepEqual(of('n2').runs_from, { found: 'not-looked', why: 'It takes effect when its file loads, so what calls it was not looked for.' })
  assert.deepEqual(of('n3').runs_from, { found: 'not-looked', why: 'A test: the test runner runs it.' })
  assert.deepEqual(of('n4').runs_from, { found: 'not-looked', why: 'A type: the compiler checks it and nothing runs it.' })
  assert.deepEqual(result.graph.nodes.map((node) => node.zone), ['-/src/src', '-/lib/lib', '-/test:root/root', '-/types/types', '-/test:root/root'])
  assert.deepEqual(result.graph.zones?.map((zone) => [zone.id, zone.label]), [
    ['-/src/src', 'Source'],
    ['-/lib/lib', 'Library'],
    ['-/test:root/root', 'Tests · Root'],
    ['-/types/types', 'Types'],
  ])
})

test('a part only tests call says so, and a caller the scan names as an entry is where it runs from', async (t) => {
  const { repo, base, head, out } = project(t)
  const tested = scanOf()
  Object.assign(tested.anchors[0]!, { callers: { total: 0, shown: 0, complete: true }, callSites: [], testCallers: 2 })
  const only = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(tested) })
  assert.deepEqual(only.graph.nodes[0]!.runs_from, { found: 'only-tests', tests: 2 })
  // A real pack lists the tests that use a definition apart from its callers, so they are counted from there.
  const listed = scanOf()
  Object.assign(listed.anchors[0]!, { callers: { total: 0, shown: 0, complete: true }, callSites: [] })
  listed.testDefinitions = [{ id: 'n3', symbol: 'rounds the total', path: 'test/total.test.js', startLine: 5, endLine: 7, anchors: [{ id: 'n1', lines: [6] }], changed: true }]
  const referred = await reviewChange({ cwd: repo, base, head, out: `${out}-listed`, clock: steadyClock(), scan: scanning(listed) })
  assert.deepEqual(referred.graph.nodes[0]!.runs_from, { found: 'only-tests', tests: 1 })

  const routed = scanOf()
  routed.nodes.c9 = { id: 'c9', symbol: 'OrdersController#create', kind: 'method', path: 'app/controllers/orders_controller.rb', startLine: 2, endLine: 8, entry: { kind: 'controller', exact: true, routes: [{ verbs: ['POST'], path: '/orders', file: 'config/routes.rb', line: 2 }] } }
  Object.assign(routed.anchors[0]!, { callers: { total: 1, shown: 1, complete: true }, callSites: [{ id: 'c9', symbol: 'OrdersController#create', path: 'app/controllers/orders_controller.rb', line: 5, guards: [{ line: 4, text: 'if order.valid?', branch: 'then' }] }] })
  const result = await reviewChange({ cwd: repo, base, head, out: `${out}-2`, clock: steadyClock(), scan: scanning(routed) })
  const total = result.graph.nodes[0]!
  assert.deepEqual(total.runs_from, {
    found: 'origins',
    origins: [
      {
        kind: 'route', label: 'POST /orders', route: { verbs: ['POST'], path: '/orders' }, exact: true, by: 'scan', symbol: 'OrdersController#create', hops: 2,
        chain: [
          { symbol: 'POST /orders', path: 'config/routes.rb', line: 2, call_line: 2, door: true },
          { symbol: 'OrdersController#create', path: 'app/controllers/orders_controller.rb', line: 2, call_line: 5, guard: 'if order.valid?' },
        ],
      },
    ],
  })
  assert.deepEqual(total.entries, ['OrdersController#create'])
})

/** `total` changes, and `checkout`, which this change also edits, calls it: the pack has a `calls` edge for that call and no `called_by` edge. */
function calledByChangedCode(t: TestContext) {
  const checkout = (extra: string) => `import { total } from './total.js'\n\nexport function checkout(cart) {\n  return total(cart.a, cart.b)${extra}\n}\n`
  const project = repoOf(
    t,
    { 'package.json': PACKAGE, 'src/total.js': 'export function total(a, b) {\n  return a + b\n}\n', 'src/checkout.js': checkout('') },
    { 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n', 'src/checkout.js': checkout(' + 0') },
  )
  const scan = scanWith([
    { id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [], callers: { total: 0, shown: 0, complete: true }, callSites: [] },
    { id: 'n2', symbol: 'checkout', kind: 'function', path: 'src/checkout.js', startLine: 3, endLine: 5, changedLines: [4], language: 'javascript', status: 'modified', tests: [], callers: { total: 0, shown: 0, complete: true }, callSites: [] },
  ])
  scan.edges.push({ from: 'n2', to: 'n1', name: 'total', relationship: 'calls', resolution: 'exact', line: 4 })
  return { ...project, scan }
}

test('a changed definition that another changed definition calls has that caller: in its facts, its walk to an entry point and where it runs from', async (t) => {
  const { repo, base, head, out, scan } = calledByChangedCode(t)
  const asked: { id: string; callers: readonly { path: string; line: number }[] }[] = []
  const entriesAbove: EntriesSearch = async ({ starts }) => {
    asked.push(...starts)
    return { entries: {}, notes: [], stops: Object.fromEntries(starts.map((start) => [start.id, { hops: 1 }])) }
  }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), proof: noTestsRan, entriesAbove })
  assert.deepEqual(asked, [{ id: 'n1', callers: [{ path: 'src/checkout.js', line: 4 }] }])
  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual(total.runs_from, { found: 'none', hops: 1, why: 'Nothing within 1 call of it is where work enters.' })
  assert.match(total.facts.exposure.evidence, /1 of 1 callers are not behind it/)
  assert.equal(result.units.units.find((unit) => unit.nodes.includes('n1'))!.where, 'Other changed code calls it. The scan found no route, job or command within 1 call of it.')
})

test('a part the scan lists no caller for, from a scan that ran out of time or did not finish listing callers, says no caller was looked for', async (t) => {
  const { repo, base, head, out } = project(t)
  const cases: [string, (scan: Scan) => void, string][] = [
    ['out of time', (scan) => Object.assign(scan.coverage, { truncated: true, truncatedBy: 'budget' }), 'Callers were not looked for: the scan ran out of time.'],
    ['callers not all listed', (scan) => Object.assign(scan.anchors[0]!, { callers: { total: 0, shown: 0, complete: false }, callSites: [] }), 'Callers were not looked for: the scan did not finish listing callers.'],
  ]
  for (const [name, cut, why] of cases) {
    const scan = scanOf()
    cut(scan)
    const result = await reviewChange({ cwd: repo, base, head, out: `${out}-${name.replaceAll(' ', '-')}`, clock: steadyClock(), scan: scanning(scan), proof: noTestsRan })
    assert.deepEqual(result.graph.nodes.find((node) => node.id === 'n1')!.runs_from, { found: 'not-looked', why }, name)
  }
})

test('a test the change removes, and one it edits to assert less, are on the part they covered', async (t) => {
  const tests = (both: boolean) =>
    `${TEST_HEADER}import { total } from '../src/total.js'\n\ntest('rounds', () => {\n  assert.equal(total(1.2, 1.4), 3)\n${both ? '  assert.equal(total(0.5, 0.5), 1)\n' : ''}})\n${both ? "\ntest('adds', () => {\n  assert.equal(total(1, 2), 3)\n})\n" : ''}`
  const { repo, base, head, out } = repoOf(
    t,
    { 'package.json': PACKAGE, 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n', 'test/total.test.js': tests(true) },
    { 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b + 0)\n}\n', 'test/total.test.js': tests(false) },
  )
  const scan = scanWith([
    { id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [{ id: 't1', symbol: 'rounds', path: 'test/total.test.js', line: 5 }] },
    { id: 't1', symbol: 'rounds', kind: 'test', path: 'test/total.test.js', startLine: 5, endLine: 7, changedLines: [], language: 'javascript', status: 'modified', tests: [] },
  ])
  scan.testDefinitions = [{ id: 't1', symbol: 'rounds', path: 'test/total.test.js', startLine: 5, endLine: 7, anchors: [{ id: 'n1', lines: [6] }], changed: true }]
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan) })
  assert.deepEqual(result.graph.removed_tests, [{ path: 'test/total.test.js', symbol: 'adds', base_line: 10, names: ['total'] }])
  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual(total.tests, [
    { path: 'test/total.test.js', relation: 'edited', found: 'scan', lifecycle: false, at_head: 'passed', shows: 'still-passes', why: 'the scan links it to total; this diff changed it and it names total; named after src/total.js' },
    { path: 'test/total.test.js', symbol: 'rounds', line: 5, relation: 'edited', found: 'scan', lifecycle: false, at_head: 'passed', why: 'the scan links it to total; this diff changed it and it names total; named after src/total.js', weakened: { assertions_removed: 1, lines: [7] } },
    { path: 'test/total.test.js', symbol: 'adds', line: 10, relation: 'removed', found: 'diff', lifecycle: false },
  ])
})

// ───────────────────────── A helper, a script and a README: the change these rules were calibrated on ─────────────────────────

const POSTS_BASE = "import { findUser, findUsers } from '../users.js'\n\nexport function linkUserTags(text) {\n  return text.replace(/@(\\d+)/g, (_all, id) => findUser(Number(id))?.name ?? 'someone')\n}\n"
const POSTS_HEAD = "import { findUser, findUsers } from '../users.js'\n\nexport function linkUserTags(text) {\n  const ids = [...text.matchAll(/@(\\d+)/g)].map((match) => Number(match[1]))\n  const users = findUsers(ids)\n  return text.replace(/@(\\d+)/g, (_all, id) => users.get(Number(id))?.name ?? 'someone')\n}\n"
const USERS = "const USERS = new Map([[1, { name: 'Ana' }], [2, { name: 'Bo' }]])\nexport const lookups = { count: 0 }\n\nexport function findUser(id) {\n  lookups.count += 1\n  return USERS.get(id)\n}\n\nexport function findUsers(ids) {\n  lookups.count += 1\n  return new Map(ids.filter((id) => USERS.has(id)).map((id) => [id, USERS.get(id)]))\n}\n"

/**
 * A helper that looks users up once instead of once for each mention, with direct tests added for it and an older
 * request test above it that never counts lookups; a new script with no file ending and its test; and a README.
 */
function mentionsProject(t: TestContext) {
  return repoOf(
    t,
    {
      'package.json': PACKAGE,
      'README.md': '# Shop\n',
      'src/users.js': USERS,
      'src/helpers/posts.js': POSTS_BASE,
      'src/render.js': "import { linkUserTags } from './helpers/posts.js'\n\nexport function renderPost(post) {\n  return `<p>${linkUserTags(post.message)}</p>`\n}\n",
      'src/handlers/topics.js': "import { renderPost } from '../render.js'\n\nexport function showTopic(topic) {\n  return topic.posts.map(renderPost).join('')\n}\n",
      'test/e2e/topics.test.js': `${TEST_HEADER}import { showTopic } from '../../src/handlers/topics.js'\n\ntest('a topic shows its posts with mentions as names', () => {\n  assert.equal(showTopic({ posts: [{ message: 'hi @1' }] }), '<p>hi Ana</p>')\n})\n`,
    },
    {
      'README.md': '# Shop\n\n## Production errors\n\nRun `bin/production-errors`.\n',
      'src/helpers/posts.js': POSTS_HEAD,
      'bin/production-errors': "#!/usr/bin/env node\nconst token = process.env.SENTRY_AUTH_TOKEN\nif (!token) process.exit(1)\nconsole.log(JSON.stringify({ complete: true }))\n",
      'test/bin/production-errors.test.js': `${TEST_HEADER}\ntest('the report says it is complete', () => {\n  assert.ok(true)\n})\n`,
      'test/helpers/posts.test.js': `${TEST_HEADER}import { linkUserTags } from '../../src/helpers/posts.js'\nimport { lookups } from '../../src/users.js'\n\ntest('repeated mentions are one lookup', () => {\n  lookups.count = 0\n  assert.equal(linkUserTags('@1 @1 @2'), 'Ana Ana Bo')\n  assert.equal(lookups.count, 1)\n})\n\ntest('a missing user keeps a fallback', () => {\n  assert.equal(linkUserTags('@9'), 'someone')\n})\n`,
    },
  )
}

/** What the scan reports for it: the helper with its one caller, a helper and not an entry point, and nothing for the script. */
const mentionsScan = (): Scan =>
  scanWith([
    {
      id: 'n1', symbol: 'linkUserTags', kind: 'function', path: 'src/helpers/posts.js', startLine: 3, endLine: 7, changedLines: [4, 5, 6], language: 'javascript', status: 'modified',
      callers: { total: 1, shown: 1, complete: true },
      callSites: [{ id: 'c1', symbol: 'renderPost', path: 'src/render.js', line: 4, guards: [] }],
      tests: [{ id: 'n2', symbol: 'repeated mentions are one lookup', path: 'test/helpers/posts.test.js', line: 6 }],
    },
    { id: 'n2', symbol: 'repeated mentions are one lookup', kind: 'test', path: 'test/helpers/posts.test.js', startLine: 6, endLine: 10, changedLines: [6, 7, 8, 9, 10], language: 'javascript', status: 'added', tests: [] },
    { id: 'n3', symbol: 'a missing user keeps a fallback', kind: 'test', path: 'test/helpers/posts.test.js', startLine: 12, endLine: 14, changedLines: [12, 13, 14], language: 'javascript', status: 'added', tests: [] },
  ])

/** The way up, as the search tool finds it: the caller is a helper, and the handler above it is where a request enters. */
const mentionsEntries: EntriesSearch = async ({ starts }) => ({
  entries: Object.fromEntries(
    starts.map((start) => [
      start.id,
      [
        {
          symbol: 'showTopic', path: 'src/handlers/topics.js', hops: 2, line: 3, kind: 'handler', label: 'showTopic', exact: false, by: 'path' as const,
          chain: [{ symbol: 'showTopic', path: 'src/handlers/topics.js', line: 3, call_line: 4 }, { symbol: 'renderPost', path: 'src/render.js', line: 3, call_line: 4 }],
        },
      ],
    ]),
  ),
  notes: [],
  stops: Object.fromEntries(starts.map((start) => [start.id, { hops: 2 }])),
})
const mentionsEntryTests = async ({ symbol }: { symbol: string }) => ({ ok: true as const, tests: symbol === 'showTopic' ? [{ path: 'test/e2e/topics.test.js', found: 'route', detail: 'showTopic' }] : [], notes: [] })

test('a helper its direct tests prove, with an older request test running through it, is safe; the new script nobody could read is said, at mid; the README is counted', async (t) => {
  const { repo, base, head, out, git } = mentionsProject(t)
  const asked: { id: string; callers: readonly { path: string; line: number }[] }[] = []
  let kindOf: ((path: string) => unknown) | undefined
  const entriesAbove: EntriesSearch = async (request) => {
    asked.push(...request.starts)
    kindOf = request.isEntry
    return mentionsEntries(request)
  }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(mentionsScan()), entriesAbove, entryTests: mentionsEntryTests })

  // The walk starts from the helper's caller, and the entry point it finds brings its request test to the proof.
  assert.deepEqual(asked, [{ id: 'n1', callers: [{ path: 'src/render.js', line: 4 }] }])
  const helper = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual(helper.entries, ['showTopic'])
  // Where it runs from keeps the way: the handler, the render between, and what kind of entry the path rule says it is.
  assert.equal(helper.runs_from?.found, 'origins')
  const [origin] = helper.runs_from?.found === 'origins' ? helper.runs_from.origins : []
  assert.deepEqual(origin!.chain.map((step) => step.symbol), ['showTopic', 'renderPost'])
  assert.deepEqual([origin!.kind, origin!.label, origin!.by, origin!.hops, origin!.symbol], ['handler', 'showTopic', 'path', 2, 'showTopic'])
  // The request test that covered it before the change is on it, beside the direct test the change added.
  assert.deepEqual(helper.tests!.map((entry) => [entry.path, entry.relation, entry.found, entry.lifecycle, entry.at_head, entry.shows]), [
    ['test/e2e/topics.test.js', 'before', 'entry', true, 'passed', 'reaches'],
    ['test/helpers/posts.test.js', 'added', 'scan', false, 'passed', 'proves'],
  ])
  assert.equal(helper.facts.proof.value, 'lifecycle')
  assert.equal(
    helper.facts.proof.evidence,
    'test/helpers/posts.test.js fails when linkUserTags is put back to base; test/e2e/topics.test.js runs through linkUserTags and passes with the change (it fails when linkUserTags is made to throw): a life-cycle test this diff did not change.',
  )
  assert.deepEqual(helper.runs.map((run) => run.kind), ['baseline', 'baseline', 'baseline', 'revert', 'revert', 'revert', 'baseline', 'reach'])
  // Rule 9: tests fail without the change, and a test goes through a request to it. A test changed with it shows the
  // change, so nothing says none did.
  assert.deepEqual([helper.level?.current, helper.level?.rule, helper.extras.testChangedWithIt], ['safe', 9, true])
  assert.deepEqual(helper.findings, [])
  // Only the test that counts lookups failed with the change put back: the run says where.
  const reverted = helper.runs.find((run) => run.kind === 'revert' && run.tests.length === 1 && run.failed.length === 1)!
  assert.ok(reverted.failed_at!.some((at) => at.line >= 6 && at.line <= 10) && !reverted.failed_at!.some((at) => at.line >= 12), JSON.stringify(reverted.failed_at))

  assert.deepEqual(
    result.units.units.map((unit) => [unit.level, unit.title]),
    [
      ['mid', '`bin/production-errors` is new and nothing mapped it: it is read from its diff'],
      ['safe', '`linkUserTags`: a test goes through a request to it'],
    ],
  )
  assert.equal(result.units.units[1]!.where, 'Reached from showTopic (likely), through renderPost.', 'a path rule is not sure of a way in')
  assert.equal(result.units.attention.files_skipped, 1, 'the README is counted, not read')
  assert.match(result.story, /\*\*Proof:\*\* .*A life cycle test executes unit 2\. No test shows unit 1\./)
  assert.ok(result.progress.steps.every((step) => step.status === 'done' || step.status === 'skipped'))
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(kindOf?.('src/handlers/topics.js'), 'handler', 'the walk is told which path rule names an entry')
})

test('where a part runs from, its tests and its zone set no level: the same parts without them rate the same', async (t) => {
  const { repo, base, head, out } = mentionsProject(t)
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(mentionsScan()), entriesAbove: mentionsEntries, entryTests: mentionsEntryTests })
  const saved = JSON.parse(readFileSync(join(out, 'graph.json'), 'utf8')) as { nodes: ReviewNode[] }
  assert.ok(saved.nodes.some((node) => node.runs_from && node.tests && node.zone))
  const without = saved.nodes.map(({ runs_from: _from, tests: _tests, zone: _zone, ...node }) => ({ ...node, level: null }))
  const levels = (nodes: readonly ReviewNode[]) => nodes.map((node) => [node.id, node.level?.current, node.level?.rule])
  assert.deepEqual(levels(applyRiskEvents(without, []).nodes), levels(result.graph.nodes))
})

test('a whole review of the mentions change comes out rated, at its commit, and the ratings change no unit, story, level or answer', async (t) => {
  const { repo, base, head, out } = mentionsProject(t)
  // Each score under 10 comes with its path to 10 (spec 088), so a complete answer needs no second call.
  const score = (value: number, evidence: string, fact: string) => ({ score: value, evidence, facts: [fact], items: [{ at: 'n1', do: 'Add a request test that counts the lookups.', why: 'Proves the lookups stay bounded.', gain: 10 - value, effort: 'small', by: 'reviewer' }] })
  const needs = {
    kind: 'performance',
    missing: 'A request test that counts the lookups.',
    scores: {
      coverage: score(8, 'test/helpers/posts.test.js proves linkUserTags; the unmapped script remains unproven.', 'n1:proof'),
      proof: score(8, 'test/helpers/posts.test.js was added for this change and counts the lookups.', 'n1:proof'),
      safety: score(9, 'linkUserTags only reads users; nothing is written.', 'n1:risk'),
      visibility: score(5, 'No monitoring is known for this project.', 'monitoring'),
      rollback: score(9, 'A rollback undoes it; nothing is stored.', 'n1:undo'),
    },
  }
  const asks: string[] = []
  let latest: Progress | undefined
  const answering = (withNeeds: boolean): ModelRunner => async ({ pass, prompt }) => {
    if (pass !== 'review') return 'nothing'
    if (prompt.startsWith('Ratings still missing')) {
      assert.equal(latest?.steps.find((step) => step.status === 'running')?.id, 'confirm-ratings')
      assert.ok(latest && latest.percent < 100)
      const { try: attempt, of } = JSON.parse(prompt.split('\n')[1]!)
      assert.ok(latest.now.includes(`attempt ${attempt} of ${of}`), latest.now)
      asks.push(prompt)
    }
    return JSON.stringify({ events: [], claims: [], ...(withNeeds ? { needs } : {}) })
  }
  const review = (withNeeds: boolean, folder: string, more: { ratingTries?: number } = {}) =>
    reviewChange({ cwd: repo, base, head, out: folder, clock: steadyClock(), scan: scanning(mentionsScan()), entriesAbove: mentionsEntries, entryTests: mentionsEntryTests, model: answering(withNeeds), onProgress: (progress) => { latest = progress }, ...more })
  const rated = await review(true, out)
  assert.equal(asks.length, 0, 'a complete answer is never asked again')
  assert.equal(rated.progress.steps.at(-1)?.status, 'skipped')
  const plain = await review(false, `${out}-plain`)
  assert.equal(asks.length, 3, 'with no ratings the narrow call is made the default number of times, and no more')
  const once = await review(false, `${out}-once`, { ratingTries: 1 })
  assert.equal(asks.length, 4)
  assert.equal(once.notRated?.tries, 1)

  // No monitoring is known for this project, so the visibility the Reviewer gave is a guess: it is 3 by rule, and says so.
  const withoutPaths = (scores: Record<string, object>) => Object.fromEntries(Object.entries(scores).map(([name, { items: _items, ...kept }]: [string, { items?: unknown }]) => [name, kept]))
  const { decision, ...ratedWithoutDecision } = rated.needs!
  assert.deepEqual({ ...ratedWithoutDecision, scores: withoutPaths(rated.needs!.scores) }, { ...needs, scores: withoutPaths({ ...needs.scores, visibility: { score: 3, evidence: 'no monitoring is known for this project, so a regression would not show', byRule: true } }), head, by: 'change-review', monitoring: 'unknown' })
  assert.equal(decision?.policyVersion, 1)
  assert.equal(decision?.candidate.head, head)
  assert.equal(decision?.proof, 'missing')
  assert.equal(decision?.eligibility, 'held')
  // The paths to 10: the measured gaps' items by rule (the unproven script, no monitoring known), the Reviewer's elsewhere.
  assert.deepEqual(Object.entries(rated.needs!.scores).map(([name, kept]) => [name, kept.items?.map(({ at, gain, by }) => `${at} +${gain} ${by}`)]), [
    ['coverage', ['d1 +2 rule']],
    ['proof', ['n1 +2 reviewer']],
    ['safety', ['n1 +1 reviewer']],
    ['visibility', ['project +7 rule']],
    ['rollback', ['n1 +1 reviewer']],
  ])
  assert.equal(rated.notRated, undefined)
  assert.ok(rated.problems.includes('From the Reviewer: needs.scores.visibility: a visibility rating was given with no monitoring known, and was not kept'), rated.problems.join('\n'))
  const saved = JSON.parse(readFileSync(join(out, 'graph.json'), 'utf8')) as { needs?: unknown }
  assert.deepEqual(saved.needs, rated.needs)
  // An answer that never carries the ratings ends not rated, with the tries and why, in the result and in graph.json.
  assert.equal(plain.needs, undefined)
  assert.deepEqual(plain.notRated, { tries: 3, missing: ['kind', 'coverage', 'proof', 'safety', 'rollback'], why: 'after 3 tries the answer still lacked the kind, coverage, proof, safety and rollback: the answer was no JSON object with ratings' })
  assert.deepEqual((JSON.parse(readFileSync(join(`${out}-plain`, 'graph.json'), 'utf8')) as { notRated?: unknown }).notRated, plain.notRated)
  assert.deepEqual(rated.units, plain.units)
  assert.equal(rated.story, plain.story)
  assert.deepEqual(rated.answer, plain.answer)
  assert.deepEqual(rated.graph.nodes.map((node) => [node.id, node.level?.current, node.level?.rule]), plain.graph.nodes.map((node) => [node.id, node.level?.current, node.level?.rule]))
})

test('with no request test above it, the same helper is mid by rule 6 and says what no test does', async (t) => {
  const { repo, base, head, out } = mentionsProject(t)
  const none: EntriesSearch = async ({ starts }) => ({ entries: Object.fromEntries(starts.map((start) => [start.id, []])), notes: ['The search for entry points stopped: agentic-search is not installed.'] })
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(mentionsScan()), entriesAbove: none })
  const helper = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual([helper.facts.proof.value, helper.level?.current, helper.level?.rule], ['isolated', 'mid', 6])
  assert.equal(helper.facts.proof.evidence, 'test/helpers/posts.test.js fails when linkUserTags is put back to base; no life-cycle test was found to try.')
  assert.deepEqual(helper.findings.map((finding) => finding.rule), ['direct-tests-only'])
  assert.ok(result.problems.includes('Entry points: The search for entry points stopped: agentic-search is not installed.'), result.problems.join('\n'))
  assert.equal(result.units.units.find((unit) => unit.nodes.includes('n1'))!.title, '`linkUserTags`: tests that call it directly fail without the change')
  // A walk of an older shape says nothing of where it stopped: the pack looked one call out.
  assert.deepEqual(helper.runs_from, { found: 'none', hops: 1, why: 'Nothing within 1 call of it is where work enters.' })
})

test('a walk that stopped says so on the part, with how far it looked and where the way ended', async (t) => {
  const { repo, base, head, out } = mentionsProject(t)
  const failed: EntriesSearch = async ({ starts }) => ({ entries: { n1: [] }, notes: [], stops: Object.fromEntries(starts.map((start) => [start.id, { hops: 0, stopped: 'failed' as const, reason: 'agentic-search is not installed.' }])) })
  const helper = (await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(mentionsScan()), entriesAbove: failed })).graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual(helper.runs_from, { found: 'none', hops: 1, stopped: 'failed', why: 'Nothing within 1 call of it is where work enters, and the search further out failed: agentic-search is not installed.' })
  const ended: EntriesSearch = async () => ({ entries: { n1: [] }, notes: [], stops: { n1: { hops: 2, top: 'showTopic' } } })
  const dead = (await reviewChange({ cwd: repo, base, head, out: `${out}-2`, clock: steadyClock(), scan: scanning(mentionsScan()), entriesAbove: ended })).graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual(dead.runs_from, { found: 'none', hops: 2, top: 'showTopic', why: 'Nothing within 2 calls of it is where work enters: the way out stops at showTopic, and the scan found nothing that calls it.' })
})

test('a scan handed in brings no walk of its own, and a walk that throws is a note', async (t) => {
  const { repo, base, head, out } = mentionsProject(t)
  const plain = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(mentionsScan()) })
  assert.deepEqual(plain.graph.nodes.find((node) => node.id === 'n1')!.entries, [])
  assert.deepEqual(plain.graph.nodes.find((node) => node.id === 'n1')!.runs_from, {
    found: 'none',
    hops: 1,
    why: 'Nothing within 1 call of it is where work enters, and what calls its callers was not looked for.',
  })
  const failing: EntriesSearch = async () => {
    throw new Error('boom')
  }
  const result = await reviewChange({ cwd: repo, base, head, out: `${out}-2`, clock: steadyClock(), scan: scanning(mentionsScan()), entriesAbove: failing })
  assert.ok(result.problems.some((problem) => /The search for entry points failed: boom/.test(problem)), result.problems.join('\n'))
  assert.equal(result.graph.nodes.find((node) => node.id === 'n1')!.facts.proof.value, 'isolated')
})

/** A Reviewer that answers `answer` in its one call, and a checker that gives nothing to read. */
function answering(answer: Record<string, unknown>) {
  const calls = { review: 0, checker: 0, scout: 0, brief: 0 }
  const model: ModelRunner = async ({ pass }) => {
    calls[pass] += 1
    return pass === 'review' ? JSON.stringify(answer) : 'nothing'
  }
  return { model, calls }
}

test('the Reviewer reorganizes the map in its one answer: a part renamed, two units merged, a safe part taken out, a mid one kept', async (t) => {
  const { repo, base, head, out } = project(t)
  const experiment = {
    question: 'What total do the two amounts give?',
    choices: [
      { input: '1.25 and 1.25', before: '2.5', after: '3' },
      { input: '1 and 2', before: '3', after: '3' },
    ],
    why: 'The sum now rounds to the nearest whole number.',
    base: { path: 'src/total.js', line: 2 },
    head: { path: 'src/total.js', line: 2 },
  }
  const { model, calls } = answering({
    events: [],
    claims: [],
    words: { title: 'Round the total', experiment, units: { u1: { title: 'The total and its precision change together' } } },
    map: [
      { op: 'describe', node: 'n1', title: 'Rounded total', what: '`total` rounds every sum.' },
      { op: 'merge', units: ['u1', 'u2'] },
      { op: 'remove', node: 'n4', why: 'only a type changed, and the compiler checks it' },
      { op: 'remove', node: 'n1', why: 'it is small' },
    ],
  })
  const result = await reviewChange({ cwd: repo, base, head, out, model, clock: steadyClock(), ratingTries: 0, scan: scanning(scanOf()) })

  assert.deepEqual(calls, { review: 1, checker: 1, scout: 0, brief: 0 }, 'still one call to the Reviewer')
  assert.deepEqual(result.units.units.map((unit) => [unit.nodes, unit.grouping, unit.level]), [[['n2', 'n1'], 'regrouped', 'mid']])
  assert.deepEqual(levelsOf(result.units), { 'n2,n1': 'mid' }, 'the levels are the floors')
  const graph = JSON.parse(readFileSync(join(out, 'graph.json'), 'utf8')) as { nodes: { id: string; hidden?: string; told?: unknown }[] }
  assert.equal(graph.nodes.find((node) => node.id === 'n4')?.hidden, 'only a type changed, and the compiler checks it', 'the part taken out stays in the saved graph with the reason')
  assert.deepEqual(graph.nodes.find((node) => node.id === 'n1')?.told, { title: 'Rounded total', what: '`total` rounds every sum.' })
  assert.ok(result.problems.some((problem) => /From the Reviewer: map\[3\] removing n1 was refused: it is mid/.test(problem)), result.problems.join('\n'))
  assert.match(result.story, /The total and its precision change together/)
  assert.match(result.story, /- `total`: `total` rounds every sum\./)
  assert.doesNotMatch(result.story, /Money/, 'the part taken out is not in the story')
  const words = JSON.parse(readFileSync(join(out, 'story-words.json'), 'utf8'))
  assert.equal(words.units[result.units.units[0]!.id].title, 'The total and its precision change together')
  assert.deepEqual(words.experiment, experiment, 'the same review keeps its predicted comparison across regrouping')
})

test('the Reviewer reads each part\'s zone, and a zone it renames keeps its parts and their levels', async (t) => {
  const { repo, base, head, out } = project(t)
  let prompt = ''
  const model: ModelRunner = async ({ pass, prompt: sent }) => {
    if (pass !== 'review') return 'nothing'
    prompt = sent
    return JSON.stringify({ events: [], claims: [], map: [{ op: 'zone', zone: '-/src/src', name: 'Money sums' }] })
  }
  const plain = await reviewChange({ cwd: repo, base, head, out: `${out}-plain`, clock: steadyClock(), scan: scanning(scanOf()) })
  const result = await reviewChange({ cwd: repo, base, head, out, model, clock: steadyClock(), ratingTries: 0, scan: scanning(scanOf()) })
  const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)) as { zones: { id: string }[]; nodes: { id: string; zone?: string }[] }
  assert.ok(data.zones.some((zone) => zone.id === '-/src/src'))
  assert.equal(data.nodes.find((node) => node.id === 'n1')?.zone, '-/src/src')
  assert.deepEqual(result.graph.zones?.find((zone) => zone.id === '-/src/src'), { id: '-/src/src', layer: 'src', subject: 'src', label: 'Source', told: 'Money sums' })
  assert.deepEqual(levelsOf(result.units), levelsOf(plain.units))
  assert.deepEqual(result.units.units.map((unit) => unit.nodes), plain.units.units.map((unit) => unit.nodes))
})

test('an answer with an empty map gives the same review as one with none', async (t) => {
  const { repo, base, head, out } = project(t)
  const answer = { events: [], claims: [], words: { title: 'Round the total', units: { u2: { title: '`total` rounds every sum' } } } }
  const plain = await reviewChange({ cwd: repo, base, head, out, model: answering(answer).model, clock: steadyClock(), ratingTries: 0, scan: scanning(scanOf()) })
  const empty = await reviewChange({ cwd: repo, base, head, out: `${out}-empty`, model: answering({ ...answer, map: [] }).model, clock: steadyClock(), ratingTries: 0, scan: scanning(scanOf()) })
  assert.deepEqual(empty.units, plain.units)
  assert.equal(empty.story, plain.story)
  assert.deepEqual(empty.problems, plain.problems)
  assert.deepEqual(readFileSync(join(`${out}-empty`, 'story-words.json'), 'utf8'), readFileSync(join(out, 'story-words.json'), 'utf8'))
})

test('a name-only hit on a local DOM variable is not a removed-member break', async (t) => {
  const { repo, base, head, out } = repoOf(t,
    { 'src/panel.js': 'class Panel {\n  indicator = null\n}\n', 'src/local.js': 'const indicator = document.querySelector(".indicator")\nindicator.remove()\n' },
    { 'src/panel.js': 'class Panel {}\n' },
  )
  const scan = scanWith([], [{ symbol: 'Panel#indicator', path: 'src/panel.js', oldLine: 2, references: [{ path: 'src/local.js', line: 2, text: 'indicator.remove()', resolution: 'static_candidate' }] }])
  let references
  const model: ModelRunner = async ({ pass, prompt }) => {
    if (pass === 'review') references = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)).nodes.find((node: { id: string }) => node.id === 'x1').reference_sites
    return null
  }
  const result = await reviewChange({ cwd: repo, base, head, out, scan: scanning(scan), proof: noTestsRan, ratingTries: 0, model })
  assert.deepEqual(references, [{ path: 'src/local.js', line: 2, resolution: 'static_candidate', context: [{ line: 1, text: 'const indicator = document.querySelector(".indicator")' }, { line: 2, text: 'indicator.remove()' }, { line: 3, text: '' }] }])
  const removed = result.graph.nodes.find((node) => node.id === 'x1')!
  assert.equal(removed.level!.current, 'mid')
  assert.equal(removed.critical, false)
  assert.equal(removed.extras.unreferencedRemoval, undefined)
  assert.match(removed.questions[0]!.why, /binding|receiver/)
  assert.ok(removed.findings.some((finding) => finding.rule === 'unresolved-reference'))
})

test('a baseline recheck after mutating another part does not enter this part’s evidence', async (t) => {
  const { repo, base, head, out } = project(t)
  const result = await reviewChange({ cwd: repo, base, head, out, scan: scanning(scanOf()), proof: async (request) => {
    const file = request.candidates.n1![0]!.path
    const run = { command: 'test', kind: 'baseline' as const, tests: [file], failed: [], condition_state: 'default' as const, exit_code: 0, seconds: 1 }
    return { clean: true, nodes: {}, findings: [], runs: [run, { ...run, node: 'another-part' }] }
  } })
  assert.deepEqual(result.graph.nodes.find((node) => node.id === 'n1')!.runs.map((run) => run.node), [undefined])
})

test('runs the surviving test file at a candidate reference without crediting the removed member as proven', async (t) => {
  const testPath = 'test/menu.test.mjs'
  const { repo, base, head, out } = repoOf(t,
    { 'src/enemy.js': 'class Enemy { get actions() { return {} } }', [testPath]: "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('menu', () => { const actions = []; assert.equal(actions.length, 0) })\n" },
    { 'src/enemy.js': 'class Enemy {}' },
  )
  const scan = scanWith([], [{ symbol: 'Enemy.actions', path: 'src/enemy.js', oldLine: 1, references: [{ path: testPath, line: 3, text: 'const actions = []', resolution: 'static_candidate' }] }])
  const result = await reviewChange({ cwd: repo, base, head, out, scan: scanning(scan), runbook: { command: [proofNode()!, '--test'] } })
  const node = result.graph.nodes.find((part) => part.symbol === 'Enemy.actions')!
  assert.deepEqual(node.runs.map((run) => [run.kind, run.tests, run.exit_code]), [['baseline', [testPath], 0]])
  assert.equal(node.facts.proof.value, 'not-applicable')
  assert.equal(node.tests?.some((item) => item.shows === 'proves'), false)
})

test('the review input includes unchanged callee return contracts and changed parametrized tests missing from the scan', async (t) => {
  const board = ['export function move(unit) {', '  if (unit.blocked) return false', ...Array.from({ length: 80 }, (_, index) => `  // unchanged work ${index}`), '  if (!unit.ready) return Promise.reject(new Error("not ready"))', '  return Promise.resolve(true)', '}'].join('\n')
  const parameterized = "import { test, expect } from 'bun:test'\nimport { execute } from '../src/turn.js'\ntest.each([false, true])('keeps move result %s', (result) => {\n  expect(execute({}, { move: () => result })).toBe(result)\n})\n"
  const { repo, base, head, out } = repoOf(t,
    { 'src/turn.js': 'export function execute(unit, board) {\n  board.move(unit)\n  return true\n}\n', 'src/board.js': board },
    { 'src/turn.js': 'export function execute(unit, board) {\n  return board.move(unit)\n}\n', 'test/turn.test.js': parameterized },
  )
  const scan = scanWith([{ id: 'n1', symbol: 'execute', kind: 'function', path: 'src/turn.js', startLine: 1, endLine: 3, changedLines: [2], status: 'modified', tests: [] }])
  scan.nodes.board = { id: 'board', symbol: 'move', kind: 'function', path: 'src/board.js', startLine: 1, endLine: 85 }
  scan.edges.push({ from: 'n1', to: 'board', relationship: 'calls', resolution: 'exact', line: 2 })
  let data: any
  await reviewChange({ cwd: repo, base, head, out, scan: scanning(scan), proof: noTestsRan, ratingTries: 0, model: async ({ pass, prompt }) => {
    if (pass !== 'review') return null
    data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
    return '{}'
  } })
  const callee = data.context.find((entry: { symbol: string }) => entry.symbol === 'move')
  assert.equal(callee.direct, true)
  assert.ok(callee.code.some((line: { line: number; text: string }) => line.line === 2 && line.text.includes('return false')))
  assert.ok(callee.code.some((line: { line: number; text: string }) => line.line === 84 && line.text.includes('Promise.resolve(true)')))
  assert.ok(callee.code.some((line: { text: string }) => line.text.includes('Promise.reject')))
  assert.ok(callee.code.length <= 40)
  const changedTest = data.test_code.find((entry: { path: string }) => entry.path === 'test/turn.test.js')
  assert.ok(changedTest.code.some((line: { line: number; text: string }) => line.line === 3 && line.text.includes('test.each')))
  assert.ok(changedTest.code.some((line: { text: string }) => line.text.includes('toBe(result)')))
})

test('the Reviewer is sent every changed line: long new functions whole, removed code, and the lines no part holds', async (t) => {
  const long = (name: string) => [`export function ${name}(log) {`, ...Array.from({ length: 60 }, (_, index) => `  log('${name} ${index}')`), '}']
  const { repo, base, head, out, git } = repoOf(t,
    { 'src/cart.js': "import { tax } from './tax.js'\n\nexport function gone() {\n  return tax(1)\n}\n\nexport function kept() {\n  return 1\n}\n" },
    { 'src/cart.js': "import { vat } from './vat.js'\n\nexport function kept() {\n  return vat(1)\n}\n", 'src/steps.js': [`import { step } from './step.js'`, '', ...long('first'), '', ...long('second'), ''].join('\n') },
  )
  const scan = scanWith([
    { id: 'n1', symbol: 'kept', kind: 'function', path: 'src/cart.js', startLine: 3, endLine: 5, changedLines: [4], status: 'modified', tests: [] },
    { id: 'n2', symbol: 'gone', kind: 'function', path: 'src/cart.js', startLine: 3, endLine: 5, changedLines: [], removed: [{ oldStart: 3, lines: ['export function gone() {', '  return tax(1)', '}'] }], tests: [] },
    { id: 'n3', symbol: 'first', kind: 'function', path: 'src/steps.js', startLine: 3, endLine: 64, changedLines: Array.from({ length: 62 }, (_, index) => index + 3), status: 'added', tests: [] },
    { id: 'n4', symbol: 'second', kind: 'function', path: 'src/steps.js', startLine: 66, endLine: 127, changedLines: Array.from({ length: 62 }, (_, index) => index + 66), status: 'added', tests: [] },
  ])
  let data: any
  const result = await reviewChange({ cwd: repo, base, head, out, scan: scanning(scan), proof: noTestsRan, ratingTries: 0, model: async ({ pass, prompt }) => {
    if (pass !== 'review') return null
    data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
    return '{}'
  } })

  const codeOf = (id: string): string => data.nodes.find((node: { id: string }) => node.id === id).code
  const isChange = (line: string) => /^[+-]\s*\S/.test(line) && !/^(\+\+\+|---) /.test(line)
  const changed = git('diff', base, head).split('\n').filter(isChange)
  assert.equal(changed.length, 132)
  const sent = [...data.nodes.map((node: { code?: string }) => node.code ?? ''), ...data.other_code.map((other: { code: string }) => other.code)].join('\n').split('\n').filter(isChange)
  assert.deepEqual(changed.filter((line) => !sent.includes(line)), [])
  assert.match(codeOf('n2'), /^@@ -1,\d+ \+1,\d+ @@\n[^]*-export function gone\(\) \{\n-  return tax\(1\)\n-\}/, 'removed code is read at base')
  assert.ok(codeOf('n4').includes("+  log('second 59')") && !codeOf('n4').includes("log('first 0')"), 'each part has its own lines')
  assert.deepEqual(data.other_code.map((other: { path: string }) => other.path), ['src/cart.js', 'src/steps.js'])
  assert.deepEqual([data.cut, result.problems.filter((problem) => problem.startsWith('Left out of what the Reviewer read'))], [[], []])
})

test('a rejected high claim cannot survive in the narrative or depress numerical safety', async (t) => {
  const { repo, base, head, out } = project(t)
  const result = await reviewChange({ cwd: repo, base, head, out, scan: scanning(scanOf()), proof: noTestsRan, ratingTries: 0, model: async ({ pass }) => pass === 'review' ? JSON.stringify({
    events: [{ node: 'n1', level: 'high', critical: true, direction: 'up', aspect: 'failure', origin: 'unknown', evidence: 'total() crashes every checkout because callers omit both arguments.' }],
    words: { title: 'total() crashes every checkout', answer: 'Risky to deploy: total() crashes every checkout.', units: { u1: { title: 'total() crashes every checkout' } } },
    map: [{ op: 'describe', node: 'n1', title: 'total() crashes every checkout' }],
    needs: { kind: 'bug-fix', missing: 'Stop total() crashing every checkout.', scores: { safety: { score: 6, evidence: 'total() crashes every checkout.', facts: ['n1:risk'] } } },
  }) : null })
  assert.equal(result.rejected.length, 1)
  assert.doesNotMatch(result.story, /total\(\) crashes/)
  assert.equal(result.needs?.scores.safety, undefined)
  assert.equal(result.needs?.missing, undefined)
  assert.ok(result.notRated?.missing.includes('safety'))
})

test('tests that passed in CI at this commit stand in for a proof no local test could give only with strict per-file job receipts: ci-passed, worth a look, never safe', async (t) => {
  const { repo, base, head, out } = project(t)
  const aggregateOnly: HostedChecks = { status: 'available', headSha: head, checks: [{ name: 'Required CI', status: 'completed', conclusion: 'success', headSha: head }], truncated: false }
  const strictPassed: HostedChecks = {
    status: 'available',
    headSha: head,
    checks: [{ name: 'Required CI', status: 'completed', conclusion: 'success', headSha: head }],
    truncated: false,
    ci: [{ name: 'Required CI', url: CI_JOB_PAGE, conclusion: 'success', files: [{ path: 'test/total.test.js', outcome: 'passed' }], wholeSuites: [], merge: false, checkedOut: head }],
  }
  const review = (folder: string, hostedChecks: HostedChecks) => reviewChange({ cwd: repo, base, head, out: folder, clock: steadyClock(), scan: scanning(scanOf()), proof: noTestsRan, hostedChecks })
  const aggregate = await review(`${out}-aggregate`, aggregateOnly)
  assert.equal(aggregate.graph.nodes.find((node) => node.id === 'n1')!.facts.proof.value, 'unknown', 'aggregate green check without strict job receipts never grants ci-passed')

  const result = await review(out, strictPassed)
  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.equal(total.facts.proof.value, 'ci-passed')
  assert.match(total.facts.proof.evidence, /^Its tests passed in CI at this commit: test\/total\.test\.js \(Required CI\); Hobkin did not run them\./)
  assert.deepEqual([total.level?.current, total.level?.rule, total.findings], ['mid', 5, []])
  assert.equal(result.graph.nodes.find((node) => node.id === 'n2')!.facts.proof.value, 'not-applicable', 'a constant is decided by what it does, not by tests')
  assert.match(result.story, /Tests passed in CI at this commit for unit \d; Hobkin did not run them\./)
  const pending = await review(`${out}-pending`, { ...strictPassed, checks: [{ ...strictPassed.checks[0]!, status: 'in_progress', conclusion: null }] })
  assert.equal(pending.graph.nodes.find((node) => node.id === 'n1')!.facts.proof.value, 'unknown', 'CI still running is no pass')
})

const CI_JOB_PAGE = 'https://github.com/acme/shop/actions/runs/7/job/9'
/** Hosted checks whose one job, `test`, ran test/total.test.js and printed that it passed, ended as given. */
const jobRanTotal = (at: string, conclusion: string | null): HostedChecks => ({
  status: 'available',
  headSha: at,
  truncated: false,
  checks: [{ name: 'test', status: conclusion === null ? 'in_progress' : 'completed', conclusion, headSha: at }],
  ci: [{ name: 'test', url: CI_JOB_PAGE, conclusion, files: [{ path: 'test/total.test.js', outcome: 'passed' }], wholeSuites: [], merge: false, checkedOut: at }],
})

test('a review that checks once does not run at head the test file CI passed at this commit, says where it passed, and rates the change as when it runs every test', async (t) => {
  const { repo, base, head, out } = project(t)
  const review = (folder: string, more: Partial<ReviewChangeOptions>) => reviewChange({ cwd: repo, base, head, out: folder, clock: steadyClock(), scan: scanning(scanOf()), hostedChecks: jobRanTotal(head, 'success'), ...more })
  const told = (graph: Graph) => (graph.runs ?? []).map((run) => [run.kind, run.node ?? '', run.tests.join(' ')])
  const totalOf = (graph: Graph) => graph.nodes.find((node) => node.id === 'n1')!

  const once = await review(out, { checks: 'once' })
  assert.deepEqual(told(once.graph).filter(([kind, node]) => kind === 'baseline' && !node), [], 'the file CI passed is not run at head')
  assert.ok(told(once.graph).some(([kind, node, tests]) => kind === 'revert' && node === 'n1' && tests === 'test/total.test.js'), 'total is still put back under its test')
  // Where it passed is kept and said: on the graph, on the part's test, and in the story.
  assert.deepEqual([once.graph.checks, once.graph.passed_in_ci], ['once', [{ path: 'test/total.test.js', job: 'test', url: CI_JOB_PAGE }]])
  assert.deepEqual(totalOf(once.graph).tests?.find((test) => test.path === 'test/total.test.js' && !test.symbol)?.ci, { outcome: 'passed', job: 'test', url: CI_JOB_PAGE })
  assert.ok(once.story.includes(CI_JOB_PAGE), 'the story names the job that passed it')
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'graph.json'), 'utf8')).passed_in_ci, once.graph.passed_in_ci, 'graph.json keeps it')
  assert.equal(assessTestEvidence(once.graph).why, null, 'a file left to CI is not a test that did not run')

  // Every check run again: the same CI changes nothing, and the same part is proven and rated the same.
  const again = await review(`${out}-again`, {})
  assert.deepEqual(told(again.graph).filter(([kind, node]) => kind === 'baseline' && !node), [['baseline', '', 'test/total.test.js']])
  assert.deepEqual([again.graph.checks, again.graph.passed_in_ci], [undefined, undefined])
  assert.deepEqual([totalOf(once.graph).facts.proof, totalOf(once.graph).level], [totalOf(again.graph).facts.proof, totalOf(again.graph).level])
  assert.deepEqual(levelsOf(once.units), levelsOf(again.units))
})

test('a review that checks once asks the proof to leave to CI only what a job that ended in success passed at exactly this commit', async (t) => {
  const { repo, base, head, out } = project(t)
  const asked: ProofRequest[] = []
  const proof = async (request: ProofRequest): Promise<ProofResult> => (asked.push(request), { nodes: {}, runs: [], findings: [], clean: true })
  const review = (folder: string, more: Partial<ReviewChangeOptions>) => reviewChange({ cwd: repo, base, head, out: `${out}-${folder}`, clock: steadyClock(), scan: scanning(scanOf()), proof, ...more })

  await review('passed', { checks: 'once', hostedChecks: jobRanTotal(head, 'success') })
  await review('cancelled', { checks: 'once', hostedChecks: jobRanTotal(head, 'cancelled') })
  await review('running', { checks: 'once', hostedChecks: jobRanTotal(head, null) })
  await review('elsewhere', { checks: 'once', hostedChecks: jobRanTotal(base, 'success') })
  await review('unread', { checks: 'once' })
  await review('again', { hostedChecks: jobRanTotal(head, 'success') })

  assert.deepEqual(asked.map((request) => [request.checks, request.ciPassed?.map((receipt) => receipt.path)]), [
    ['once', ['test/total.test.js']],
    ['once', []],
    ['once', []],
    ['once', []],
    ['once', []],
    [undefined, undefined],
  ])
})

test('a review whose checks are hosted runs no test: CI answers for the part whose test it passed, and what it did not answer stays unknown and is said', async (t) => {
  const { repo, base, head, out } = project(t)
  const review = (folder: string, hostedChecks: HostedChecks) => reviewChange({ cwd: repo, base, head, out: folder, clock: steadyClock(), scan: scanning(scanOf()), checks: 'hosted', hostedChecks })
  const totalOf = (graph: Graph) => graph.nodes.find((node) => node.id === 'n1')!

  const answered = await review(out, jobRanTotal(head, 'success'))
  assert.deepEqual([answered.graph.runs, answered.graph.not_run, answered.graph.checks], [[], undefined, 'hosted'])
  assert.equal(totalOf(answered.graph).facts.proof.value, 'ci-passed', 'never more than what CI can say')
  assert.deepEqual(answered.graph.passed_in_ci, [{ path: 'test/total.test.js', job: 'test', url: CI_JOB_PAGE }])
  assert.equal(assessTestEvidence(answered.graph).why, null)

  // CI still running answered nothing: the part stays unknown, its test is said not to have run, and the review says why.
  const waiting = await review(`${out}-waiting`, jobRanTotal(head, null))
  assert.deepEqual([waiting.graph.runs, waiting.graph.passed_in_ci], [[], undefined])
  assert.equal(totalOf(waiting.graph).facts.proof.value, 'unknown')
  assert.deepEqual(waiting.graph.not_run?.map((entry) => entry.path), ['test/total.test.js'])
  const said = assessTestEvidence(waiting.graph).why
  assert.ok(said && said === totalOf(waiting.graph).facts.proof.evidence, 'the review gives no verdict, and says why no test ran')
  assert.ok(waiting.problems.some((problem) => problem.startsWith('Tests did not run: ')))
})

test('the Reviewer receives actual caller arguments and only exact-head hosted checks', async (t) => {
  const { repo, base, head, out } = project(t)
  const scan = scanOf()
  scan.anchors[0]!.callSites = [{ id: 'checkout', symbol: 'checkout', path: 'src/checkout.js', line: 4, text: 'total(1.2, 1.4)', resolution: 'exact', guards: [] }]
  for (const checkHead of [head, base]) {
    let data: any
    const model: ModelRunner = async ({ pass, prompt }) => {
      if (pass !== 'review') return null
      data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
      return '{}'
    }
    const result = await reviewChange({ cwd: repo, base, head, out: `${out}-${checkHead}`, scan: scanning(scan), proof: noTestsRan, model, ratingTries: 0,
      hostedChecks: { status: 'available', headSha: head, checks: [{ name: 'suite', status: 'completed', conclusion: 'success', headSha: checkHead }], truncated: false },
    })
    assert.equal(data.nodes.find((node: { id: string }) => node.id === 'n1').call_sites[0].text, 'total(1.2, 1.4)')
    assert.equal(data.hosted_checks.status, checkHead === head ? 'available' : 'unknown')
    assert.equal(data.hosted_checks.checks.length, checkHead === head ? 1 : 0)
    assert.deepEqual(result.graph.hostedChecks, data.hosted_checks)
    assert.deepEqual(JSON.parse(readFileSync(join(`${out}-${checkHead}`, 'graph.json'), 'utf8')).hostedChecks, data.hosted_checks)
    assert.ok(data.rating_evidence['n1:proof'])
    const excerpts = data.nodes.find((node: { id: string }) => node.id === 'n1').source_excerpts
    assert.equal(excerpts.base.line, 1)
    assert.match(excerpts.base.text, /return a \+ b/)
    assert.match(excerpts.head.text, /return Math.round\(a \+ b\)/)
  }
  const noModel = await reviewChange({ cwd: repo, base, head, out: `${out}-no-model`, scan: scanning(scan), proof: noTestsRan, hostedChecks: { status: 'unknown', headSha: head, checks: [], truncated: false, reason: 'Checks unavailable.' } })
  assert.equal(noModel.graph.hostedChecks!.status, 'unknown')
})

const SALE_SPEC = '_specs/tla/sale/Sale.tla'
const SALE_CFG = '_specs/tla/sale/Sale.cfg'

/** A sale that stops selling past the stock, with a TLA+ model of it and its config added beside it. */
function modeledSale(t: TestContext) {
  return repoOf(
    t,
    { 'src/sale.js': 'export function sell(stock, count) {\n  return stock - count\n}\n' },
    {
      'src/sale.js': 'export function sell(stock, count) {\n  return count > stock ? stock : stock - count\n}\n',
      [SALE_SPEC]: "---- MODULE Sale ----\n\\* models: src/sale.js\nVARIABLE stock\nInit == stock = 3\nSell == stock > 0 /\\ stock' = stock - 1\nStockInBounds == stock >= 0\n====\n",
      [SALE_CFG]: 'INIT Init\nNEXT Sell\nINVARIANT StockInBounds\n',
    },
  )
}

const saleScan = (): Scan => ({
  ...scanWith([{ id: 'n1', symbol: 'sell', kind: 'function', path: 'src/sale.js', startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [] }]),
  files: [{ path: 'src/sale.js', kind: 'code', status: 'modified', language: 'javascript' }, { path: SALE_SPEC, kind: 'code', status: 'added' }, { path: SALE_CFG, kind: 'code', status: 'added' }],
})

/** What Hobkin's TLC run of the sale model at the head said. */
const saleCheck = (more: Partial<ModelCheck> = {}): ModelCheck => ({
  spec: SALE_SPEC,
  run: '20261121-060242-sale-3w0w',
  result: 'holds',
  states: 15,
  rules: [{ name: 'StockInBounds', kind: 'invariant', held: true, words: 'Stock never goes below zero.' }],
  unfired: [],
  models: ['src/sale.js'],
  ...more,
})

/** No test could run, as when a test command cannot start in the review tree. */
const noTestsRan = async (): Promise<ProofResult> => ({ nodes: {}, runs: [], findings: [], clean: true })

test('a TLA+ model TLC checked at the head is evidence the Reviewer is given: its lines are shown holding, and the code it models keeps its level', async (t) => {
  const { repo, base, head, out } = modeledSale(t)
  const { model, shown } = watchingModel()
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(saleScan()), proof: noTestsRan, model, modelChecks: [saleCheck()] })

  assert.ok(shown[0]?.includes('"model_checks":[{"spec":"_specs/tla/sale/Sale.tla","run":"20261121-060242-sale-3w0w","result":"holds","states":15'), 'the Reviewer is given the check')
  for (const path of [SALE_SPEC, SALE_CFG]) {
    const { part, unit } = readFromDiff(result, path)
    assert.deepEqual([part?.level?.current, part?.level?.rule, part?.level?.why[0]], ['safe', 2, 'TLC checked Sale.tla at this commit: it holds in 15 states, and StockInBounds holds.'], path)
    assert.equal(unit?.level, 'safe', path)
  }
  assert.match(readFromDiff(result, SALE_SPEC).unit?.title ?? '', /TLC checked it at this commit, and it holds/)
  // A model is not a test of the code: what it models stays where the rules put it, and its reason says what the model shows.
  const sell = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual([sell.level?.current, sell.level?.rule], ['mid', 5])
  assert.equal(
    sell.level?.why[0],
    'No test that ran shows these lines work. Sale.tla models this file and holds in 15 states at this commit: that shows its rules keep in the model, not that these lines work, and it lowers no break found in them.',
  )
  assert.equal(result.answer.deploy, 'safe')
})

for (const origin of ['pre-existing', 'introduced', 'worsened'] as const) {
  test(`Review steps distinguish ${origin} consumer failure`, async (t) => {
    const { repo, base, head, out } = repoOf(t,
      { 'src/sale.js': 'export function sell(stock, count) {\n  return stock - count\n}\n', 'src/consumer.js': "import { sell } from './sale.js'\nexport const backorder = -sell(3, 4)\n" },
      { 'src/sale.js': 'export function sell(stock, count) {\n  return count > stock ? stock : stock - count\n}\n' },
    )
    const scan = saleScan()
    scan.anchors[0]!.callSites = [{ id: 'consumer', symbol: 'backorder', path: 'src/consumer.js', line: 2, text: 'sell(3, 4)', resolution: 'exact', guards: [] }]
    scan.nodes.consumer = { id: 'consumer', symbol: 'backorder', path: 'src/consumer.js', kind: 'constant', startLine: 2, endLine: 2 }
    const historical = origin === 'pre-existing'
    const title = historical ? 'Validation exposes an old stock failure' : 'The stock consumer now fails'
    const explanation = historical
      ? 'The same stock input fails before and after; new validation exposes it without changing a required consumer.'
      : 'The same stock input passed before; the changed stock consumer now rejects it.'
    const model: ModelRunner = async ({ pass, prompt }) => {
      if (pass !== 'review') return null
      const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
      const unit = data.units.find((unit: { nodes: string[] }) => unit.nodes.includes('n1'))
      return JSON.stringify({
        events: [{ node: 'n1', level: 'high', critical: true, origin, comparison: explanation, direction: 'up', aspect: 'failure', evidence: 'The stock consumer computes a backorder of -3 instead of 1 for four units against three in stock.', grounding: { kind: 'code-path', trigger: 'the consumer requests four units against three in stock', trace: [
          { role: 'consumer', path: 'src/consumer.js', line: 2, side: 'head', quote: 'export const backorder = -sell(3, 4)' },
          { role: 'change', path: 'src/sale.js', line: 2, side: 'base', quote: 'return stock - count' },
          { role: 'change', path: 'src/sale.js', line: 2, side: 'head', quote: 'return count > stock ? stock : stock - count' },
        ] } }],
        words: { units: { [unit.id]: { title, what: explanation } } },
      })
    }
    const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), proof: noTestsRan, model, ratingTries: 0 })
    const part = result.graph.nodes.find((node) => node.id === 'n1')!
    const unit = result.units.units.find((unit) => unit.nodes.includes('n1'))!
    assert.equal(part.level?.current, historical ? 'mid' : 'high')
    assert.equal(part.critical, !historical)
    assert.equal(unit.level, historical ? 'mid' : 'high')
    assert.equal(result.answer.deploy, historical ? 'safe' : 'risky')
    assert.ok(result.story.includes(title))
    assert.ok(result.story.includes(explanation))
    assert.ok(part.findings.some((finding) => historical ? finding.text.includes('Pre-existing; nonblocking') : finding.text.includes('stock consumer')))
  })
}

test('a head-only TLC failure stays visible without claiming the diff caused it', async (t) => {
  const { repo, base, head, out } = modeledSale(t)
  const broke = saleCheck({ result: 'violated', broken: 'StockInBounds', steps: 4, rules: [{ name: 'StockInBounds', kind: 'invariant', held: false }] })
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(saleScan()), proof: noTestsRan, modelChecks: [broke] })

  const { part } = readFromDiff(result, SALE_SPEC)
  assert.equal(part?.level?.current, 'mid')
  assert.equal(part?.critical, false)
  assert.match(part?.level?.why.join(' ') ?? '', /StockInBounds breaks in 4 steps.*merge impact is unknown/)
  assert.equal(result.answer.deploy, 'safe')
  const sell = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.deepEqual(
    [sell.level?.current, sell.findings.find((finding) => finding.rule === 'model-violated')?.text],
    ['mid', 'Sale.tla models this file, and TLC found StockInBounds broken in 4 steps at this commit: merge impact is unknown without a base comparison and the consuming path.'],
  )
})

test('a change of documents only: the Reviewer is told both files and what changed in them, and nothing runs differently', async (t) => {
  const { repo, base, head, out } = repoOf(
    t,
    { 'package.json': PACKAGE, 'src/total.js': 'export const total = 1\n', 'PLAN.md': 'plan one\n', 'docs/client-api-v1.md': '# API\nold line\n' },
    { 'PLAN.md': 'plan two\n', 'docs/client-api-v1.md': '# API\nnew line about the client contract\n' },
  )
  const prompts: string[] = []
  const model: ModelRunner = async ({ prompt }) => {
    prompts.push(prompt)
    return JSON.stringify({ events: [], words: {}, claims: [] })
  }
  await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scanWith([])), model })
  const asked = JSON.parse(prompts[0]!.slice(prompts[0]!.indexOf('\n') + 1)) as { files: { path: string; status: string }[]; skipped_diffs: { path: string; diff: string }[]; change: { only_unread: boolean } }
  assert.deepEqual(asked.files.map((file) => [file.path, file.status]), [['PLAN.md', 'modified'], ['docs/client-api-v1.md', 'modified']])
  assert.deepEqual(asked.skipped_diffs.map((entry) => entry.path), ['PLAN.md', 'docs/client-api-v1.md'])
  assert.match(asked.skipped_diffs[1]!.diff, /new line about the client contract/)
  assert.equal(asked.change.only_unread, true)
})

test('a change of code and a document scans the code as before, names the document, and a document code reads is not unread', async (t) => {
  const { repo, base, head, out } = repoOf(
    t,
    { 'package.json': PACKAGE, 'src/total.js': 'export function total(a, b) {\n  return a + b\n}\nexport const note = () => readFileSync("NOTES.md")\n', 'NOTES.md': 'one\n' },
    { 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\nexport const note = () => readFileSync("NOTES.md")\n', 'NOTES.md': 'two\n' },
  )
  const prompts: string[] = []
  const model: ModelRunner = async ({ prompt }) => {
    prompts.push(prompt)
    return JSON.stringify({ events: [], words: {}, claims: [] })
  }
  const scan = scanWith([{ id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [] }])
  await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), model })
  const asked = JSON.parse(prompts[0]!.slice(prompts[0]!.indexOf('\n') + 1)) as { files: { path: string }[]; nodes: { id: string }[]; skipped_diffs?: unknown; change: { only_unread?: boolean } }
  assert.deepEqual(asked.files.map((file) => file.path).sort(), ['NOTES.md', 'src/total.js'])
  assert.deepEqual(asked.nodes.map((node) => node.id), ['n1'])
  assert.equal(asked.skipped_diffs, undefined)
  assert.ok(!asked.change.only_unread)
})

test('a large change is read by one scout per area side by side before the Reviewer, which reads their answers; a failed scout’s area is said as not read', async (t) => {
  // Three changed functions in three folders and sixty pages of docs: 63 files, over the graph's limit of 60.
  const run = (body: string) => `export function run(amount) {\n  return ${body}\n}\n`
  const pages = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`docs/page_${index + 1}.md`, `Page ${index + 1}.\n`]))
  const paths = ['src/billing/charge.js', 'src/orders/total.js', 'lib/money.js']
  const { repo, base, head, out } = repoOf(t, { 'package.json': PACKAGE, ...Object.fromEntries(paths.map((path) => [path, run('amount')])) }, { ...pages, [paths[0]!]: run('amount * 2'), [paths[1]!]: run('amount + 1'), [paths[2]!]: run('Math.round(amount)') })
  const scan = scanWith(paths.map((path, index) => ({ id: `n${index + 1}`, symbol: 'run', kind: 'function', path, startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [] })))
  const calls: { pass: string; cwd?: string; reads?: number }[] = []
  let [running, most] = [0, 0]
  let reviewed: { scouts: { area: string; not_read?: string; breaks?: { at: string; code?: { line: number; text: string }[] }[] }[] } | undefined
  const model: ModelRunner = async ({ pass, prompt, cwd, reads }) => {
    calls.push({ pass, cwd, reads })
    if (pass === 'review') reviewed ??= JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
    if (pass !== 'scout') return null
    running += 1
    most = Math.max(most, running)
    await new Promise((resolve) => setTimeout(resolve, 5))
    running -= 1
    if (prompt.includes('"area":"Library"')) throw new Error('The model gave no answer within 10 minutes, so it was stopped.')
    const breaks = prompt.includes('"area":"Billing"') ? [{ at: 'src/billing/charge.js:2', what: 'Every charge is doubled.', evidence: '`run` returns `amount * 2` for every caller.' }] : []
    return JSON.stringify({ does: 'Works out an amount.', breaks, safe: [], unsettled: [] })
  }
  const result = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), proof: noTestsRan, ratingTries: 0, model })

  const scouts = calls.filter((call) => call.pass === 'scout')
  assert.equal(scouts.length, 3, 'one scout per area')
  assert.equal(most, 3, 'the scouts read side by side')
  assert.ok(scouts.every((call) => call.cwd === repo && call.reads === 12), "each reads the review's checkout, with twelve reads")
  assert.ok(calls.findIndex((call) => call.pass === 'review') > calls.findLastIndex((call) => call.pass === 'scout'), 'before the Reviewer')
  assert.deepEqual(reviewed!.scouts.map((scout) => [scout.area, scout.not_read ?? null]), [['Billing', null], ['Library', 'The model gave no answer within 10 minutes, so it was stopped.'], ['Orders', null]])
  assert.deepEqual(reviewed!.scouts[0]!.breaks![0]!.code!.find((line) => line.line === 2), { line: 2, text: '  return amount * 2' })
  assert.ok(result.problems.includes('Scouts could not read 1 of the 3 areas of this large change, so it is not read, not safe: Library (The model gave no answer within 10 minutes, so it was stopped).'))
  assert.equal((JSON.parse(readFileSync(join(out, 'scouts.json'), 'utf8')) as unknown[]).length, 3)

  // A small change is read as before: no scout is asked.
  const small = project(t)
  const passes: string[] = []
  await reviewChange({ cwd: small.repo, base: small.base, head: small.head, out: small.out, clock: steadyClock(), scan: scanning(scanOf()), proof: noTestsRan, ratingTries: 0, model: async ({ pass }) => {
    passes.push(pass)
    return null
  } })
  assert.ok(passes.includes('review') && !passes.includes('scout'))
})

test('with no model for scouts a large change is read by the Reviewer alone, and the log says so', async (t) => {
  const pages = Object.fromEntries(Array.from({ length: 61 }, (_, index) => [`docs/page_${index + 1}.md`, `Page ${index + 1}.\n`]))
  const { repo, base, head, out } = repoOf(t, { 'package.json': PACKAGE, 'src/total.js': 'export function total(a, b) {\n  return a + b\n}\n' }, { ...pages, 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n' })
  const scan = scanWith([{ id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3, changedLines: [2], language: 'javascript', status: 'modified', tests: [] }])
  const said: string[] = []
  let reviewed: { scouts?: unknown } | undefined
  await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), proof: noTestsRan, ratingTries: 0, onProgress: (progress) => void said.push(progress.now), model: async ({ pass, prompt }) => {
    if (pass === 'review') reviewed ??= JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
    return null
  } })
  assert.ok(said.includes('risk-model: no model could be asked to scout this large change, so the Reviewer reads it alone'))
  assert.equal(reviewed!.scouts, undefined)
  assert.equal(existsSync(join(out, 'scouts.json')), false)
})

test('a repository with no local test runner falls back to hosted CI checks when complete CI passed at head', async (t) => {
  const { repo, base, head, out } = repoOf(
    t,
    { 'Cargo.toml': '[package]\nname = "api"\n', 'src/total.js': 'export function total(a, b) {\n  return a + b\n}\n', 'test/total.test.js': 'export {}\n' },
    { 'src/total.js': 'export function total(a, b) {\n  return Math.round(a + b)\n}\n' },
  )
  const scan = scanOf()

  const passed = await reviewChange({ cwd: repo, base, head, out, clock: steadyClock(), scan: scanning(scan), hostedChecks: jobRanTotal(head, 'success') })
  assert.equal(passed.graph.checks, 'hosted')
  assert.equal(passed.graph.nodes.find((node) => node.id === 'n1')!.facts.proof.value, 'ci-passed')
  assert.equal(assessTestEvidence(passed.graph).why, null)

  // Pending or missing hosted CI still refuses without a local runbook.
  const pending = await reviewChange({ cwd: repo, base, head, out: `${out}-pending`, clock: steadyClock(), scan: scanning(scan), hostedChecks: jobRanTotal(head, null) })
  assert.equal(pending.graph.checks, undefined)
  assert.match(assessTestEvidence(pending.graph).why ?? '', /no way to run this repository's tests was found/)
})
