import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { evaluateProofDecision } from '../src/decision.ts'
import { applyCiPassed } from '../src/hosted-checks.ts'
import { needsFacts, reapplyNeedsCaps } from '../src/needs.ts'
import { reviewChange, type ReviewChangeOptions } from '../src/pipeline.ts'
import { runProof } from '../src/proof.ts'
import type { HostedChecks, ModelRunner, Scan } from '../src/types.ts'

const CI_URL = 'https://github.com/acme/shop/actions/runs/42/job/7'
const OTHER_SHA = 'e'.repeat(40)

function writeFiles(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

function gitIn(cwd: string) {
  return (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function steadyClock() {
  let at = Date.parse('2026-12-01T10:00:00.000Z')
  return () => new Date((at += 1000))
}

/**
 * Creates a real git repo for the A1 regression (`total([])` returns `0` vs throws `TypeError`).
 * Uses `bun test` so tests run directly under Bun with zero external dependencies.
 */
function a1Repo(
  t: TestContext,
  {
    baseTotal,
    headTotal,
    headTest,
    extraHeadFiles = {},
  }: { baseTotal: string; headTotal: string; headTest: string; extraHeadFiles?: Record<string, string> },
) {
  const dir = mkdtempSync(join(tmpdir(), 'change-review-a1-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  const out = join(dir, 'out')
  mkdirSync(repo, { recursive: true })
  const git = gitIn(repo)
  git('init', '--quiet', '--initial-branch=main')
  writeFiles(repo, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'bun test' } }),
    'src/total.js': baseTotal,
    'test/total.test.js': [
      "import assert from 'node:assert/strict'",
      "import { test } from 'bun:test'",
      "import { total } from '../src/total.js'",
      "test('single item', () => { assert.equal(total([1]), 1) })",
      '',
    ].join('\n'),
  })
  git('add', '-A')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'Base')
  const base = git('rev-parse', 'HEAD')
  writeFiles(repo, {
    'src/total.js': headTotal,
    'test/total.test.js': headTest,
    ...extraHeadFiles,
  })
  git('add', '-A')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'Change total')
  const head = git('rev-parse', 'HEAD')
  return { dir, repo, out, base, head }
}

const a1Scan = (): Scan => ({
  anchors: [
    {
      id: 'n1',
      symbol: 'total',
      kind: 'function',
      path: 'src/total.js',
      startLine: 1,
      endLine: 3,
      changedLines: [2],
      status: 'modified',
      tests: [{ id: 't1', symbol: 'single item', path: 'test/total.test.js', line: 4 }],
    },
  ],
  nodes: {
    n1: { id: 'n1', symbol: 'total', kind: 'function', path: 'src/total.js', startLine: 1, endLine: 3 },
  },
  edges: [],
  dangling: [],
  tests: [{ path: 'test/total.test.js', entries: [{ symbol: 'single item', startLine: 4, endLine: 4 }] }],
  files: [
    { path: 'src/total.js', kind: 'code', status: 'modified', language: 'javascript' },
    { path: 'test/total.test.js', kind: 'test', status: 'modified', language: 'javascript' },
  ],
  coverage: { truncated: false, truncatedBy: '', skippedAnchors: 0, unresolved: 0, notes: [] },
})

const scanning = (scan: Scan): NonNullable<ReviewChangeOptions['scan']> => async () => ({ ok: true, scan })

/** Optimistic Reviewer model returning high scores (9/9/9/8/9 -> 8.8 uncapped) to prove caps and ProofDecision cannot be bypassed. */
const optimisticModel: ModelRunner = async ({ pass }) => {
  if (pass === 'checker') return JSON.stringify({ units: [{ id: 'u1', agree: 'yes', understood: 'yes', context: 'about right' }], needs: [] })
  if (pass !== 'review') return null
  return JSON.stringify({
    events: [],
    needs: {
      kind: 'bug-fix',
      scores: {
        coverage: { score: 8, evidence: 'total test covers the happy path.', facts: ['n1:proof'] },
        proof: { score: 9, evidence: 'test/total.test.js was updated.', facts: ['n1:proof'] },
        safety: { score: 9, evidence: 'Small arithmetic helper with rollback.', facts: ['n1:risk'] },
        visibility: { score: 8, evidence: 'Sentry captures errors.', facts: ['monitoring'] },
        rollback: { score: 9, evidence: 'Revert commit cleanly.', facts: ['n1:undo'] },
      },
    },
  })
}

