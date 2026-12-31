import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Units } from '#shared/review/assessment.ts'
import { readNeeds } from '#shared/review/needs.ts'
import { IDLE_STATUS, type ReviewStatus } from '#shared/review/status.ts'
import type { Review, ReviewNode, StoryStep } from '#shared/review/types.ts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { briefContext, showsBrief, traceStep } from '../src/features/review/panel/brief.ts'
import { DecisionPage } from '../src/features/review/panel/DecisionPage.tsx'
import { selectExample } from '../src/features/review/panel/comparison.ts'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { investigationPrompt, primaryDecision } from '../src/features/review/panel/investigate.ts'
import { arrange, testsInWords } from '../src/features/review/graph/arrange.ts'
import { statusOf } from '../src/features/review/graph/kinds.tsx'
import { evidenceLines } from '../src/features/review/panel/evidence.ts'
import { whatMatters, type WhatMatters } from '../src/features/review/panel/sidebar.ts'
import { changedModels } from '../src/features/review/story/node-models.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { pressKey } from '../src/features/review/keys.ts'
import { actOnReviewWorkspace } from '../src/features/review/review-workspace-drive.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { applyVoiceReviewCursor, readActiveReviewState, registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { awayFrom, pagerOf } from '../src/features/review/story/pager.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const { base, head } = sample.change
const status: ReviewStatus = {
  ...IDLE_STATUS(sample.id), state: 'ready', head, startsAt: base,
  assessment: { state: 'ready', head, summary: { range: { head, base }, level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '', deploy: 'safe' } },
  ci: { head, state: 'passed', total: 1, running: 0, failed: [] },
}
const noIssues: WhatMatters = { does: null, units: [], questions: { count: 0, step: null } }
const check: ReviewNode = { ...sample.nodes[0]!, id: 'check', kind: 'test', title: 'retry retains the receipt', status: 'passed' }
const goal: StoryStep = { ...sample.story[0]!, title: 'Several updates', text: 'New fights record rewards. Boards share a settings reader.' }
const unrelated = { ...goal, kind: 'walk' as const, title: 'Reward receipt', text: 'New fights record rewards.', id: 'combat', unit: 'one' }
const related = { ...unrelated, title: 'Models share saved settings', text: 'Board and user settings use `StoredSettings`. The author reports all checks passed.', id: 'prefs', unit: 'two' }
const review: Review = { ...sample, change: { ...sample.change, title: 'Several updates', description: '## What\n\nRead stored settings consistently.\n\n## Validation\nAll tests pass.' }, spec: null, nodes: [check], files: [], edges: [], notices: [], story: [goal, unrelated, related] }

const decide = (r: Review, s = status) => primaryDecision(r, noIssues, s)

test('an old range, failed model or incomplete scan cannot inherit a ready headline', () => {
  assert.equal(decide(review)?.verdict, 'ready')
  const different = 'd'.repeat(40)
  for (const s of [
    { ...status, stale: true }, { ...status, startsAt: different }, { ...status, head: different },
    { ...status, assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, range: { head, base: different } } } },
    { ...status, comparison: 'integrated' as const }, { ...status, comparison: 'unknown' as const },
  ]) assert.equal(decide(review, s)?.verdict, 'waiting')
  for (const result of ['violated', 'error', 'holds'] as const) {
    const d = decide({ ...review, models: [{ spec: 'Pay.tla', result, unfired: result === 'holds' ? ['retry'] : [], run: 'abc', states: 7 }] })!
    assert.notEqual(d.verdict, 'ready')
    assert.match(d.observed, /Pay\.tla/)
  }
  assert.notEqual(decide({ ...review, notices: ['The call-graph scan stopped early.'] })?.verdict, 'ready')
})

test('unreported test results are not a failure and green CI cannot certify a missing mandatory check', () => {
  const partial = decide({ ...review, nodes: [{ ...check, status: 'not-run' }] })!
  assert.notEqual(partial.verdict, 'ready')
  assert.doesNotMatch(partial.observed, /failed/)
  const needs: ReviewStatus['needs'] = [{ by: 'change-review', head, base, scores: {}, decision: {
    policyVersion: 1, candidate: { base, head }, eligibility: 'eligible', proof: 'demonstrated', risk: 'safe',
    requirements: [{ id: 'A1', mandatory: true, state: 'missing', summary: 'Retries pay once', evidenceIds: ['check'] }],
    blockingReasons: [], nextAction: null, evidenceIds: [],
  } }]
  const d = decide(review, { ...status, needs })!
  assert.equal(d.verdict, 'hold')
  assert.deepEqual(d.evidenceTarget, { node: 'check' })
  assert.match(d.observed, /not been demonstrated/)
})

test('a saved decision cannot lose a late blocker or treat an old capped list as complete', () => {
  const clean = Array.from({ length: 100 }, (_, i) => ({ id: 'item' + i, summary: 'Checked', state: 'proven', mandatory: true, evidenceIds: [] }))
  const gap = { ...clean[0]!, id: 'A8', summary: 'No duplicate payment', state: 'unknown' }
  const saved = (requirements: unknown[], requirementCount?: number) => {
    const remote = { by: 'change-review', scores: {}, head, base, decision: { policyVersion: 1, candidate: { head, base },
      eligibility: 'eligible', risk: 'safe', proof: 'demonstrated', blockingReasons: [], evidenceIds: [], nextAction: null, requirements, requirementCount } }
    const needs = readNeeds(readNeeds(remote))!
    return decide(review, { ...status, needs: [needs] })!
  }
  const late = saved([...clean, gap])
  assert.equal(late.verdict, 'hold')
  assert.match(late.headline, /duplicate payment/)
  assert.match(late.observed, /100 of 101/)
  assert.equal(saved(clean).verdict, 'waiting')
  assert.equal(saved(clean, 100).verdict, 'ready')
  assert.equal(saved(clean.slice(0, 99)).verdict, 'ready')
  assert.equal(saved([gap, ...clean], 3500).verdict, 'hold')
})

