import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SourceTextModule, SyntheticModule } from 'node:vm'
import { createElement as el } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChangeAssessment } from '#shared/review/assessment.ts'
import { IDLE_STATUS } from '#shared/review/status.ts'
import type { Review, ReviewComparison, ReviewNode } from '#shared/review/types.ts'
import { escapeReview } from '../src/features/review/entry.ts'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { DecisionPage } from '../src/features/review/panel/DecisionPage.tsx'
import { comparisonOf, inspectSide, selectExample } from '../src/features/review/panel/comparison.ts'
import { defense, reviewOpening } from '../src/features/review/panel/defense.ts'
import { comparisonScope, investigationPrompt, primaryDecision } from '../src/features/review/panel/investigate.ts'
import { startInvestigation, type AskReview } from '../src/features/review/panel/ask.ts'

const head = 'a'.repeat(40), base = 'b'.repeat(40)
const code: ReviewNode = { id: 'code', kind: 'code', change: 'modified', title: 'expired', subtitle: 'src/time.ts', summary: '', position: { x: 0, y: 0 },
  anchors: (['deleted', 'added'] as const).map(side => ({ side, startLine: 1, endLine: 5, hash: head, fileId: 'code' })) }
const example: ReviewNode = { ...code, kind: 'test', id: 'check', subtitle: 'test/time.test.ts', title: 'expired invoices stop accepting payments after midnight',
  status: 'proves-change', anchors: [{ ...code.anchors[1]!, fileId: 'check' }], testContrast: { kind: 'revert', symbol: 'expired' } }
const pair: ReviewComparison = { kind: 'rule', subject: 'days', choices: [
  { input: '7', before: 'False', after: 'True' }, { input: '6', before: 'False', after: 'False' },
], why: 'The deadline now includes day seven.', base: { node: 'code', line: 2 }, head: { node: 'code', line: 4 } }
const review: Review = { version: 1, id: 'pr:acme/store/17', snapshot: 'snap', change: { project: 'acme/store', item: '#17', title: 'Stop payments on expired invoices', head, base, branch: '', files: 2, additions: 2, deletions: 2 },
  nodes: [code, example], files: [code, example].map(n => ({ id: n.id, path: n.subtitle!, status: 'modified', additions: 1, deletions: 1, binary: false, summarized: false })),
  edges: [], story: [{ id: 'opening', kind: 'outcome', focus: [], criteria: [], title: 'Payment deadline', text: 'Invoices expire after seven days.' }],
  observations: [{ node: 'code', side: 'added', line: 4, text: 'The deadline includes day seven.', comparison: pair }],
  notices: [], spec: null, summary: '' }
const assessment: ChangeAssessment = { head, summary: { range: { base, head }, storyBy: 'model', level: 'mid', critical: false, needsYou: 0, worthALook: 1, safe: 0, at: '' },
  story: '', units: null, blind: null, triage: null, progress: null, nodes: [] }
const status = { ...IDLE_STATUS(review.id), state: 'ready' as const, head, startsAt: base }
const matters = { does: null, units: [], questions: { count: 0, step: null } }
function reader(item: Review, stale = false, ask: AskReview | null = null, Page = DecisionPage) {
  const session = createSession(item, createReviewMemory(memoryStorage()))
  session.getInitialState = session.getState // Server render the actual state after each input and code visit.
  const current = { ...status, stale }
  const plan = defense(item, item.story, current, assessment)
  const decision = primaryDecision(item, matters, current)
  const opening = reviewOpening(item, plan, assessment, decision)
  const comparison = comparisonOf(item, plan, opening, assessment)
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const render = () => renderToStaticMarkup(el(StageProvider, { value: stage, children: el(Page, { matters, decision, status: current, assessment, ask, left: 240 }) }))
  return { session, comparison, render, decision }
}

// A window can keep earlier helpers while a safe reload waits for a draft. Link real browser ESM:
// a normal static test import can't reproduce a rejected lazy screen, and mocking globals leaks to other tests.
test('the lazy brief still opens with earlier review helpers and never offers an unsupported agent action', async () => {
  const page = new URL('../src/features/review/panel/DecisionPage.tsx', import.meta.url)
  const { transformWithOxc } = await import('vite')
  const { code: js } = await transformWithOxc(await readFile(page, 'utf8'), fileURLToPath(page), { jsx: { runtime: 'automatic' } })
  const screen = new SourceTextModule(js)
  await screen.link(async id => {
    const module = await import(id.startsWith('.') ? new URL(id, page).href : id)
    const names = Object.keys(module).filter(key => key !== 'comparisonScope' && key !== 'reviewOpening')
    return new SyntheticModule(names, function () {
      for (const name of names) this.setExport(name, module[name])
    })
  })
  await screen.evaluate()
  const Page = (screen.namespace as { DecisionPage: typeof DecisionPage }).DecisionPage
  const current = reader({ ...review, observations: [], nodes: [code] }, false, async () => assert.fail('unexpected ask'), Page)
  const html = current.render()
  assert.ok(html.includes(review.change.title))
  assert.match(html, /Review actions/)
  assert.doesNotMatch(html, /Ask agent for an example/)
})