const strictCiPass = (head: string, file = 'test/total.test.js'): HostedChecks => ({
  status: 'available',
  headSha: head,
  truncated: false,
  checks: [{ name: 'test', status: 'completed', conclusion: 'success', headSha: head }],
  ci: [{ name: 'test', url: CI_URL, conclusion: 'success', files: [{ path: file, outcome: 'passed' }], wholeSuites: [], merge: false, checkedOut: head }],
})

const BASE_GOOD = 'export function total(items) {\n  return items.reduce((sum, n) => sum + n, 0)\n}\n'
const HEAD_BUGGY = 'export function total(items) {\n  return items.reduce((sum, n) => sum + n)\n}\n'
const HAPPY_ONLY_TEST = [
  "import assert from 'node:assert/strict'",
  "import { test } from 'bun:test'",
  "import { total } from '../src/total.js'",
  "test('single item', () => { assert.equal(total([1]), 1) })",
  "test('two items', () => { assert.equal(total([1, 2]), 3) })",
  '',
].join('\n')

test('A1.1 hosted mode + green CI file pass for total([1]) === 1 only -> proof: missing, eligibility: held, scores capped below floor (never 8.2)', async (t) => {
  const { repo, out, base, head } = a1Repo(t, { baseTotal: BASE_GOOD, headTotal: HEAD_BUGGY, headTest: HAPPY_ONLY_TEST })
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'hosted',
    hostedChecks: strictCiPass(head),
    model: optimisticModel,
    monitoring: ['Errors go to Sentry.'],
    ratingTries: 0,
  })

  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.equal(total.facts.proof.value, 'ci-passed')
  assert.equal(result.needs?.scores.coverage?.score, 4, 'CI_CAP holds coverage strictly below floor 5')
  assert.equal(result.needs?.scores.proof?.score, 4, 'CI_CAP holds proof strictly below floor 5')
  const avg = Object.values(result.needs!.scores).reduce((sum, s) => sum + s!.score, 0) / 5
  assert.ok(avg < 7, `capped average (${avg}) must never reach 8.2`)
  assert.equal(result.needs?.decision?.proof, 'missing')
  assert.equal(result.needs?.decision?.risk, 'unknown')
  assert.equal(result.needs?.decision?.eligibility, 'held')
  assert.deepEqual(result.decision, result.needs?.decision)
})

test('A1.2 hosted mode + independent failing observation (total([]) throws TypeError vs base 0) -> proof: contradicted, risk: risky, eligibility: held', async (t) => {
  const { repo, out, base, head } = a1Repo(t, { baseTotal: BASE_GOOD, headTotal: HEAD_BUGGY, headTest: HAPPY_ONLY_TEST })
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'hosted',
    hostedChecks: strictCiPass(head),
  })

  const facts = needsFacts({
    nodes: result.graph.nodes,
    runs: result.graph.runs ?? [],
    passedInCi: result.graph.passed_in_ci ?? [],
    files: [
      { path: 'src/total.js', status: 'modified', added: 1, deleted: 1, binary: false },
      { path: 'test/total.test.js', status: 'modified', added: 1, deleted: 0, binary: false },
    ],
    checks: [],
    monitoring: true,
  })
  const decision = evaluateProofDecision({
    head,
    base,
    facts,
    nodes: result.graph.nodes,
    units: result.units.units,
    runs: result.graph.runs,
    observations: [
      {
        id: 'a1-empty-array',
        summary: 'total([]) throws TypeError at head instead of returning 0 as at base',
        contradicts: true,
        expected: '0',
        observed: 'TypeError: Reduce of empty array with no initial value',
        evidenceId: 'obs:total-empty',
      },
    ],
  })

  assert.equal(decision.proof, 'contradicted')
  assert.equal(decision.risk, 'risky')
  assert.equal(decision.eligibility, 'held')
  assert.ok(decision.requirements.some((req) => req.id === 'a1-empty-array' && req.state === 'contradicted'))
})

test('A1.3 once mode + trusted parser available -> revert runs, total([1]) survives revert -> eligibility: held', async (t) => {
  const { repo, out, base, head } = a1Repo(t, { baseTotal: BASE_GOOD, headTotal: HEAD_BUGGY, headTest: HAPPY_ONLY_TEST })
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'once',
    hostedChecks: strictCiPass(head),
    model: optimisticModel,
    monitoring: ['Errors go to Sentry.'],
    ratingTries: 0,
  })

  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.ok((result.graph.runs ?? []).some((run) => run.kind === 'revert' && run.node === 'n1'), 'revert actually ran under once mode')
  assert.equal(total.facts.proof.value, 'none', 'happy-path test survived revert, so it proves nothing')
  assert.equal(result.decision.proof, 'missing')
  assert.equal(result.decision.risk, 'safe')
  assert.equal(result.decision.eligibility, 'held')
  assert.equal(result.needs?.scores.coverage?.score, 3)
  assert.equal(result.needs?.scores.proof?.score, 4)
})