test('only two of 33,600 combinations of revision, checks and coverage can produce Ready', () => {
  // Deliberately give every combination an eligible policy decision and a safe summary. Neither substitutes for evidence.
  let tried = 0
  const ready: string[] = []
  const other = '7'.repeat(40)
  for (const snapshot of ['current', 'stale', 'moved', 'wrong base', 'carried', 'unknown'])
  for (const result of ['passed', 'proves-change', 'failed', 'not-run', 'error'] as const)
  for (const ci of ['passed', 'pending', 'failed', 'unavailable', 'stale'] as const)
  for (const state of ['proven', 'missing', 'unknown', 'contradicted'] as const)
  for (const model of ['holds', 'error', 'violated', 'unfired'] as const)
  for (const partial of [false, true])
  for (const merge of ['clean', 'unknown', 'conflicts', 'behind', 'blocked', 'draft', 'old']) {
    const fixture = {
      ...status, stale: snapshot === 'stale', head: snapshot === 'moved' ? other : head, startsAt: snapshot === 'wrong base' ? other : base,
      ...(snapshot === 'carried' ? { carried: { from: other, why: 'rebased' } } : {}),
      ...(snapshot === 'unknown' ? { comparison: 'unknown' as const } : {}),
      merge: { head: merge === 'old' ? other : head, base: 'main', state: merge === 'old' ? 'clean' : merge, ci: status.ci },
      ci: { head, state: ci, total: 1, running: ci === 'pending' ? 1 : 0, failed: ci === 'failed' ? ['unit'] : [] },
      needs: [{ by: 'change-review' as const, head, base, scores: {}, decision: {
        policyVersion: 1 as const, candidate: { head, base }, eligibility: 'eligible' as const, risk: 'safe' as const, proof: 'demonstrated' as const,
        requirements: [{ id: 'mandatory', summary: 'Expected behavior', state, mandatory: true, evidenceIds: [] }],
        evidenceIds: [], blockingReasons: [], nextAction: null,
      } }],
    }
    const decision = decide({ ...review, notices: partial ? ['The call-graph scan stopped early.'] : [],
      nodes: [{ ...check, status: result === 'error' ? 'not-run' : result, runnerError: result === 'error' }],
      models: [{ spec: 'Gate.tla', run: 'r', result: model === 'unfired' ? 'holds' : model, unfired: model === 'unfired' ? ['Step'] : [], states: 2 }],
    }, fixture)
    tried++
    if (decision?.verdict === 'ready') ready.push([snapshot, result, ci, state, model, partial, merge].join('/'))
  }
  assert.equal(tried, 33600)
  assert.deepEqual(ready, ['current/passed/passed/proven/holds/false/clean', 'current/proves-change/passed/proven/holds/false/clean'])
})

test('a runner error cannot become a named assertion failure or disappear behind a green result', () => {
  const blocked = { ...check, runnerError: true, status: 'not-run' as const }
  const nodes = [blocked, { ...check, id: 'other' }]
  const decision = decide({ ...review, nodes })!
  assert.equal(decision.verdict, 'hold')
  assert.match(decision.observed, /error/i)
  assert.doesNotMatch(decision.observed, /retry retains|test failed/)
  assert.deepEqual(decision.evidenceTarget, { node: 'check' })
  const line = evidenceLines({ nodes, models: [], seen: new Set(), status: status.assessment, assessment: null, parts: [] })[0]!
  assert.match(line.text, /1 pass.*1.*error/)
  const failed = { ...check, id: 'real', status: 'failed' as const }
  assert.deepEqual(decide({ ...review, nodes: [...nodes, failed] })?.evidenceTarget, { node: 'real' })
})

test('attribute a suite error to the observed test file, not the reviewer or a guessed failed assertion', () => {
  const suite = { ...check, subtitle: 'test/controllers/orders_controller_test.rb', status: 'not-run' as const, runnerError: true, testError: { assetLookup: true } }
  const r = { ...review, nodes: [suite], runnerErrors: 63 }
  const d = decide(r)!
  assert.equal(d.verdict, 'hold')
  assert.match(d.headline, /orders_controller_test.rb/)
  assert.match(d.observed, /63 errors/)
  assert.match(d.observed, /Sprockets/)
  assert.doesNotMatch(d.headline + d.observed + d.nextCheck, /test runner|rerun|HTTP|500|missing assets|failed assertion/i)
  assert.match(d.nextCheck!, /retry retains the receipt/)
  assert.equal(d.primaryAction?.actionId, 'test-error')
  const prompt = investigationPrompt(r, d.scope, d.primaryAction!.actionId)
  assert.match(prompt, /first exception/i)
  assert.match(prompt, /CI/)
  assert.match(prompt, /orders_controller_test.rb/)
  const counted = decide({ ...r, nodes: [{ ...suite, testError: { assetLookup: true, suite: { tests: 17, errors: 16 } } }] })!
  assert.match(counted.observed, /16 errors in 17 tests/)
  assert.match(counted.observed, /63 errors overall/)
  assert.match(counted.observed, /no failed assertions/i)
  assert.doesNotMatch(counted.observed, /missing assets|HTTP|rerun/i)
  const response = (httpStatus: number) => decide({ ...r, nodes: [{ ...suite, testError: { httpStatus } }] })!
  assert.match(response(503).observed, /HTTP 503/)
  assert.doesNotMatch(response(200).observed, /HTTP/)
  assert.doesNotMatch(decide(r, { ...status, stale: true })!.observed, /Sprockets/)
  const resolved = decide({ ...review, nodes: [{ ...suite, status: 'passed' }] })!
  assert.equal(resolved.verdict, 'ready')
  assert.equal(statusOf(suite).text, 'Suite error')
})

test('a folded card keeps suite errors distinct from a missing result, a sibling pass and a real failure', () => {
  const code = sample.nodes.find((node) => node.kind === 'code')!
  const error = { ...check, id: 'interrupted', title: 'request', status: 'not-run' as const, runnerError: true, covers: [code.id] }
  const pending = { ...error, id: 'pending', title: 'unknown', runnerError: false }
  const passed = { ...check, id: 'green', covers: [code.id] }
  const card = (tests: ReviewNode[]) => arrange({ nodes: [code, ...tests], edges: [], story: [] }).nodes.find((node) => node.kind === 'test')!
  assert.equal(statusOf(card([passed, pending, error])).text, 'Suite error')
  assert.equal(statusOf(card([error, { ...passed, status: 'failed' }])).text, 'Failed')
  assert.match(testsInWords([error, pending]), /Suite error: request\. .*: unknown\./)
})

test('the brief uses the concrete promise about the quoted input, not a generic introductory sentence', () => {
  const change = {
    ...review.change, title: 'An archived “off” preference comes back on',
    description: 'Preferences are shared across three pages. Stored “off” values should stay off after reload. Retain unset defaults.',
  }
  assert.equal(briefContext({ ...review, change }, noIssues, review.story).request, 'Stored “off” values should stay off after reload.')
  const counts = { ...related, title: 'Changes 7 lines in settings', text: 'Adds `settings`, 1 line.' }
  assert.equal(briefContext(review, { ...noIssues, does: 'Settings readers keep the old defaults.' }, [goal, counts]).change, 'Settings readers keep the old defaults.')
  assert.equal(briefContext(review, noIssues, [goal, counts]).step, null)
})

