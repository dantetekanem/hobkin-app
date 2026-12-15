import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { reviewRequest } from '../src/model.ts'
import { reviewChange } from '../src/pipeline.ts'
import {
  applyPropertyEvidenceToStory,
  normalizePropertyEvidence,
  normalizeStoredPropertyChecks,
  propertyNoticeLines,
  propertyStoryLine,
  propertySummaryNote,
  propertyViolationWhy,
  summarizePropertyEvidence,
} from '../src/property-evidence.ts'
import { renderStory } from '../src/story.ts'
import type { Graph, PropertyEvidence, ReviewNode, Triage, Unit, Units } from '../src/types.ts'

const HEAD = 'a'.repeat(40)
const OTHER_HEAD = 'b'.repeat(40)
const SHA256_HEAD = 'c'.repeat(64)

const example = (name: string) => readFileSync(new URL(`../skills/change-review/examples/${name}`, import.meta.url), 'utf8')
const exampleUnits = JSON.parse(example('units.json')) as Units
const exampleTriage = JSON.parse(example('triage.json')) as Triage

function stubNode(id: string, symbol: string): ReviewNode {
  return {
    id,
    kind: 'function',
    symbol,
    path: 'src/app.ts',
    lines: [1, 5],
    change: 'modified',
    changed_lines: [2],
    entries: ['handler'],
    facts: {
      effect: { value: 'behaviour', evidence: 'changes return value' },
      proof: { value: 'lifecycle-observed', evidence: 'observed by test' },
      exposure: { value: 'everyone', evidence: 'called directly' },
      undo: { value: 'rollback', evidence: 'revert' },
    },
    extras: {},
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: { floor: 'safe', rule: 9, current: 'safe', why: ['Proven by lifecycle test.'], if: [] },
    critical: false,
    findings: [],
    watch: null,
    questions: [],
  }
}

function safeGraph(propertyChecks?: PropertyEvidence[], head = HEAD): Graph {
  return {
    schema: 'review-graph/1',
    range: `${OTHER_HEAD}..${head}`,
    base: OTHER_HEAD,
    head,
    nodes: [stubNode('n1', 'run')],
    edges: [],
    coverage: { truncated: false, notes: [] },
    ...(propertyChecks ? { property_checks: propertyChecks } : {}),
  }
}

function safeUnits(): Units {
  const unit: Unit = { ...exampleUnits.units[5]!, id: 'u1', nodes: ['n1'], level: 'safe', critical: false }
  return { ...exampleUnits, attention: { units: 1, reading_minutes: 0.5 }, units: [unit] }
}

test('normalizePropertyEvidence requires exact full git SHA and preserves strict state precedence', () => {
  assert.deepEqual(normalizePropertyEvidence(undefined, HEAD), [])
  assert.deepEqual(normalizePropertyEvidence({ head: HEAD, rows: [] }, HEAD), [])
  assert.deepEqual(normalizePropertyEvidence({ head: OTHER_HEAD, rows: [{ id: 'retry', state: 'violated' }] }, HEAD), [])
  assert.deepEqual(normalizePropertyEvidence({ head: HEAD.slice(0, 12), rows: [{ id: 'retry', state: 'violated' }] }, HEAD.slice(0, 12)), [])
  assert.deepEqual(normalizePropertyEvidence({ head: 'HEAD', rows: [{ id: 'retry', state: 'violated' }] }, 'HEAD'), [])

  // Supports both 40-char SHA-1 and 64-char SHA-256 full git SHAs.
  assert.deepEqual(normalizePropertyEvidence({ head: SHA256_HEAD, rows: [{ id: 'retry', state: 'passed', durationMs: 42 }] }, SHA256_HEAD), [
    { id: 'retry', state: 'passed', durationMs: 42 },
  ])

  // Duplicate id: worse state wins so passed can never overwrite violated or pending/unavailable.
  assert.deepEqual(
    normalizePropertyEvidence(
      {
        head: HEAD,
        rows: [
          { id: 'retry', state: 'passed', durationMs: 10 },
          { id: 'retry', state: 'violated', durationMs: 25 },
          { id: 'retry', state: 'passed', durationMs: 5 },
          { id: 'queue', state: 'passed' },
          { id: 'queue', state: 'pending' },
          { id: 'weird', state: 'mystery' as PropertyEvidence['state'] },
        ],
      },
      HEAD,
    ),
    [
      { id: 'retry', state: 'violated', durationMs: 25 },
      { id: 'queue', state: 'pending' },
      { id: 'weird', state: 'unavailable' },
    ],
  )

  // Stored graph checks also enforce exact head match.
  assert.deepEqual(normalizeStoredPropertyChecks([{ id: 'retry', state: 'violated' }], OTHER_HEAD, HEAD), [])
  assert.deepEqual(normalizeStoredPropertyChecks([{ id: 'retry', state: 'violated' }], HEAD, HEAD), [{ id: 'retry', state: 'violated' }])
})