test('A1.4 again mode -> baseline + revert both pass -> eligibility: held', async (t) => {
  const { repo, out, base, head } = a1Repo(t, { baseTotal: BASE_GOOD, headTotal: HEAD_BUGGY, headTest: HAPPY_ONLY_TEST })
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'again',
    model: optimisticModel,
    monitoring: ['Errors go to Sentry.'],
    ratingTries: 0,
  })

  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.ok((result.graph.runs ?? []).some((run) => run.kind === 'baseline' && !run.node))
  assert.ok((result.graph.runs ?? []).some((run) => run.kind === 'revert' && run.node === 'n1'))
  assert.equal(total.facts.proof.value, 'none')
  assert.equal(result.decision.proof, 'missing')
  assert.equal(result.decision.risk, 'safe')
  assert.equal(result.decision.eligibility, 'held')
})

test('A1.5 once mode + parser unavailable -> hold explained, CI credit does NOT allow eligibility -> eligibility: held', async (t) => {
  const { repo, out, base, head } = a1Repo(t, { baseTotal: BASE_GOOD, headTotal: HEAD_BUGGY, headTest: HAPPY_ONLY_TEST })
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'once',
    hostedChecks: strictCiPass(head),
    proof: (request) => runProof({ ...request, parses: async (path) => `nothing here can check that ${path} still parses.` }),
    model: optimisticModel,
    monitoring: ['Errors go to Sentry.'],
    ratingTries: 0,
  })

  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.match(total.extras.priorProof?.evidence ?? total.facts.proof.evidence, /parser unavailable; review held/i)
  assert.equal(result.decision.proof, 'missing')
  assert.equal(result.decision.eligibility, 'held')
  assert.ok(result.decision.blockingReasons.some((reason) => /parser unavailable/i.test(reason)), `expected parser-unavailable hold in ${JSON.stringify(result.decision.blockingReasons)}`)
  assert.ok((result.needs?.scores.coverage?.score ?? 10) <= 4)
  assert.ok((result.needs?.scores.proof?.score ?? 10) <= 4)
})

test('A1.6 lint-only green CI + unrelated changed test -> zero ci-passed upgrades, eligibility: held', async (t) => {
  const { repo, out, base, head } = a1Repo(t, {
    baseTotal: BASE_GOOD,
    headTotal: HEAD_BUGGY,
    headTest: HAPPY_ONLY_TEST,
    extraHeadFiles: {
      'test/unrelated.test.js': "import assert from 'node:assert/strict'\nimport { test } from 'bun:test'\ntest('ok', () => assert.equal(1, 1))\n",
    },
  })
  const lintOnly: HostedChecks = {
    status: 'available',
    headSha: head,
    truncated: false,
    checks: [{ name: 'lint', status: 'completed', conclusion: 'success', headSha: head }],
    ci: [{ name: 'lint', url: CI_URL, conclusion: 'success', files: [{ path: 'test/unrelated.test.js', outcome: 'passed' }], wholeSuites: [], merge: false, checkedOut: head }],
  }
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'hosted',
    hostedChecks: lintOnly,
  })

  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.equal(total.facts.proof.value, 'unknown', 'lint-only CI + unrelated test must grant zero ci-passed upgrades')
  assert.equal(result.decision.proof, 'missing')
  assert.equal(result.decision.eligibility, 'held')
})

test('A1.7 wrong checkout SHA in CI job -> zero ci-passed upgrades', async (t) => {
  const { repo, out, base, head } = a1Repo(t, { baseTotal: BASE_GOOD, headTotal: HEAD_BUGGY, headTest: HAPPY_ONLY_TEST })
  const wrongCheckout: HostedChecks = {
    status: 'available',
    headSha: head,
    truncated: false,
    checks: [{ name: 'test', status: 'completed', conclusion: 'success', headSha: head }],
    ci: [{ name: 'test', url: CI_URL, conclusion: 'success', files: [{ path: 'test/total.test.js', outcome: 'passed' }], wholeSuites: [], merge: false, checkedOut: OTHER_SHA }],
  }
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'hosted',
    hostedChecks: wrongCheckout,
  })

  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.equal(total.facts.proof.value, 'unknown')
  assert.equal(result.decision.proof, 'missing')
  assert.equal(result.decision.eligibility, 'held')
})