test('a short evidence summary keeps a concrete next experiment visible without opening another screen', () => {
  const why = 'Only the parser ran. ' + 'This does not establish the behavior of the complete system. '.repeat(4)
  const missing = 'Compare retries with the first response using one valid and one unknown location.'
  const needs = [{ by: 'change-review' as const, head, scores: {}, missing, floors: [{ name: 'coverage' as const, score: 4, needs: 5 }] }]
  const s = { ...status, needs, assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, why } } }
  const d = decide(review, s)!
  assert.equal(d.nextCheck, missing)
  assert.match(d.observed, /Only the parser ran/)
  assert.equal(decide(review, { ...s, stale: true })!.nextCheck, undefined)
  assert.equal(decide({ ...review, nodes: [{ ...check, status: 'failed' }] }, s)?.nextCheck, undefined)
})

test('the first relevant error opens without claiming the named assertion failed; unrelated failures still win', () => {
  const error = { ...check, runnerError: true, status: 'not-run' as const }
  const settings = { ...error, id: 'prefs', title: 'user settings read stored preferences' }
  const r = { ...review, nodes: [error, settings], runnerErrors: 63 }
  const target = decide(r)!.evidenceTarget
  assert.deepEqual(target, { node: 'prefs' })
  const sidebar = (nodes: ReviewNode[]) => evidenceLines({ nodes, target, models: [], seen: new Set(), status: status.assessment, assessment: null, parts: [] })[0]!
  assert.deepEqual(sidebar(r.nodes).opens, { to: 'node', id: 'prefs' })
  assert.deepEqual(sidebar([error]).opens, { to: 'node', id: error.id })
  assert.deepEqual(sidebar([...r.nodes, { ...check, id: 'broken', status: 'failed' }]).opens, { to: 'node', id: 'broken' })
  assert.match(decide(r)!.nextCheck!, /user settings read stored preferences/)
  assert.match(decide(r)!.observed, /63 errors/)
  assert.deepEqual(decide({ ...r, nodes: [...r.nodes, { ...check, id: 'unrelated', status: 'failed' }] })?.evidenceTarget, { node: 'unrelated' })
})

test('a failed requirement opens its own case and offers a trace, not a guessed cause or a different failing test', () => {
  const criterion: ReviewNode = { ...check, kind: 'criterion', id: 'A7', summary: 'Refunds are issued once', status: 'unproven',
    warning: 'The named test failed, contradicting this criterion\'s proof: `refund.test.ts` › "retry retains the receipt".' }
  const failure: ReviewNode = { ...check, subtitle: 'refund.test.ts', status: 'failed' }
  const code: ReviewNode = { ...check, kind: 'code', id: 'code', title: 'refund', change: 'modified', subtitle: 'billing.ts',
    lifecycle: { role: 'changed', hops: 1, path: 'POST /refund (likely) → refund', origin: { exact: false, kind: 'route', label: 'POST /refund', chain: ['submit'] } } }
  const sibling = { ...failure, title: 'read stored settings', id: 'sibling' }
  const r: Review = { ...review, nodes: [criterion, sibling, failure, code], edges: [
    { kind: 'proves', from: criterion.id, to: failure.id, certainty: 'host', id: 'p' },
    { kind: 'exercises', from: failure.id, to: code.id, certainty: 'host', id: 'e' },
  ] }
  const d = decide(r)!
  assert.equal(d.verdict, 'hold')
  assert.deepEqual(d.evidenceTarget, { node: failure.id })
  assert.equal(d.scope.criterion?.id, criterion.id)
  assert.match(d.observed, /retry retains the receipt/)
  assert.match(d.observed, /POST \/refund \(likely\)/)
  assert.match(d.nextCheck!, /expected.*actual/i)
  const suggested = decide({ ...r, edges: [r.edges[0]!, { ...r.edges[1]!, certainty: 'model' }] })!
  assert.doesNotMatch(suggested.observed, /POST \/refund/)
  assert.deepEqual(decide({ ...r, edges: [] })?.evidenceTarget, { node: criterion.id })
  assert.equal(decide(r, { ...status, stale: true })?.nextCheck, undefined)
})

test('the merge snapshot cannot say blocked in the panel while the opening says ready', () => {
  const merge = { state: 'clean', head, base: 'main', ci: { state: 'passed', total: 1, running: 0, failed: [] } }
  const show = (m: unknown, s = status) => decide(review, { ...s, merge: m } as ReviewStatus)
  for (const state of ['behind', 'conflicts', 'blocked', 'draft', 'unknown']) {
    assert.notEqual(show({ ...merge, state })?.verdict, 'ready', state)
  }
  assert.equal(show(merge)?.verdict, 'ready')
  assert.notEqual(show({ ...merge, head: 'd'.repeat(40) })?.verdict, 'ready')
  const legacy = { ...status, ci: undefined }
  for (const state of ['none', 'running', 'failed']) {
    assert.notEqual(show({ ...merge, ci: { ...merge.ci, state } }, legacy)?.verdict, 'ready', state)
  }
  assert.equal(show({ ...merge, ci: { ...merge.ci, state: 'failed', failed: ['Ruby'] } }, legacy)?.verdict, 'hold')
})

test('a concrete critical risk leads over a general request for evidence; a rating is not an observed failure', () => {
  const summary = { ...status.assessment!.summary!, deploy: 'risky' as const, why: 'Retries discard valid suggestions. The parser alone cannot see the missing list.' }
  const needs = [{ by: 'change-review' as const, head, base, scores: {}, missing: 'A retry test.', floors: [{ name: 'proof' as const, score: 4, needs: 5 }] }]
  const s = { ...status, needs, assessment: { ...status.assessment!, summary } }
  const d = primaryDecision(review, mixed, s)!
  assert.equal(d.scope.key, 'unit:one')
  assert.match(d.observed, /Retries discard/)
  assert.equal(d.verdict, 'hold')
  const rating = decide(review, { ...status, needs })!
  assert.match(rating.ratingRules![0]!, /proof.*4.*5/i)
  assert.doesNotMatch(rating.headline, /test failed/i)
})

test('the setup retry is tied to the command that failed, not an unrelated file with a missing receipt', () => {
  const ruby = { ...check, id: 'rb', status: 'not-run' as const, title: 'reads the page locale', subtitle: 'locale_test.rb' }
  const other = { ...ruby, id: 'js', title: 'read stored settings', subtitle: 'settings.test.js' }
  const decision = decide({ ...review, nodes: [other, ruby], setupFailed: ['locale_test.rb'] })!
  assert.deepEqual(decision.evidenceTarget, { node: 'rb' })
  assert.match(decision.nextCheck!, /locale_test\.rb/)
  assert.doesNotMatch(decision.nextCheck!, /settings\.test/)
  assert.equal(decide({ ...review, setupFailed: ['not-mapped.rb'] })?.verdict, 'hold')
})

