import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AssessmentSummary } from '#shared/review/assessment.ts'
import type { ReviewNode } from '#shared/review/types.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import { evidenceLines, unansweredWords, unseenNeeds, unseenWords, type EvidenceFacts } from '../src/features/review/panel/evidence.ts'
import { pullMergeOf, type PullMerge } from '../src/features/review/panel/merge.ts'
import { headerBadge } from '../src/features/review/panel/sidebar.ts'

type Node = EvidenceFacts['nodes'][number]
const testNode = (id: string, status: ReviewNode['status']): Node => ({ id, kind: 'test', status })
const code = (id: string, tier?: 'needs-you' | 'worth-a-look' | 'safe'): Node => ({ id, kind: 'code', ...(tier ? { attention: { tier, rank: 1, reasons: [] } } : {}) })
const summary = (more: Partial<AssessmentSummary> = {}): AssessmentSummary => ({
  level: 'mid',
  critical: false,
  needsYou: 0,
  worthALook: 2,
  safe: 5,
  storyBy: 'model',
  at: '2026-11-21T16:00:00Z',
  deploy: 'safe',
  ...more,
})
const none: EvidenceFacts = { nodes: [], assessment: null, status: null, parts: [], models: [], seen: new Set() }
const lines = (facts: Partial<EvidenceFacts>) => evidenceLines({ ...none, ...facts })
const said = (facts: Partial<EvidenceFacts>) => lines(facts).map(({ label, text, tone, opens }) => ({ label, text, tone, opens }))

test('the evidence above the verdict reads, in order, the tests, the AI review, the models and proofs, and what needs the reviewer that is seen', () => {
  const facts: Partial<EvidenceFacts> = {
    nodes: [
      testNode('t1', 'passed'),
      testNode('t2', 'failed'),
      testNode('t3', 'not-run'),
      testNode('t4', 'proves-change'),
      { id: 'h1', kind: 'test', status: 'passed', supports: ['t1'] },
      code('u1', 'needs-you'),
      code('u2', 'needs-you'),
      code('u3', 'safe'),
    ],
    assessment: { summary: summary({ level: 'high', deploy: 'risky', needsYou: 2 }) },
    parts: [{ level: 'mid', step: 0, node: null }, { level: 'high', step: 3, node: 'u1' }],
    models: [{ run: 'a', tone: 'ok' }, { run: 'b', tone: 'bad' }, { run: 'c', tone: 'live' }, { run: null, tone: 'quiet' }],
    seen: new Set(['u1']),
  }
  assert.deepEqual(said(facts), [
    // A helper is no test of its own. A failed test opens first.
    { label: 'Tests', text: '2 pass · 1 fails · 1 without a result', tone: 'bad', opens: { to: 'node', id: 't2' } },
    { label: 'Review', text: 'Risky · 2 parts need you', tone: 'bad', opens: { to: 'step', index: 3 } },
    { label: 'Models and proofs', text: '1 holds · 1 fails · 1 still checking · 1 not checked', tone: 'bad', opens: { to: 'proof' } },
    { label: 'Needs you', text: '1 of 2 seen', tone: 'warn', opens: { to: 'unseen' } },
  ])
})

test('a model without a run or with untouched actions cannot count as a clean hold', () => {
  const pending = { run: null, tone: 'warn' as const }
  const missed = { run: 'run', tone: 'warn' as const }
  assert.equal(lines({ models: [pending] })[2]!.text, '1 not checked')
  assert.equal(lines({ models: [missed] })[2]!.text, '1 incomplete')
  const mixed = lines({ models: [{ run: 'ok', tone: 'ok' }, pending, missed] })[2]!
  assert.equal(mixed.text, '1 holds · 1 incomplete · 1 not checked')
  assert.equal(mixed.tone, 'warn')
})