test('A1.8 reapplying a CI failure after prior ci-passed -> revokes ci-passed back to unknown and updates units/floors/decision', async (t) => {
  const { repo, out, base, head } = a1Repo(t, { baseTotal: BASE_GOOD, headTotal: HEAD_BUGGY, headTest: HAPPY_ONLY_TEST })
  const initial = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'hosted',
    hostedChecks: strictCiPass(head),
    model: optimisticModel,
    monitoring: ['Errors go to Sentry.'],
    ratingTries: 0,
  })

  assert.equal(initial.graph.nodes.find((node) => node.id === 'n1')!.facts.proof.value, 'ci-passed')
  assert.equal(initial.needs?.scores.coverage?.score, 4)

  const failingChecks: HostedChecks = {
    status: 'available',
    headSha: head,
    truncated: false,
    checks: [{ name: 'test', status: 'completed', conclusion: 'failure', headSha: head }],
    ci: [{ name: 'test', url: 'https://github.com/acme/shop/actions/runs/43/job/8', conclusion: 'failure', files: [{ path: 'test/total.test.js', outcome: 'failed' }], wholeSuites: [], merge: false, checkedOut: head }],
  }
  const reapplied = applyCiPassed({ nodes: initial.graph.nodes, units: initial.units.units, checks: failingChecks, head })
  assert.deepEqual(reapplied.revoked, ['n1'])
  assert.deepEqual(reapplied.upgraded, [])
  const revokedNode = reapplied.nodes.find((node) => node.id === 'n1')!
  assert.equal(revokedNode.facts.proof.value, 'unknown')
  assert.equal(revokedNode.tests?.find((entry) => entry.path === 'test/total.test.js')?.ci?.outcome, 'failed')
  assert.ok(revokedNode.findings.some((finding) => finding.rule === 'not-shown-by-a-test'))
  assert.equal(reapplied.units!.find((unit) => unit.nodes.includes('n1'))!.facts.proof.value, 'unknown')

  const updatedFacts = needsFacts({
    nodes: reapplied.nodes,
    runs: initial.graph.runs ?? [],
    passedInCi: [],
    files: [
      { path: 'src/total.js', status: 'modified', added: 1, deleted: 1, binary: false },
      { path: 'test/total.test.js', status: 'modified', added: 1, deleted: 0, binary: false },
    ],
    checks: [],
    monitoring: true,
  })
  const refreshedNeeds = reapplyNeedsCaps(initial.needs!, updatedFacts, { base, nodes: reapplied.nodes, units: reapplied.units, runs: initial.graph.runs ?? [] })
  assert.equal(refreshedNeeds.scores.coverage?.score, 3)
  assert.equal(refreshedNeeds.decision?.proof, 'contradicted')
  assert.equal(refreshedNeeds.decision?.risk, 'risky')
  assert.equal(refreshedNeeds.decision?.eligibility, 'held')
})

test('A1.9 repaired implementation (total([]) === 0 test fails on revert, passes on restore) -> proof: demonstrated, risk: safe, eligibility: eligible', async (t) => {
  const repairedTest = [
    "import assert from 'node:assert/strict'",
    "import { test } from 'bun:test'",
    "import { total } from '../src/total.js'",
    "test('single item', () => { assert.equal(total([1]), 1) })",
    "test('empty array returns zero', () => { assert.equal(total([]), 0) })",
    '',
  ].join('\n')
  const { repo, out, base, head } = a1Repo(t, { baseTotal: HEAD_BUGGY, headTotal: BASE_GOOD, headTest: repairedTest })
  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    clock: steadyClock(),
    scan: scanning(a1Scan()),
    checks: 'again',
    model: optimisticModel,
    monitoring: ['Errors go to Sentry.'],
    ratingTries: 0,
  })

  const total = result.graph.nodes.find((node) => node.id === 'n1')!
  assert.equal(total.facts.proof.value, 'isolated')
  assert.equal(total.extras.testChangedWithIt, true)
  assert.equal(result.decision.proof, 'demonstrated')
  assert.equal(result.decision.risk, 'safe')
  assert.equal(result.decision.eligibility, 'eligible')
  assert.equal(result.decision.nextAction, null)
  assert.equal(result.needs?.decision?.eligibility, 'eligible')
  assert.equal(result.needs?.scores.coverage?.score, 8)
  assert.equal(result.needs?.scores.proof?.score, 9)
})