test('a missing test runner is not a defect in the first high-risk unit, and a generic failure names no case', () => {
  const statusFor = (why: string) => ({ ...status, assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, deploy: 'risky' as const, why } } })
  const missing = { ...review, nodes: [{ ...check, status: 'not-run' as const }] }
  const noRunner = primaryDecision(missing, mixed, statusFor("tests were not run: no way to run this repository's tests was found."))!
  assert.doesNotMatch(noRunner.headline, /Reward/)
  assert.match(noRunner.nextCheck!, /retry retains/)
  const noResult = decide(missing, statusFor('Baseline: the runner reported test failures.'))!
  assert.match(noResult.nextCheck!, /rerun/i)
  assert.doesNotMatch(noResult.observed + noResult.nextCheck, /retry retains/)
})

test('a policy score cannot replace the actual limits of the run, even without a separate next check', () => {
  const why = 'Only the instructions changed. No check ran the documented installation.'
  const needs = [{ by: 'change-review' as const, head, scores: {}, floors: [{ name: 'visibility' as const, score: 3, needs: 7 }] }]
  const decision = decide(review, { ...status, needs, assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, why } } })!
  assert.equal(decision.verdict, 'hold')
  assert.match(decision.ratingRules![0]!, /visibility.*3.*7/i)
  assert.match(decision.observed, /documented installation/)
  assert.equal(decision.nextCheck, undefined)
})

test('a policy hold separates the review rule from the test outcome and keeps its own backing evidence', () => {
  const why = 'The retry passed. The read path is untested.'
  const needs: NonNullable<ReviewStatus['needs']> = [{ by: 'change-review', head, base, monitoring: 'unknown',
    scores: { visibility: { score: 3, evidence: 'An alarm would never fire.' }, coverage: { score: 4, evidence: 'Only the write was exercised.' } },
    missing: 'Read back a saved receipt.', floors: [{ name: 'visibility', score: 3, needs: 7 }, { name: 'coverage', score: 4, needs: 5 }] }]
  const s = { ...status, needs, assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, why } } }
  const d = decide(review, s)!
  assert.equal(d.verdict, 'hold')
  assert.match(d.headline, /rule.*monitoring.*unknown/i)
  assert.equal(d.observed, why)
  assert.equal(d.nextCheck, 'Read back a saved receipt.')
  assert.equal(d.ratingRules!.length, 2)
  assert.match(d.ratingRules![0]!, /visibility.*3.*7.*monitoring/i)
  assert.doesNotMatch(d.ratingRules![0]!, /never fire/)
  assert.match(d.ratingRules![1]!, /coverage.*4.*5.*Only the write/i)
  assert.equal(decide({ ...review, nodes: [{ ...check, status: 'failed' }] }, s)!.ratingRules, undefined)
  assert.equal(decide(review, { ...s, stale: true })!.ratingRules, undefined)
  const revised = { ...needs[0]!, scores: { coverage: { score: 9, evidence: 'Different result' } } }
  assert.doesNotMatch(decide(review, { ...s, needs: [revised] })!.ratingRules!.join(' '), /Different result/)
})

test('setup names only a simple dependency from a recognized diagnostic, never raw output or paths', () => {
  const report = (cause: string) => {
    const why = `Baseline: setup failed; tests did not run. the test command could not start here (${cause}).`
    return decide(review, { ...status, assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, why } } })!
  }
  const ruby = report('cannot load such file -- sassc')
  assert.match(ruby.observed, /setup.*`sassc`.*did not run/i)
  assert.equal(ruby.verdict, 'hold')
  assert.match(report("Cannot find module 'renderer'").observed, /`renderer`/)
  for (const cause of ['cannot load such file -- /private/path', 'cannot load such file -- local:private', "Cannot find module 'renderer' in private", 'database "private" does not exist']) {
    assert.doesNotMatch(report(cause).observed, /private/)
  }
})

test('a reported limitation becomes a check, and only a change to instructions gets a walkthrough suggestion', () => {
  const floors = [{ name: 'visibility' as const, score: 3, needs: 7 }]
  const ask = (r: Review, why: string, missing?: string) => decide(r, { ...status,
    assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, why } },
    needs: [{ by: 'change-review', head, scores: {}, floors, missing }],
  })!
  const limits = ask(review, 'Ordinary cleanup passed.', 'The tests cover a clean stop, not what happens when a worker stalls. No full run is available.')
  assert.equal(limits.nextCheck, 'Check what happens when a worker stalls.')
  const instructions = { ...sample.files[0]!, path: 'docs/setup.md', status: 'modified' as const }
  const docs = { ...review, files: [instructions] }
  const why = 'No check ran the documented installation.'
  assert.match(ask(docs, why).nextCheck!, /clean.*setup.*documented/i)
  assert.equal(ask({ ...docs, files: [instructions, { ...instructions, path: 'setup.ts' }] }, why).nextCheck, undefined)
})

test('an explicit implementation section can explain a count-only review but cannot certify it or create a link', () => {
  const change = { ...review.change, title: 'Separate read and write models', description: 'Previously both roles had to use the same provider.\n\n**What**\n- `settings` stores one model for each role.\n\n## Validation\nAll tests passed.' }
  const r = { ...review, change, story: [{ ...goal, text: 'A code change told below as 13 units.' }] }
  const context = briefContext(r, noIssues, r.story)
  assert.equal(context.change, 'Author’s description: `settings` stores one model for each role.')
  assert.equal(context.step, null)
  assert.equal(decide({ ...r, nodes: [{ ...check, status: 'failed' }] })?.verdict, 'hold')
  for (const description of ['## Validation\n## What\n`parser` passes.', '```md\n## What\n`parser` changes.\n```', '<!--\n**What**\n`parser` changes.\n-->']) {
    assert.equal(briefContext({ ...r, change: { ...change, description } }, noIssues, r.story).change, null)
  }
})

test('a setup error is more informative than a partial scan; a negative test statement is not an observed failure', () => {
  const explain = (why: string) => ({ ...status, assessment: { ...status.assessment!, summary: { ...status.assessment!.summary!, why, deploy: null } } })
  const setup = decide({ ...review, notices: ['The call-graph scan stopped early.'] }, explain('Baseline: setup failed; tests did not run. Cannot load private details.'))!
  assert.match(setup.observed, /setup/i)
  assert.doesNotMatch(setup.observed, /private details/)
  assert.notEqual(setup.verdict, 'ready')
  for (const why of ['No test failed.', 'What if the test failed?', 'We have not reproduced a failure.']) {
    assert.doesNotMatch(decide(review, explain(why))?.headline ?? '', /observed a failure/)
  }
})