test('a clean change reads as clean, and each line still opens what it counts', () => {
  const clean = said({
    nodes: [testNode('t1', 'passed'), testNode('t2', 'passed'), code('u1', 'needs-you')],
    assessment: { summary: summary() },
    models: [{ run: 'a', tone: 'ok' }, { run: 'b', tone: 'ok' }],
    seen: new Set(['u1']),
  })
  assert.deepEqual(clean, [
    { label: 'Tests', text: '2 pass', tone: 'ok', opens: { to: 'node', id: 't1' } },
    { label: 'Review', text: 'Safe · nothing needs you', tone: 'ok', opens: null },
    { label: 'Models and proofs', text: '2 of 2 hold', tone: 'ok', opens: { to: 'proof' } },
    { label: 'Needs you', text: '1 of 1 seen', tone: 'ok', opens: null },
  ])
})

test('a review with no tests, no models and no AI answer yet says so plainly, and nothing that did not run reads as passed', () => {
  assert.deepEqual(said({}), [
    { label: 'Tests', text: 'None in this change', tone: 'quiet', opens: null },
    { label: 'Review', text: 'No answer yet', tone: 'quiet', opens: null },
    { label: 'Models and proofs', text: 'None in this change', tone: 'quiet', opens: null },
    { label: 'Needs you', text: 'Not said in this review', tone: 'quiet', opens: null },
  ])
  // Tests that did not run, models nothing checked, and a review under way: none of them is a pass.
  const unran = said({
    nodes: [testNode('t1', 'not-run'), testNode('t2', undefined), code('u1', 'safe')],
    status: { state: 'running', head: 'h', percent: 40 },
    models: [{ run: null, tone: 'quiet' }],
  })
  assert.deepEqual(unran, [
    { label: 'Tests', text: '1 without a result', tone: 'quiet', opens: { to: 'node', id: 't1' } },
    { label: 'Review', text: 'Reviewing… 40%', tone: 'live', opens: null },
    { label: 'Models and proofs', text: '1 not checked', tone: 'quiet', opens: null },
    { label: 'Needs you', text: 'Nothing', tone: 'quiet', opens: null },
  ])
  assert.ok(lines({ status: { state: 'failed', head: 'h', error: 'It stopped.' } })[1]!.tone !== 'ok')
  assert.equal(lines({ status: { state: 'failed', head: 'h', error: 'It stopped.' } })[1]!.text, 'Stopped before its answer')
  // A review that finished with no deployment verdict, as when its tests could not run, has no answer coming.
  assert.equal(lines({ assessment: { summary: summary({ deploy: null, why: 'Baseline: tests did not run.' }) } })[1]!.text, 'No deployment verdict')
  // Some ran and some did not: not a clean pass either.
  assert.equal(lines({ nodes: [testNode('t1', 'passed'), testNode('t2', 'not-run')] })[0]!.tone, 'warn')
  assert.equal(lines({ models: [{ run: 'a', tone: 'ok' }, { run: 'b', tone: 'warn' }] })[2]!.tone, 'warn', 'a model with a part that never ran')
})

test('the first press of a yes says how many nodes that need the reviewer are not seen, and offers U', () => {
  const nodes = [code('u1', 'needs-you'), code('u2', 'needs-you'), code('u3', 'needs-you'), code('u4', 'safe')]
  assert.equal(unseenNeeds(nodes, new Set(['u2'])), 2)
  assert.equal(unseenWords(2), '2 nodes that need you are not seen yet. U goes to the next.')
  assert.equal(unseenWords(1), '1 node that needs you is not seen yet. U goes to it.')
  assert.equal(unseenNeeds(nodes, new Set(['u1', 'u2', 'u3'])), 0)
  assert.equal(unseenWords(0), null)
})