test('property summaries and messages never make pending or errors green and only flag violations as violations', () => {
  assert.equal(propertyStoryLine([]), null)
  assert.deepEqual(propertyNoticeLines([]), [])
  assert.equal(propertyViolationWhy([]), null)
  assert.equal(propertySummaryNote([]), null)

  const nonGreen: PropertyEvidence[] = [
    { id: 'p1', state: 'pending' },
    { id: 'p2', state: 'running' },
    { id: 'p3', state: 'stalled' },
    { id: 'p4', state: 'interrupted' },
    { id: 'p5', state: 'unavailable' },
  ]
  const summary = summarizePropertyEvidence(nonGreen)
  assert.equal(summary.hasViolation, false)
  assert.equal(summary.allPassed, false)
  assert.equal(summary.incomplete.length, 5)
  assert.equal(propertyViolationWhy(nonGreen), null)
  assert.match(propertyStoryLine(nonGreen) ?? '', /not passing|not green/i)
  assert.match(propertySummaryNote(nonGreen) ?? '', /not passing/i)
  assert.match(propertyNoticeLines(nonGreen)[0] ?? '', /pending|running|stalled|interrupted|unavailable/i)
  assert.doesNotMatch(propertyNoticeLines(nonGreen)[0] ?? '', /all passed/i)

  const violated: PropertyEvidence[] = [
    { id: 'retry', state: 'violated', durationMs: 120 },
    { id: 'balance', state: 'passed', durationMs: 50 },
  ]
  assert.equal(summarizePropertyEvidence(violated).hasViolation, true)
  assert.match(propertyViolationWhy(violated) ?? '', /confirmed violation.*retry/i)
  assert.match(propertyNoticeLines(violated)[0] ?? '', /confirmed violation.*retry/i)
  assert.match(propertyNoticeLines(violated)[0] ?? '', /manual decisions remain yours/i)

  const passed: PropertyEvidence[] = [{ id: 'balance', state: 'passed', durationMs: 30 }]
  assert.equal(summarizePropertyEvidence(passed).allPassed, true)
  assert.equal(propertyViolationWhy(passed), null)
  assert.equal(propertySummaryNote(passed), null)
  assert.match(propertyStoryLine(passed) ?? '', /separate from tests and TLA\+ proofs/i)
})