test('a carried result, an unavailable check or a conflicting revision cannot sound ready', () => {
  for (const s of [
    { ...status, carried: { from: 'f'.repeat(40), why: 'rebased' } },
    { ...status, code: { behind: 0, conflict: true, base: 'main' } },
    { ...status, ci: { head, state: 'unavailable' as const, total: 0, running: 0, failed: [] } },
    { ...status, ci: { head, state: 'failed' as const, total: 1, running: 0, failed: [] } },
  ]) assert.notEqual(decide(review, s)?.verdict, 'ready')
})

test('test helpers and file headers are not cases; a real skipped case still needs evidence', () => {
  const helpers = ['setup', 'cart.test.ts'].map((title) => ({ ...check, id: title, title, status: undefined, supports: [] }))
  const cases = [...helpers, check]
  assert.equal(decide({ ...review, nodes: cases })!.verdict, 'ready')
  const pending = { ...check, id: 'absent', status: 'not-run' as const }
  const nodes = [...cases, pending]
  assert.deepEqual(decide({ ...review, nodes })?.evidenceTarget, { node: pending.id })
  const tests = evidenceLines({ nodes, models: [], seen: new Set(), status: status.assessment, assessment: null, parts: [] })[0]!
  assert.equal(tests.text, '1 passes · 1 without a result')
})

test('a generic line count or a host-generated inventory is not an explanation of behavior', () => {
  const step = { ...related, text: 'Adds `read`, 1 line.' }
  const first = { ...goal, text: 'A code change with no condition in front of it, touching code, test, docs, told below as 57 units.' }
  assert.equal(briefContext(review, noIssues, [first, step]).change, null)
})

test('a recorded run error survives no mapped tests; a stale range or a confirmed failure still comes first', () => {
  const noMapping = { ...review, nodes: [], runnerErrors: 63 }
  const incomplete = decide(noMapping)!
  assert.equal(incomplete.verdict, 'hold')
  assert.match(incomplete.observed, /63 errors/)
  assert.equal(incomplete.evidenceTarget, null)
  assert.equal(decide(noMapping, { ...status, stale: true })?.verdict, 'waiting')
  const red = { ...status, ci: { head, state: 'failed' as const, total: 1, running: 0, failed: ['Ruby'] } }
  assert.match(decide(noMapping, red)!.observed, /Ruby/)
  assert.match(decide({ ...noMapping, runnerErrors: 1 })!.observed, /1 error\b/)
  assert.doesNotMatch(decide({ ...noMapping, runnerErrors: 0 })!.observed, /0 errors/)
})

function longReview() {
  const code = sample.nodes.find((node) => node.kind === 'code')!
  const nodes = Array.from({ length: 37 }, (_, i) => ({ ...code, id: `n${i}`, unit: `u${i}`, title: `definition${i}`,
    attention: { tier: 'worth-a-look' as const, rank: i + 1, reasons: ['Inspect'] } }))
  const steps = nodes.map(({ id, unit }, i) => ({ ...(i === 20 ? related : unrelated), unit, id: `part${i}`, focus: [id], level: i === 4 ? 'high' as const : 'mid' as const }))
  return { ...review, nodes: [...nodes, check], story: [goal, ...steps] }
}

test('a 38-entry comparison caps the guided walk at 15 steps, keeping high risks and the requested implementation', () => {
  const fixture = longReview()
  const memory = createReviewMemory(memoryStorage())
  const session = createSession(fixture, memory)
  const get = session.getState
  const press = (key: string) => pressKey(get(), { key, shift: false, alt: false }, { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} })
  const pager = () => {
    const { walk, story } = get()
    return pagerOf({ steps: walk.steps, step: walk.index, seen: story.seen, away: awayFrom(story), pending: '' })
  }
  const expected = [goal.id, ...Array.from({ length: 13 }, (_, i) => `part${i}`), 'part20']
  assert.equal(get().view.story.length, 38, 'every ID stays addressable')
  assert.deepEqual(get().walk.steps.map(({ id }) => id), expected)
  assert.ok(showsBrief(get()))
  press('ArrowRight')
  assert.equal(get().view.story[get().story.step]?.id, 'part0')
  assert.equal(pager().label, 'Step 2 of 15')
  assert.equal(pager().next, true)
  press('End')
  assert.equal(get().view.story[get().story.step]?.id, 'part20')
  assert.deepEqual(get().focus, ['n20'], 'unfold the actual destination')
  assert.equal(pager().label, 'Step 15 of 15')
  assert.equal(pager().next, false)
  press('ArrowRight')
  assert.deepEqual(get().story.seen, [goal.id, 'part0', 'part20'])
  assert.deepEqual([...get().seen].sort(), ['n0', 'n20'])
  assert.equal(memory.getState().of(fixture).progress?.totalSteps, 15)
  press('Home')
  assert.ok(showsBrief(get()))
  assert.equal(pager().positions.length, 15)
  assert.equal(pager().positions.at(-1)?.title, related.title)
})

test('the pending scan is also short and yields to the assessment without carrying its unrelated first caller', () => {
  const fixture = longReview()
  const raw = fixture.story.map(({ unit, level, ...step }) => step)
  const pending = { ...fixture, story: raw }
  const session = createSession(pending, createReviewMemory(memoryStorage()))
  assert.deepEqual(session.getState().walk.steps.map(({ id }) => id), [goal.id, 'part20'])
  assert.deepEqual(session.getState().story.seen, [goal.id])
  session.getState().adopt(fixture)
  assert.equal(session.getState().walk.steps.length, 15)
  assert.ok(session.getState().walk.steps.some(({ id }) => id === 'part4'))
  assert.equal(session.getState().walk.steps.at(-1)?.id, 'part20')
  session.getState().walkTo(14)
  assert.deepEqual(session.getState().focus, ['n20'])
  assert.deepEqual(session.getState().story.seen, [goal.id, 'part20'])
})