test('the change and its consequences orient the reader before the controls, even with no usable description', () => {
  const summary = 'At seven days the old rule still accepted the invoice. The new rule rejects it.'
  const item = { ...review, change: { ...review.change, description: review.change.title },
    observations: [{ ...review.observations![0]!, comparison: { ...pair, summary } }] }
  const { render } = reader(item)
  const markup = render().split('Sources and checks')[0]!
  assert.match(markup, /role="heading"[^>]*>Stop payments on expired invoices<\//)
  assert.equal(markup.split(review.change.title).length, 2)
  assert.ok(markup.indexOf(summary) > markup.indexOf(review.change.title))
  assert.ok(markup.indexOf(summary) < markup.indexOf('aria-pressed'))
  assert.ok(!reader(item, true).render().includes(summary))
})

test('changing the input selects a computed example, not a new decision, step or run', () => {
  const { session, render, comparison } = reader(review)
  assert.equal(comparison?.kind, 'rule')
  const { walk, story, seen } = session.getState()
  assert.match(render(), /Calculated from code/)
  assert.match(render(), /aria-pressed="true"[^>]*>7</)
  assert.match(render(), /False.*True/s)
  selectExample(session, pair, 1)
  assert.match(render(), /aria-pressed="true"[^>]*>6</)
  assert.match(render(), /False.*False/s)
  for (const side of ['base', 'head'] as const) {
    inspectSide(session, pair, side, review.snapshot)
    const state = session.getState()
    assert.equal(state.code, 'code')
    assert.equal(state.codeFact?.line, pair[side].line)
    assert.equal(state.codeFact?.side, side === 'base' ? 'deleted' : 'added')
    assert.equal(state.walk, walk)
    assert.equal(state.story, story)
    selectExample(session, pair, 0)
    assert.equal(session.getState().exampleChoice?.index, 1, 'a hidden input cannot change the source citation')
    escapeReview(state, () => assert.fail('closed the review'))
    assert.equal(session.getState().codeFact, undefined)
    assert.match(render(), /aria-pressed="true"[^>]*>6</)
  }
  assert.equal(seen.size, 0)
  assert.deepEqual(session.getState().investigations.getState().entries, [])
  assert.equal(session.getState().review, review)
  session.getState().adopt({ ...review, snapshot: 'new' })
  assert.equal(session.getState().exampleChoice, undefined)
  inspectSide(session, pair, 'base', 'snap')
  assert.equal(session.getState().code, null)
})

test('text and boolean examples are distinguishable and changing an input never invents a test expectation', () => {
  const setting = { ...pair, subject: 'show city', choices: [
    { input: '"true"', before: 'Off', after: 'On', expectation: 'city present' },
    { input: 'true', before: 'On', after: 'On' },
  ] }
  const { session, render } = reader({ ...review, observations: [{ ...review.observations![0]!, comparison: setting }] })
  assert.match(render(), /Text “true”/)
  assert.match(render(), /Boolean true/)
  assert.match(render(), /Show city: Off/)
  assert.match(render(), /Show city: On/)
  assert.match(render(), /city present/)
  selectExample(session, setting, 1)
  assert.doesNotMatch(render(), /city present/)
  assert.match(render(), /No assertion for this input/)
})

test('a host which supplies only a typed rule still explains the original problem before the user tries inputs', () => {
  const title = 'A stored "true" option is ignored'
  const check = { ...example, title: 'a stored true option shows the account city to visitors', status: 'not-run' as const }
  const setting = { ...pair, subject: 'show city', choices: [
    { input: '"true"', before: 'Off', after: 'On', expectation: 'city present' },
    { input: 'true', before: 'On', after: 'On' },
  ] }
  const item: Review = { ...review, change: { ...review.change, title }, nodes: [code, check],
    observations: [{ node: check.id, line: 2, side: 'added', text: 'expected city', comparison: setting,
      question: { text: 'Who sees the city?', quoted: 'true' } }] }
  const { session, comparison, render } = reader(item)
  assert.equal(comparison, setting)
  for (const i of [0, 1]) {
    selectExample(session, setting, i)
    const opening = render().split('aria-pressed')[0]!
    assert.match(opening, /role="heading"[^>]*>A stored &quot;true&quot; option is ignored</)
    assert.match(opening, /boolean true as on[^.]+text “true” as off\. The new rule reads both as on\./)
    assert.ok(opening.includes(check.title))
    assert.ok(opening.indexOf('boolean true as on') < opening.indexOf(check.title))
    assert.doesNotMatch(opening, /Invoices expire/)
  }
  // A page expectation belongs only to the original input. The explanation should still
  // make sense after selecting the control value, without claiming either page was seen.
  const withExpectation = { ...setting, expectation: 'The profile test expects the account’s city to appear.' }
  const sample = (comparison: ReviewComparison) => reader({ ...item,
    observations: [{ ...item.observations![0]!, comparison }] })
  const current = sample(withExpectation)
  selectExample(current.session, withExpectation, 1)
  const opening = current.render().split('aria-pressed')[0]!
  assert.match(opening, /reads both as on\..*“show city”[^.]*text “true”[^.]*profile test expects the account’s city to appear\./s)
  assert.match(current.render(), /No assertion for this input/)
  const different = sample({ ...withExpectation, choices: [setting.choices[0]!, { input: 'true', before: 'On', after: 'Off' }] })
  assert.match(different.render(), /old rule reads it as off\. The new rule reads it as on\./)
})

test('a partial inventory offers a concrete rule relevant to the request, not one from another package', () => {
  const sparse = { ...review, change: { ...review.change, files: 100_000, title: 'Invoices expire after seven days' } }
  assert.equal(reader(sparse).comparison?.kind, 'rule')
  assert.match(reader(sparse).render(), /cited rule only/i)
  assert.equal(reader({ ...sparse, change: { ...sparse.change, title: 'Update the landing page' } }).comparison, null)
})

test('a model comparison is clearly distinct from a calculation; stale or missing references are withheld', () => {
  const prediction = { ...pair, kind: 'prediction' as const, subject: 'Does the customer owe a fee?' }
  const item = { ...review, observations: [], prediction }
  const { render, decision } = reader(item)
  assert.match(render(), /AI prediction · not run/)
  assert.match(render(), /Does the customer owe a fee/)
  assert.deepEqual(decision, reader({ ...item, prediction: undefined }).decision)
  assert.equal(reader(item, true).comparison, null)
  for (const entry of [{ ...prediction, base: { ...pair.base, line: 0 } }, { ...prediction, head: { ...pair.head, node: 'absent' } }]) {
    assert.doesNotMatch(reader({ ...item, prediction: entry }).render(), /AI prediction/)
  }
  assert.doesNotMatch(reader({ ...item, files: item.files.map(f => ({ ...f, summarized: true })) }).render(), /AI prediction/)
})

test('measured comparisons distinguish reverting one definition from forcing it to throw', () => {
  const item = { ...review, observations: [] }
  const { render, session, comparison } = reader(item)
  assert.equal(comparison?.kind, 'recorded')
  assert.match(render(), /Recorded test/)
  selectExample(session, example, 1)
  assert.match(render(), /Failed/)
  assert.match(render(), /restored|reverted/)
  const probe = { ...example, testContrast: { kind: 'probe' as const, symbol: 'expired' } }
  const trial = reader({ ...item, nodes: [code, probe] })
  selectExample(trial.session, probe, 1)
  assert.match(trial.render(), /throw/)
  assert.doesNotMatch(trial.render(), /failed without|reverted|restored/i)
  for (const node of [{ ...example, testContrast: undefined }, { ...example, status: 'passed' as const }, { ...example, runnerError: true }]) {
    assert.equal(reader({ ...item, nodes: [code, node] }).comparison, null)
  }
})

test('an explicit request for an example is scoped, deduplicated, sparse-safe and never sent on render', async () => {
  const item = { ...review, observations: [], nodes: [code] }
  const prompts: string[] = []
  const ask: AskReview = async text => { prompts.push(text); return true }
  const { render, session } = reader(item, false, ask)
  assert.match(render(), /Ask agent for an example/)
  assert.doesNotMatch(reader(item, true, ask).render(), /Ask agent for an example/)
  assert.doesNotMatch(reader(item).render(), /Ask agent for an example/)
  assert.equal(prompts.length, 0)
  const scope = comparisonScope(item)
  const id = startInvestigation(session, scope, 'compare', ask)
  assert.equal(startInvestigation(session, scope, 'compare', ask), id)
  await Promise.resolve()
  assert.deepEqual(prompts, [investigationPrompt(item, scope, 'compare')])
  assert.ok(prompts[0]!.includes(`${base}..${head}`))
  assert.match(prompts[0]!, /sparse/)
  assert.match(prompts[0]!, /unchanged/)
  assert.match(prompts[0]!, /do not edit code/)
})