test('renderStory shows exact-head property status and violations separately from tests/proofs and withholds safe verdict on violation', () => {
  const units = safeUnits()

  // Empty / absent property checks leave story untouched.
  const plain = renderStory({ triage: exampleTriage, graph: safeGraph(), units })
  assert.doesNotMatch(plain, /\*\*Properties:\*\*/)
  assert.match(plain, /\*\*Safe to deploy\.\*\*/)

  // Confirmed violation withholds green Safe to deploy verdict without calling it Risky to deploy.
  const withViolation = renderStory({
    triage: exampleTriage,
    graph: safeGraph([{ id: 'retry', state: 'violated' }]),
    units,
  })
  assert.match(withViolation, /\*\*No deployment verdict\.\*\* Property verification found a confirmed violation at this commit: retry\./)
  assert.doesNotMatch(withViolation, /\*\*Safe to deploy\.\*\*/)
  assert.doesNotMatch(withViolation, /\*\*Risky to deploy\.\*\*/)
  assert.match(withViolation, /\*\*Properties:\*\* .*confirmed violation.*`retry`/i)
  assert.match(withViolation, /\*\*Verdict: no deployment verdict\*\*/)
  // Proof section stays about tests, never mixing property verification into Proof.
  const proofLine = withViolation.split('\n').find((line) => line.startsWith('**Proof:**')) ?? ''
  assert.doesNotMatch(proofLine, /retry|property/i)

  // Pending / stalled / unavailable never read as green and do not invent a violation.
  const withPending = renderStory({
    triage: exampleTriage,
    graph: safeGraph([{ id: 'retry', state: 'pending' }, { id: 'drain', state: 'stalled' }]),
    units,
  })
  assert.match(withPending, /\*\*Properties:\*\* .*stalled.*pending.*not passing/i)
  assert.doesNotMatch(withPending, /confirmed violation/i)

  // Passed properties never turn an unrun baseline into a green Safe to deploy verdict.
  const unrunGraph = safeGraph([{ id: 'retry', state: 'passed' }])
  unrunGraph.runs = [{ kind: 'baseline', command: 'bun test', condition_state: 'default', seconds: 0, tests: ['test/app.test.ts'], exit_code: 1, outcome: 'not-run', not_run: 'runner unavailable', failed: [] }]
  const withPassedOnUnrun = renderStory({ triage: exampleTriage, graph: unrunGraph, units })
  assert.match(withPassedOnUnrun, /\*\*No deployment verdict\.\*\*/)
  assert.match(withPassedOnUnrun, /\*\*Properties:\*\* .*passed.*Separate from tests and TLA\+ proofs/i)
})

test('applyPropertyEvidenceToStory updates or clears live exact-head property lines cleanly', () => {
  const units = safeUnits()
  const baseStory = renderStory({ triage: exampleTriage, graph: safeGraph(), units })

  const overlaid = applyPropertyEvidenceToStory(baseStory, [{ id: 'retry', state: 'violated' }])
  assert.match(overlaid, /\*\*Properties:\*\* .*`retry`/)
  assert.match(overlaid, /\*\*No deployment verdict\.\*\* Property verification found a confirmed violation at this commit: retry\./)
  assert.doesNotMatch(overlaid, /\*\*Safe to deploy\.\*\*/)

  const persisted = renderStory({ triage: exampleTriage, graph: safeGraph([{ id: 'retry', state: 'violated' }]), units })
  const live = applyPropertyEvidenceToStory(persisted, [{ id: 'retry', state: 'violated' }])
  assert.equal(live, persisted, 'a live refresh does not repeat the properties in either section')
  const revoked = applyPropertyEvidenceToStory(live, [], 'Original review verdict.')
  assert.doesNotMatch(revoked, /confirmed violation|\*\*Properties:\*\*/)
  assert.match(revoked, /\*\*Safe to deploy\.\*\* Original review verdict\./)

  const cleared = applyPropertyEvidenceToStory(
    renderStory({ triage: exampleTriage, graph: safeGraph([{ id: 'retry', state: 'pending' }]), units }),
    [],
  )
  assert.doesNotMatch(cleared, /\*\*Properties:\*\*/)
})

test('reviewRequest passes exact-head property_checks to the existing Reviewer call without extra calls', () => {
  const units = safeUnits()
  const graph = safeGraph([{ id: 'retry', state: 'violated', durationMs: 88 }])
  const request = reviewRequest({
    triage: exampleTriage,
    nodes: graph.nodes,
    units: units.units,
    code: { n1: '+ return x + 1' },
    propertyChecks: graph.property_checks,
  })
  const payload = JSON.parse(request.prompt.slice(request.prompt.indexOf('\n') + 1)) as { property_checks?: PropertyEvidence[] }
  assert.deepEqual(payload.property_checks, [{ id: 'retry', state: 'violated', durationMs: 88 }])
})