test('voice and workspace commands follow the capped guided stops while named links still open any off-guide topic', () => {
  const fixture = longReview()
  const id = `change:${fixture.change.project}:${fixture.change.item}`
  const session = createSession({ ...fixture, id }, createReviewMemory(memoryStorage()))
  const unregister = registerActiveReviewSession({ reviewId: id, session, place: 'topic', shown: shownPlaces(null) })
  const route = { kind: 'review-workspace' as const, family: 'view' as const, id, head, layer: fixture.change.item }
  const number = (number: number) => actOnReviewWorkspace(session, { ...route, op: 'number', number }, () => true)
  const expected = [goal.id, ...Array.from({ length: 13 }, (_, i) => `part${i}`), 'part20']
  try {
    assert.deepEqual(readActiveReviewState(id)?.stepOrder, expected)
    assert.equal(number(16), undefined)
    assert.equal(number(15)?.state.step, 'part20')
    assert.equal(readActiveReviewState(id)?.step, 15)
    assert.equal(number(1)?.state.step, goal.id)
    assert.ok(applyVoiceReviewCursor({ type: 'reviewCursor', reviewId: id, step: 15 }))
    assert.deepEqual(session.getState().focus, ['n20'])
    assert.equal(actOnReviewWorkspace(session, { ...route, op: 'first' }, () => true)?.state.step, goal.id)
    assert.equal(actOnReviewWorkspace(session, { ...route, op: 'last' }, () => true)?.state.step, 'part20')
    assert.ok(applyVoiceReviewCursor({ type: 'reviewCursor', reviewId: id, stepId: 'part35' }))
    assert.deepEqual(readActiveReviewState(id)?.stepOrder, expected)
    assert.equal(readActiveReviewState(id)?.totalSteps, 15)
    assert.equal(readActiveReviewState(id)?.stepId, 'part20')
    assert.equal(session.getState().walk.detail?.id, 'part35')
    const detail = actOnReviewWorkspace(session, { ...route, op: 'step', target: 'part35' }, () => true)!.state
    assert.equal(detail.stepNumber, null)
    assert.deepEqual(detail.stepIds, ['part35'])
    assert.equal(number(15)?.state.step, 'part20')
    assert.equal(session.getState().walk.detail, null)
    assert.deepEqual(session.getState().story.seen, [goal.id, 'part20', 'part35'])
  } finally { unregister() }
})

test('an explicit off-guide detail is a short trip back to the brief; a detour and a new assessment do not spend extra visits', () => {
  const fixture = longReview()
  const session = createSession(fixture, createReviewMemory(memoryStorage()))
  const get = session.getState
  traceStep(session, get().view.stepOf.part35!)
  assert.equal(get().walk.steps.length, 15)
  assert.equal(get().walk.detail?.id, 'part35')
  assert.equal(get().walk.index, 0)
  get().reach(check.id)
  get().step(-1)
  assert.ok(showsBrief(get()))
  assert.equal(get().walk.steps.length, 15)
  assert.deepEqual(get().story.seen, [goal.id, 'part35'])
  get().adopt({ ...fixture, story: fixture.story.filter(({ id }) => id !== 'part20') })
  assert.equal(get().walk.steps.length, 15)
  assert.ok(get().walk.steps.some(({ id }) => id === 'part4'), 'high risk stays in the capped guide')
  assert.ok(get().walk.steps.some(({ id }) => id === 'part13'), 'the next unit fills the freed slot')
  get().walkTo(5)
  assert.deepEqual(get().focus, ['n4'])
  assert.deepEqual([...get().seen].sort(), ['n35', 'n4'])
})

test('nested topics remember the guide across history and resume; digits and Home restore the actual brief even with code open', () => {
  const fixture = longReview()
  const memory = createReviewMemory(memoryStorage())
  const session = createSession(fixture, memory)
  const get = session.getState
  const press = (key: string) => pressKey(get(), { key, shift: false, alt: false }, { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} })
  get().walkTo(14)
  get().goTo(get().view.stepOf.part30!)
  get().goTo(get().view.stepOf.part35!)
  get().historyBack()
  assert.equal(get().walk.detail?.id, 'part30')
  assert.equal(get().walk.index, 14)
  const saved = memory.getState().of(fixture).progress!
  assert.deepEqual([saved.step, saved.currentStep, saved.totalSteps], ['part20', 15, 15])
  const resumed = createSession(fixture, memory, get().placeNow())
  resumed.getState().back()
  assert.deepEqual(resumed.getState().focus, ['n20'])
  get().historyForward()
  assert.equal(get().walk.detail?.id, 'part35')
  get().walkTo(14)
  assert.equal(get().walk.detail, null)
  assert.deepEqual(get().focus, ['n20'])
  for (const key of ['Home', 'b', 'ArrowLeft']) {
    get().walkTo(0)
    get().goTo(get().view.stepOf.part35!)
    get().openCode()
    assert.ok(get().code)
    press(key)
    assert.ok(showsBrief(get()), key)
  }
  assert.deepEqual(get().story.seen, [goal.id, 'part20', 'part30', 'part35'])
})

test('an updated assessment anchors a topic by id and falls back to the brief if that stop disappears', () => {
  const fixture = longReview()
  const session = createSession(fixture, createReviewMemory(memoryStorage()))
  const get = session.getState
  get().walkTo(14)
  get().goTo(get().view.stepOf.part18!)
  const reordered = { ...fixture, story: [goal, ...fixture.story.slice(1).reverse()] }
  get().adopt(reordered)
  assert.equal(get().walk.detail?.id, 'part18')
  assert.equal(get().walk.steps[get().walk.index]?.id, 'part20')
  get().adopt({ ...reordered, story: reordered.story.filter(step => step.id !== 'part20') })
  assert.equal(get().walk.detail?.id, 'part18')
  assert.equal(get().walk.index, 0)
  get().back()
  assert.ok(showsBrief(get()))
  assert.deepEqual(get().story.seen, [goal.id, 'part18'])
})

test('graph from the opening and back does not mark details as read or change the chosen mode', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  const read = () => [session.getState().story.seen, [...session.getState().seen]]
  const before = read()
  assert.equal(session.getState().leave(), true)
  assert.equal(session.getState().story.whole, true)
  session.getState().back()
  assert.equal(session.getState().story.whole, false)
  assert.equal(session.getState().mode, 'story')
  assert.deepEqual(read(), before)
})