test("a pull request's evidence says how it would merge and how its CI stands, before any press, and a read that failed only as advice", () => {
  const merge = (more: Partial<PullMerge> = {}): PullMerge => ({ head: 'h', base: 'main', state: 'clean', ci: { state: 'passed', total: 3, running: 0, failed: [] }, ...more })
  const said = (shown: PullMerge) => lines({ merge: shown }).slice(4).map(({ key, tone }) => [key, tone])
  assert.deepEqual(said(merge()), [['merge', 'ok'], ['ci', 'ok']])
  assert.deepEqual(said(merge({ state: 'conflicts', ci: { state: 'failed', total: 2, running: 0, failed: ['build'] } })), [['merge', 'bad'], ['ci', 'bad']])
  assert.deepEqual(said(merge({ state: 'behind', ci: { state: 'running', total: 4, running: 1, failed: [] } })), [['merge', 'warn'], ['ci', 'live']])
  assert.deepEqual(said(merge({ state: 'unknown', ci: { state: 'none', total: 0, running: 0, failed: [] } })), [['merge', 'quiet'], ['ci', 'quiet']])
  assert.deepEqual(said({ head: null, base: null, state: null, ci: null, unread: 'gh did not answer.' }), [['merge', 'quiet']])
  // A finished change with no pull request read says nothing of a merge.
  assert.equal(lines({}).length, 4)
})

test("the window reads a pull request's merge from the host's status with care: anything malformed is no merge", () => {
  const status = (merge: unknown) => ({ merge }) as unknown as ReviewStatus
  const shown = { head: 'h', base: 'main', state: 'behind', ci: { state: 'running', total: 2, running: 1, failed: [] }, at: '2026-12-02T12:00:00.000Z' }
  assert.deepEqual(pullMergeOf(status(shown)), { head: 'h', base: 'main', state: 'behind', ci: { state: 'running', total: 2, running: 1, failed: [] } })
  assert.deepEqual(pullMergeOf(status({ head: null, base: null, state: null, ci: null, unread: 'gh did not answer.' })), { head: null, base: null, state: null, ci: null, unread: 'gh did not answer.' })
  for (const bad of [null, 'merged', { ...shown, state: 'merged' }, { ...shown, ci: { state: 'green' } }, { ...shown, ci: { ...shown.ci, failed: 'build' } }]) assert.equal(pullMergeOf(status(bad)), null, JSON.stringify(bad))
  assert.equal(pullMergeOf(null), null)
})

test("the first press of a yes says when hobkin's own review gives it nothing to go on, and holds nothing back", () => {
  const badge = (assessment: Parameters<typeof headerBadge>[1]) => headerBadge(null, assessment)
  // Its tests did not run, or it stopped: the yes goes ahead, and says so.
  assert.ok(unansweredWords(badge({ state: 'ready', head: 'h', summary: summary({ deploy: null, why: 'Baseline: tests did not run.' }) })))
  assert.ok(unansweredWords(badge({ state: 'failed', head: 'h', error: 'It stopped.' })))
  // An answer, one under way, or none asked for: nothing to say.
  for (const status of [{ state: 'ready', head: 'h', summary: summary() }, { state: 'running', head: 'h', percent: 40 }, { state: 'idle', head: 'h' }, null] as const) {
    assert.equal(unansweredWords(badge(status)), null, status?.state ?? 'none asked for')
  }
})

test('normalized CI overrides merge rollup and cannot pass another commit', () => {
  const merge: PullMerge = { head: 'old', base: 'main', state: 'clean', ci: { state: 'passed', total: 1, running: 0, failed: [] } }
  const ci = { head: 'new', state: 'passed' as const, total: 1, running: 0, failed: [] }
  const visible = (facts: Partial<EvidenceFacts>) => lines(facts).find(line => line.key === 'ci')
  assert.equal(visible({ merge, candidate: 'new' })?.text, 'For another commit')
  assert.equal(visible({ ci, candidate: 'old' })?.tone, 'quiet')
  assert.equal(visible({ ci, candidate: 'new' })?.text, 'Reported checks passed')
  assert.equal(visible({ merge, ci: { ...ci, state: 'unavailable' }, candidate: 'new' })?.text, 'Unavailable')
  assert.equal(visible({ ci: { ...ci, state: 'pending' }, candidate: 'new' })?.tone, 'live')
})