test('reviewChange integrates exact-head propertyChecks read-only with no new LLM calls, no floor changes, and no risky auto-fix elevation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cr-prop-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', repo])
  writeFileSync(join(repo, 'app.ts'), 'export function add(a: number, b: number) { return a + b }\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'base')
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(repo, 'app.ts'), 'export function add(a: number, b: number) { return a + b + 1 }\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'change add')
  const head = git('rev-parse', 'HEAD')

  let modelCalls = 0
  const seenPrompts: string[] = []
  const scan = async () => ({
    ok: true as const,
    scan: {
      anchors: [{ id: 'n1', symbol: 'add', kind: 'function', path: 'app.ts', startLine: 1, endLine: 1, changedLines: [1], language: 'typescript', tests: [] }],
      nodes: { n1: { id: 'n1', symbol: 'add', kind: 'function', path: 'app.ts', startLine: 1, endLine: 1 } },
      edges: [],
      dangling: [],
      tests: [],
      files: [{ path: 'app.ts', kind: 'code', status: 'modified', language: 'typescript' }],
      coverage: { truncated: false, truncatedBy: 'none', skippedAnchors: 0, unresolved: 0, notes: [] },
    },
  })
  const proof = async () => ({
    runs: [],
    nodes: { n1: { value: 'none' as const, evidence: 'no test ran', observedBy: [], stillPass: [], doubles: [], reachedBy: [] } },
    findings: [],
    clean: true,
  })

  // 1) Confirmed violation for exact head: recorded on graph, visible in story, passed to existing model pass,
  //    does NOT elevate answer.deploy to 'risky' (no automatic fix), does NOT alter proof or model_checks.
  const outViolated = join(dir, 'out-violated')
  const resViolated = await reviewChange({
    cwd: repo,
    base,
    head,
    out: outViolated,
    scan,
    proof,
    ratingTries: 0,
    propertyChecks: { head, rows: [{ id: 'retry', state: 'violated', durationMs: 12 }] },
    model: async ({ pass, prompt }) => {
      modelCalls += 1
      if (pass === 'review') seenPrompts.push(prompt)
      return null
    },
  })
  assert.deepEqual(resViolated.graph.property_checks, [{ id: 'retry', state: 'violated', durationMs: 12 }])
  assert.equal(resViolated.graph.model_checks?.length ?? 0, 0)
  assert.equal(resViolated.graph.nodes[0]!.facts.proof.value, 'none')
  assert.notEqual(resViolated.answer.deploy, 'risky')
  assert.match(resViolated.story, /\*\*Properties:\*\* .*confirmed violation.*`retry`/i)
  assert.match(resViolated.story, /\*\*No deployment verdict\.\*\*/)
  assert.equal(seenPrompts.length, 1)
  assert.match(seenPrompts[0]!, /"property_checks":\[\{"id":"retry","state":"violated","durationMs":12\}\]/)

  // Baseline without propertyChecks makes the exact same number of model calls (no extra LLM calls).
  let baselineCalls = 0
  await reviewChange({
    cwd: repo,
    base,
    head,
    out: join(dir, 'out-baseline'),
    scan,
    proof,
    ratingTries: 0,
    model: async () => {
      baselineCalls += 1
      return null
    },
  })
  assert.equal(modelCalls, baselineCalls)

  // 2) Mismatched head is rejected: no property_checks stored or shown.
  const outStale = join(dir, 'out-stale')
  const resStale = await reviewChange({
    cwd: repo,
    base,
    head,
    out: outStale,
    scan,
    proof,
    propertyChecks: { head: base, rows: [{ id: 'retry', state: 'violated' }] },
    model: null,
  })
  assert.equal(resStale.graph.property_checks, undefined)
  assert.doesNotMatch(resStale.story, /\*\*Properties:\*\*/)

  // 3) Passed property check NEVER turns unproven code into proven or lowers its mid floor.
  const outPassed = join(dir, 'out-passed')
  const resPassed = await reviewChange({
    cwd: repo,
    base,
    head,
    out: outPassed,
    scan,
    proof,
    propertyChecks: { head, rows: [{ id: 'retry', state: 'passed', durationMs: 5 }] },
    model: null,
  })
  assert.deepEqual(resPassed.graph.property_checks, [{ id: 'retry', state: 'passed', durationMs: 5 }])
  assert.equal(resPassed.graph.nodes[0]!.facts.proof.value, 'none')
  assert.equal(resPassed.units.units[0]!.level, 'mid')
  assert.equal(resPassed.decision.proof, 'missing')
  assert.match(resPassed.story, /\*\*Properties:\*\* .*passed.*Separate from tests and TLA\+ proofs/i)
  assert.ok(modelCalls <= 3, 'no extra LLM calls added for property checks')
})