test('ReviewBrief: every navigation edge for three details agrees with the model, including return from the opening map', () => {
  const nodes = sample.nodes.filter((node) => node.kind === 'code').slice(0, 4)
  const story = [
    goal,
    ...nodes.slice(0, 2).map(({ id }) => ({ ...related, id: `step-${id}`, unit: id, focus: [id] })),
    { ...related, id: `step-${nodes[2]!.id}`, unit: undefined, focus: [nodes[2]!.id] },
  ]
  const second = nodes[1]!
  const test = { ...check, title: 'Saved settings preserve explicit false', change: 'added' as const, supports: [],
    status: 'proves-change' as const, testContrast: { kind: 'revert' as const, symbol: 'read' } }
  const fixture: Review = { ...review, nodes: [...nodes, test], story, change: { ...review.change, files: 2 },
    edges: [{ id: 'proof', certainty: 'host', kind: 'exercises', from: test.id, to: second.id }],
    observations: [second, test].map(n => ({ node: n.id, line: n.anchors[0]!.startLine, side: 'added', text: 'Reads settings.' })),
  }
  const paths: string[][] = [[]]
  const reached = new Set<string>()
  for (const path of paths) {
    const session = createSession(fixture, createReviewMemory(memoryStorage()))
    let step = 0
    let anchor = 0
    let away = 'here'
    let returned = false
    let reference = false
    let alternate = false
    const seen = new Set([0])
    for (const action of path) {
      const s = session.getState()
      reference = action === 'reference'
      if (action === 'choose') {
        alternate = !alternate
        selectExample(session, test, Number(alternate))
      } else if (action === 'map') { s.leave(); away = 'map' }
      else if (action === 'evidence' || reference) {
        s.reach(nodes[3]!.id)
        away = 'evidence'
        if (reference) {
          assert.equal(session.getState().story.step, step)
          assert.deepEqual(session.getState().story.seen, s.story.seen)
          assert.deepEqual(session.getState().focus, [nodes[3]!.id])
        }
      }
      else if (action === 'back') { s.back(); step = anchor; away = 'here'; returned = true }
      else if (action === 'next') {
        anchor = Math.min(anchor + 1, 2)
        step = anchor; seen.add(step); away = 'here'; s.step(1)
      } else if (action === 'previous') {
        if (away === 'here' && step === anchor) anchor = Math.max(anchor - 1, 0)
        step = anchor; seen.add(step); away = 'here'; s.step(-1)
      } else {
        step = Number(action); seen.add(step); away = 'here'
        if (step === 3) s.goTo(step)
        else { anchor = step; s.walkTo(anchor) }
      }
    }
    const s = session.getState()
    assert.equal(showsBrief(s), step === 0 && away === 'here', path.join('/'))
    assert.equal(s.story.step, step)
    assert.equal(s.walk.index, anchor, path.join('/'))
    assert.equal(s.walk.detail?.id, step === 3 ? story[3]!.id : undefined)
    assert.equal(awayFrom(s.story), step !== anchor || away !== 'here')
    assert.deepEqual(s.walk.steps.map(({ id }) => id), story.slice(0, 3).map(s => s.id))
    const pager = pagerOf({ steps: s.walk.steps, step: s.walk.index, seen: s.story.seen, away: awayFrom(s.story), pending: '' })
    assert.equal(pager.label, step !== anchor || away !== 'here' ? `Back to step ${anchor + 1}` : `Step ${anchor + 1} of 3`)
    assert.deepEqual(pager.positions.map(p => p.seen), [true, seen.has(1), seen.has(2)])
    assert.deepEqual(new Set(s.story.seen), new Set([...seen].map((i) => story[i]!.id)))
    assert.deepEqual([...s.seen].sort(), [...seen].flatMap((i) => story[i]!.focus).sort())
    assert.equal(s.exampleChoice?.index ?? 0, Number(alternate), path.join('/'))
    const key = [step, anchor, away, returned, reference, alternate, ...[...seen].sort()].join(':')
    if (reached.has(key)) continue
    reached.add(key)
    const actions = ['0', '1', '2', '3', 'evidence', 'previous', 'next']
    if (away === 'here') actions.push('reference')
    if (away === 'here' && step === 0) actions.push('choose')
    if (away !== 'map') actions.push('map')
    if (step !== anchor || away !== 'here') actions.push('back')
    for (const action of actions) paths.push([...path, action])
  }
  assert.equal(reached.size, 384)
})

test('a large diff indexes file paths once, with configuration-only changes still pointing to the right models', () => {
  let reads = 0
  const files = Array.from({ length: 2000 }, (_, index) => ({ status: 'added' as const, get path() { reads++; return `file${index}.ts` } }))
  const models = changedModels([...files, { path: 'Safety.cfg', status: 'modified' }, { path: 'Safety.tla', status: 'unchanged' }])
  assert.deepEqual(models, ['Safety.tla'])
  assert.ok(reads <= 4 * files.length, `read ${reads} paths for ${files.length} files`)
})

test('a direct trace unfolds the actual definition before choosing its step, without visiting the rest', () => {
  const nodes = Array.from({ length: 120 }, (_, i) => ({ ...sample.nodes.find((n) => n.kind === 'code')!, id: `def${i}`, unit: `unit${i}`, title: `example${i}`, attention: { tier: 'worth-a-look' as const, rank: i + 1, reasons: ['Inspect'] } }))
  const story = [goal, ...nodes.map(({ id, unit }) => ({ ...related, unit, id: `walk-${id}`, focus: [id] }))]
  const session = createSession({ ...review, nodes, story }, createReviewMemory(memoryStorage()))
  const initial = session.getState()
  const hidden = nodes.find(({ id }) => initial.view.foldOf[id])!
  assert.ok(hidden)
  const step = `walk-${hidden.id}`
  traceStep(session, initial.view.stepOf[step]!)
  const after = session.getState()
  assert.equal(after.view.story[after.story.step]?.id, step)
  assert.ok(after.focus.includes(hidden.id))
  assert.deepEqual(after.story.seen, [goal.id, step])
  assert.deepEqual([...after.seen], [hidden.id])
})

test('an explicitly named step outranks an earlier mention; questions still target the first relevant step', () => {
  const example = JSON.parse(readFileSync(new URL('../../packages/change-review/skills/change-review/examples/units.json', import.meta.url), 'utf8')) as Units
  const count = 500
  const units = Array.from({ length: count }, (_, i) => ({ ...example.units[0]!, id: `unit${i}` }))
  let visits = 0
  const nodes = units.map(({ id }) => ({ id, get unit() { visits++; return id } }))
  const steps = [goal, { ...unrelated, focus: [nodes[0]!.id] }, ...units.map(({ id }) => ({ ...related, unit: id, id }))]
  const r = whatMatters(review, { story: '', summary: status.assessment!.summary!, units: { ...example, units } }, steps, nodes)
  assert.deepEqual(r.questions, { count: 1, step: 2 })
  assert.deepEqual(r.units.map((entry) => entry.step), units.map((_, index) => index + 2))
  assert.ok(visits <= 5 * count, `visited ${visits} nodes for ${count} units`)
})

const mixed: WhatMatters = { ...noIssues, units: [{ key: 'one', text: unrelated.title, level: 'high', critical: true, step: 1, node: null, asks: 'What about rewards?' }] }

test('lead with the requested behavior, not the first code path; intent cannot change the evidence', () => {
  for (const story of [[goal, unrelated, related], [goal, related, unrelated]]) {
    const context = briefContext(review, mixed, story)
    assert.equal(context.request, 'Read stored settings consistently.')
    assert.equal(context.change, 'Board and user settings use `StoredSettings`.')
    assert.equal(story[context.step!]!.id, related.id)
    const failed = { ...review, story, nodes: [{ ...check, status: 'failed' as const }] }
    assert.equal(primaryDecision(failed, mixed, status)?.verdict, 'hold')
    assert.deepEqual(primaryDecision(failed, mixed, status)?.evidenceTarget, { node: check.id })
  }
  const unlinked = { ...review, change: { ...review.change, title: 'Refund invoices', description: '' } }
  assert.equal(briefContext(unlinked, mixed, review.story).step, null)
})

test('an issue ID and a coincidental verb must not redirect a settings change to SQL logging', () => {
  const old = { ...review, change: { ...review.change, title: 'A stored "true" setting reads as false', description: 'Issue ID: example #70\n\nRead stored settings consistently.' } }
  const sql = { ...unrelated, title: 'Repeated reads are counted in sampled jobs', text: 'Query logging is limited per scope.' }
  const stored = { ...related, title: 'Four models share rules for reading stored preferences' }
  const steps = [goal, sql, { ...unrelated, title: 'Visibility is stored separately' }, stored, { ...unrelated, title: 'Settings lists are removed' }]
  const context = briefContext(old, noIssues, steps)
  assert.equal(context.request, 'Read stored settings consistently.')
  assert.equal(context.step, 3)
  assert.equal(briefContext({ ...old, change: { ...old.change, description: '' } }, noIssues, steps).step, 3)
})

test('the example is the visible request but the description still identifies the feature across unrelated work', () => {
  const change = { ...review.change, title: 'A stored "true" setting reads as false',
    description: 'Users, topics, boards, and categories read missing settings from their model defaults. Stored `"true"` works like `true`, including for profile email privacy.' }
  const sql = { ...unrelated, title: 'Repeated reads are counted within sampled requests and jobs', text: '`RepeatedQueryLog` limits the work per scope.' }
  const prefs = { ...related, title: 'Four models share rules for reading stored preferences', text: 'Board, category, topic and user settings use `StoredSettings`.' }
  const steps = [goal, sql, { ...unrelated, title: 'The account uses stored visibility' }, prefs,
    { ...unrelated, title: 'Local settings lists are removed', text: 'Controllers still call `Topic.selectable_settings`, and user profile settings filter a class-level list.' }]
  const result = briefContext({ ...review, change }, noIssues, steps)
  assert.match(result.request, /email privacy/)
  assert.equal(result.step, 3)
  assert.equal(result.change, prefs.text)
})

test('the goal is never a code fence, template, test claim or checklist', () => {
  const title = 'Keep stored settings consistent'
  for (const description of ['## Validation\nPassed every test', '```js\nwindow.confirm()\n```', '## Checklist\n- [x] Approved', 'Issue ID: project #1\n<!-- template -->', '**Tests**\nEverything passed.']) {
    const r = { ...review, change: { ...review.change, title, description } }
    assert.equal(briefContext(r, noIssues, r.story).request, title)
  }
})

test('a shared implementation detail beats repeating a package request, and jumps to the code, not the manifest', () => {
  const r = { ...review, change: { ...review.change, title: 'Move graph screens to Canvas 7', description: '' } }
  const manifest = { ...unrelated, title: 'Request Canvas 7 for graph screens', text: '`package.json` requests Canvas 7.' }
  const colors = { ...related, title: 'The graph uses the new color API', text: '`Graph` passes the app theme to `setTheme`.' }
  const does = 'Both views pass their theme through `setTheme`. The camera reads viewport dimensions.'
  const context = briefContext(r, { ...noIssues, does }, [goal, manifest, colors])
  assert.equal(context.change, 'Both views pass their theme through `setTheme`.')
  assert.equal(context.step, 2)
  const offTopic = { ...colors, title: 'Change the admin panel', text: 'Admin uses `setTheme`.' }
  assert.notEqual(briefContext(r, { ...noIssues, does }, [goal, manifest, offTopic]).step, 2)
})

test('a concrete mechanism is not demoted simply because it begins with a name', () => {
  const r = { ...review, change: { ...review.change, title: 'Keep price labels in the selected currency', description: '' } }
  const step = { ...related, title: 'Price labels keep their currency', text: '`render` uses the saved currency for the amount.' }
  assert.equal(briefContext(r, noIssues, [goal, step]).change, step.text)
})

test('shared articles and conjunctions cannot turn an unrelated unit into a trace', () => {
  const r = { ...review, change: { ...review.change, title: 'Refund the payment and restore access', description: '' } }
  const order = { ...unrelated, title: 'The inventory and order history', text: 'Check the warehouse for stock.' }
  const result = briefContext(r, noIssues, [goal, order, related])
  assert.equal(result.step, null)
  assert.equal(result.change, null)
})

test('a readable unit title beats a setup detail and a template spec does not replace the request', () => {
  const menu = { ...related, title: 'Backing out uses the current menu position', text: '`Menu.build` creates the options for the acting character.' }
  const request = { ...review, change: { ...review.change, description: '', title: 'Back out of the menu even during animation' }, spec: sample.spec }
  const result = briefContext(request, noIssues, [goal, unrelated, menu])
  assert.equal(result.request, request.change.title)
  assert.equal(result.change, menu.title)
  assert.equal(result.step, 2)
})

test('first view offers the evidence and the separate high risk without requiring a tour; reading it changes nothing', () => {
  const failed = { ...review, nodes: [{ ...check, status: 'failed' as const }] }
  const session = createSession(failed, createReviewMemory(memoryStorage()))
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const current = session.getState()
  assert.equal(showsBrief(current), true)
  const page = createElement(DecisionPage, { matters: mixed, status, decision: primaryDecision(failed, mixed, status, current.view.story), ask: null, left: 300 })
  const html = renderToStaticMarkup(createElement(StageProvider, { value: stage, children: page }))
  assert.match(html, /Read stored settings consistently/)
  assert.match(html, /retry retains the receipt/)
  assert.match(html, /Reward receipt/)
  assert.match(html, /Open test/)
  assert.match(html, /Walk through the change/)
  assert.match(html, /Step 1 of 3/)
  assert.doesNotMatch(html, /All tests pass|Safe to merge/)
  assert.equal(session.getState(), current)
  for (const visit of [() => current.reach(check.id), () => current.leave(), () => current.goTo(1), () => current.setMode('roam'), () => current.setLook('code')]) {
    visit()
    assert.equal(showsBrief(session.getState()), false)
    session.getState().setMode('story')
    assert.equal(showsBrief(session.getState()), true)
  }
})
