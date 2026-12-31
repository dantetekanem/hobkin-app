import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChangeAssessment } from '#shared/review/assessment.ts'
import { IDLE_STATUS, type ReviewStatus } from '#shared/review/status.ts'
import type { Review, ReviewNode } from '#shared/review/types.ts'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { WhatMatters } from '../src/features/review/panel/WhatMatters.tsx'
import { StepsPanel } from '../src/features/review/panel/StepsPanel.tsx'
import { createCameraRig } from '../src/features/review/story/rig.ts'
import { DecisionPage } from '../src/features/review/panel/DecisionPage.tsx'
import { primaryDecision } from '../src/features/review/panel/investigate.ts'
import { briefSource, showsBrief } from '../src/features/review/panel/brief.ts'
import { defense } from '../src/features/review/panel/defense.ts'
import { StepBody } from '../src/features/review/story/StepBody.tsx'

const head = 'a'.repeat(40), base = 'b'.repeat(40)
function node(id: string, title: string, path: string, status?: 'passed' | 'failed'): ReviewNode {
  return { id, kind: status ? 'test' : 'code', title, subtitle: path, change: 'modified', summary: '', status,
    position: { x: 0, y: 0 }, anchors: [{ fileId: path, startLine: 10, endLine: 15, side: 'added', hash: head }] }
}
const code = { ...node('read', 'parseReceipt', 'ledger/parse.rb'), unit: 'parser' }
const other = { ...node('job', 'reset', 'jobs/reset.rb'), unit: 'jobs' }
const retry = node('retry', 'retry with an expired receipt is rejected', 'ledger/parse_test.rb', 'passed')
const fail = node('send', 'unsent email should be retried', 'jobs/mail_test.rb', 'failed')
const nodes = [other, code, fail, retry]
const review: Review = {
  id: 'change:app:123456', snapshot: 'snap', version: 1, spec: null,
  change: { project: 'app', item: '123456', title: 'Reject expired receipts', description: 'An expired receipt must not authorize a retry. Missing dates stay invalid.', base, head, branch: '', additions: 40, deletions: 8, files: 4 },
  files: nodes.map(n => ({ id: n.subtitle!, status: 'modified', path: n.subtitle!, binary: false, additions: 10, deletions: 2, summarized: false })),
  story: [
    { id: 'goal', title: 'Request', text: 'Restarts mail. Checks receipts.', kind: 'outcome', focus: [], criteria: [] },
    { id: 'reset', title: 'Restarts the mail queue', text: 'The next worker picks up the mail.', kind: 'walk', focus: ['job'], unit: 'jobs', criteria: [], level: 'high' },
    { id: 'parse', title: 'Reject expired receipts', text: '`parseReceipt` checks the deadline before it authorizes a retry.', kind: 'walk', focus: ['read'], unit: 'parser', criteria: [] },
  ],
  edges: [{ id: 'e1', from: 'retry', to: 'read', kind: 'exercises', certainty: 'host' }],
  observations: [
    { node: 'read', line: 12, side: 'added', text: 'Branches on `receipt.deadline`.' },
    { node: 'retry', line: 12, side: 'added', text: 'Expects `allowed` to equal `false`.' },
  ],
  models: [{ spec: 'Mail.tla', states: 12, result: 'holds', unfired: [], run: 'mail' }],
  nodes, summary: 'Check the ledger.', notices: [],
}
const status: ReviewStatus = { ...IDLE_STATUS(review.id), state: 'ready', head, startsAt: base }
const matters = { does: null, units: [], questions: { count: 0, step: null } }

function openingOf(item: Review, current: ReviewStatus = status, assessment?: ChangeAssessment) {
  const session = createSession(item, createReviewMemory(memoryStorage()))
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const before = session.getState()
  const decision = primaryDecision(item, matters, current, before.view.story)
  const page = createElement(DecisionPage, { matters, decision, status: current, assessment, ask: null, left: 240 })
  const html = renderToStaticMarkup(createElement(StageProvider, { value: stage, children: page })).split('Sources and checks')[0]!
  assert.equal(before, session.getState())
  return { html, decision }
}

test('the actual change and its purpose precede a test, without steering the verdict away from an unrelated failure', () => {
  const { html, decision } = openingOf(review)
  assert.match(html, /role="heading"[^>]*>Reject expired receipts<\//)
  const goal = html.indexOf('An expired receipt must not authorize a retry.')
  assert.ok(goal > html.indexOf(review.change.title) && goal < html.indexOf(retry.title))
  assert.match(html, /Test expectation/)
  assert.match(html, /data-review-reference="retry"/)
  assert.match(html, /Passed locally/)
  assert.deepEqual(decision?.evidenceTarget, { node: fail.id })
  assert.match(html, /Hold .*A test failed/)
  assert.ok(html.includes(fail.title))
  assert.equal(html.match(/data-review-reference=/g)?.length, 1)
})

test('a matching saved value selects its own display question, not another input or an invented result', () => {
  const title = 'A saved "false" preference is ignored'
  const scenario = 'a saved false preference keeps a member’s city off the directory'
  const question = 'When “show city” is saved as “false”, should the directory show the member’s city?'
  const general = { ...fail, status: 'not-run' as const, title: 'a saved preference is ignored for missing values' }
  const item: Review = { ...review, change: { ...review.change, title, description: '' }, edges: [],
    nodes: [code, general, { ...retry, title: scenario, status: 'not-run' }], setupFailed: [general.subtitle!, retry.subtitle!], observations: [
      { node: 'retry', side: 'added', line: 11, text: '`show_city` = `true`', question: { text: 'Should the directory show the city when enabled?' } },
      { node: 'retry', side: 'added', line: 14, text: '`show_city` = `"false"`', question: { text: question, quoted: 'false' } },
    ] }
  const { html, decision } = openingOf(item)
  assert.deepEqual(decision?.evidenceTarget, { node: retry.id })
  assert.equal(html.split(scenario).length, 2)
  assert.match(html, /ledger\/parse_test.rb/)
  assert.ok(html.includes(question) && html.indexOf(question) < html.indexOf('Setup failed before this test could run'))
  assert.match(html, /role="heading"[^>]*>A saved &quot;false&quot; preference is ignored<\//)
  assert.ok(html.indexOf('A saved &quot;false&quot; preference is ignored') < html.indexOf(question))
  assert.ok(html.includes(scenario) && html.includes('A saved &quot;false&quot; preference is ignored'))
  assert.doesNotMatch(html, /Passed locally|enabled\?/)
  const misplaced = openingOf({ ...item, observations: item.observations!.map(o => ({ ...o, line: 22 })) })
  assert.ok(!misplaced.html.includes(question))
  assert.deepEqual(misplaced.decision?.evidenceTarget, { node: general.id })
  const otherRange = { ...item.nodes[2]!, anchors: [{ ...retry.anchors[0]!, startLine: 1, endLine: 5 }, ...retry.anchors] }
  assert.ok(!openingOf({ ...item, nodes: [code, general, otherRange] }).html.includes(question))
  assert.ok(!openingOf(item, { ...status, stale: true }).html.includes(question))
  assert.deepEqual(openingOf({ ...item, nodes: [...item.nodes, { ...fail, id: 'urgent' }] }).decision?.evidenceTarget, { node: 'urgent' })
})

test('a model question illustrates the named change without speaking for the author or certifying the change', () => {
  const question = 'Can a customer reuse an expired receipt to collect a second refund?'
  const story = review.story.map((step, i) => i ? step : { ...step, title: question, text: 'A retry must not refund the same receipt twice.' })
  const summary = { range: { base, head }, storyBy: 'model' as const, level: 'mid' as const, critical: false, needsYou: 0, worthALook: 1, safe: 0, at: '' }
  const assessment: ChangeAssessment = { summary, head, story: '', units: null, blind: null, triage: null, progress: null, nodes: [] }
  const item = { ...review, story }
  const { html } = openingOf(item, status, assessment)
  assert.ok(html.includes(question) && html.indexOf(question) > html.indexOf('An expired receipt must not authorize a retry.'))
  assert.match(html, /role="heading"[^>]*>Reject expired receipts<\//)
  assert.match(html, /parseReceipt/)
  assert.equal(html.split('A retry must not refund the same receipt twice.').length, 2)
  assert.match(html, /Hold .*A test failed/)
  const qualified = story.map((step, i) => i ? step : { ...step, text: 'An expired receipt is rejected. But the retry path remains unverified.' })
  assert.match(openingOf({ ...review, story: qualified }, status, assessment).html, /But the retry path remains unverified/)
  const offTopic = story.map((step, i) => i ? step : { ...step, title: 'Will employees see a bonus?', text: 'The payroll policy changes today.' })
  assert.doesNotMatch(openingOf({ ...review, story: offTopic }, status, assessment).html, /Will employees see a bonus/)
  for (const older of [{ ...assessment, head: base }, { ...assessment, summary: { ...summary, range: { base: head, head } } },
    { ...assessment, summary: { ...summary, carried: { from: base, why: 'docs', tests: 1 } } }]) {
    assert.ok(!openingOf(item, status, older).html.includes(question))
  }
})

test('a generated version-bump description does not repeat the headline or erase a distinct constraint', () => {
  const item = { ...review, change: { ...review.change, title: 'Bump helper from 1.5 to 2.0', description: 'Bumps helper from 1.5 to 2.0.' } }
  assert.equal(openingOf(item).html.split('helper from 1.5 to 2.0').length, 2)
  const constraint = 'Bumps helper from 1.5 to 2.0 without changing the minimum runtime.'
  assert.ok(openingOf({ ...item, change: { ...item.change, description: constraint } }).html.includes(constraint))
})

test('a weak match does not displace the author’s concrete problem, or borrow another file’s evidence', () => {
  const change = { ...review.change, title: 'Blocked moves still spend resources', description: 'A rejected move must leave the player’s balance alone.' }
  const example = { ...retry, title: 'legal moves spend exactly the amount requested' }
  assert.doesNotMatch(openingOf({ ...review, change, nodes: [code, example], edges: [] }).html, /data-review-reference=/)
  const unrelated = { ...review.change, title: 'Correct the legal name', description: 'A member moves to another team. Leave the amount alone.' }
  assert.doesNotMatch(openingOf({ ...review, change: unrelated, nodes: [code, example], edges: [] }).html, /data-review-reference=/)
  assert.doesNotMatch(openingOf({ ...review, files: review.files.map(f => ({ ...f, summarized: true })) }).html, /data-review-reference=/)
  assert.doesNotMatch(openingOf({ ...review, nodes: [code, { ...retry, anchors: [...retry.anchors, ...fail.anchors] }] }).html, /data-review-reference=/)
})

test('name one scenario, prefer its direct check and avoid a second action for the same test', () => {
  const checked = { ...retry, status: 'not-run' as const, runnerError: true }
  const alternative = { ...retry, id: 'different', title: 'expired receipt retry is rejected before checkout' }
  const item = { ...review, nodes: [code, alternative, checked] }
  const { html, decision } = openingOf(item)
  assert.deepEqual(decision?.evidenceTarget, { node: 'retry' })
  assert.equal(html.split(retry.title).length, 2)
  assert.match(html, /Suite error · test unverified/)
  assert.doesNotMatch(html, /Open example|Passed locally/)
  assert.match(html, /Open test/)
})

test('a concrete example keeps the description link and does not add a second failure', () => {
  const { html } = openingOf(review)
  assert.match(html, /Local change only/)
  assert.equal(html.split('An expired receipt must not authorize a retry').length, 2)
  const failed = { ...retry, status: 'failed' as const }
  const unrelated = { ...fail, title: 'another job failed' }
  const item = { ...review, nodes: [code, unrelated, failed] }
  const result = openingOf(item)
  assert.equal(result.html.split(failed.title).length, 2)
  assert.match(result.html, /Hold .*A test failed/)
  assert.match(result.html, /Open test/)
})

test('an unrelated, dynamic, removed or unavailable case cannot become the reason to care', () => {
  for (const change of [{ title: 'mail alert is retried on every delivery' }, { title: 'retry with ${expired} receipt fails' },
    { title: 'retry with expired receipt should merge now' }, { change: 'deleted' as const }, { anchors: [] },
    { anchors: [{ ...retry.anchors[0]!, side: 'deleted' as const }] }, { supports: ['other'] }]) {
    const item = { ...review, nodes: [code, { ...retry, ...change }] }
    assert.doesNotMatch(openingOf(item).html, /data-review-reference=/)
  }
})

test('request, observed rules and expectations remain distinct from the reason to stop; links visit only their target', () => {
  const session = createSession(review, createReviewMemory(memoryStorage()))
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const before = session.getState()
  const decision = primaryDecision(review, matters, status, before.view.story)
  const page = createElement(DecisionPage, { matters, decision, status, ask: null, left: 240 })
  const html = renderToStaticMarkup(createElement(StageProvider, { value: stage, children: page }))
  assert.equal(decision?.verdict, 'hold')
  assert.deepEqual(decision.evidenceTarget, { node: fail.id })
  assert.equal(before, session.getState())
  assert(html.indexOf(fail.title) !== -1 && html.indexOf(fail.title) < html.indexOf('receipt.deadline'))
  assert(html.includes(retry.title) && html.includes('allowed'))
  assert(html.includes('Mail.tla') && html.includes('Missing dates stay invalid.'))
  const plan = defense(review, before.view.story, status)
  assert.equal(plan.cases[0]!.node.id, 'retry')
  assert.deepEqual(plan.path.map(n => n.id), ['retry', 'read'])
  for (const node of plan.path) {
    session.getState().reach(node.id)
    assert(!showsBrief(session.getState()))
    assert(session.getState().focus.includes(node.id))
    session.getState().back()
    assert(showsBrief(session.getState()))
    assert.deepEqual(session.getState().story.seen, before.story.seen)
  }
})

test('a graph without a current review separates a source observation from the assessment and links the actual test', () => {
  const part = { ...code, unit: undefined }
  const draft: Review = {
    ...review, id: 'pr:org/books/8', story: [review.story[0]!], nodes: [part, { ...retry, status: 'not-run' }],
    models: [], observations: [{ ...review.observations![0]!, contrast: 'An expired receipt must not authorize a retry.' }],
  }
  const load = { ...status, id: draft.id, assessment: { head, state: 'idle' as const } }
  function opening(change: Review, current: ReviewStatus) {
    const session = createSession(change, createReviewMemory(memoryStorage()))
    const stage = { session } as Parameters<typeof StageProvider>[0]['value']
    const decision = primaryDecision(change, matters, current)
    const page = createElement(DecisionPage, { matters, status: current, decision, ask: null, left: 240 })
    return renderToStaticMarkup(createElement(StageProvider, { value: stage, children: page })).split('Sources and checks')[0]!
  }
  const first = opening(draft, load)
  assert.match(first, /No AI review for this revision/)
  assert.match(first, /receipt.deadline/)
  assert.match(first, /parse.rb:12/)
  assert.equal(first.match(/Open test/g)?.length, 1, 'only one link to the same test')
  assert.doesNotMatch(first, /Step 1 of|Ready ·|passed locally/i)
  assert.doesNotMatch(opening(draft, { ...load, stale: true }), /parse.rb:12/)
  const noCaseTarget = (item: Review) => opening({ ...item, models: [{ spec: 'Retry.tla', states: 2, result: 'holds', unfired: ['Next'], run: 'retry' }] }, load)
  assert.match(noCaseTarget(draft), /Related test:.*Open test/)
  assert.doesNotMatch(noCaseTarget({ ...draft, edges: draft.edges.map(e => ({ ...e, certainty: 'model' })) }), /Related test:/)
  assert.doesNotMatch(opening({ ...draft, nodes: draft.nodes.map(n => ({ ...n, anchors: [...n.anchors, { ...n.anchors[0]!, fileId: 'elsewhere' }] })) }, load), /parse.rb:12/)
  assert.match(opening(draft, { ...load, assessment: { head, state: 'queued' } }), /AI review pending/)
  assert.doesNotMatch(opening(draft, { ...load, assessment: { head, state: 'ready' } }), /No AI review/)
  assert.doesNotMatch(opening({ ...draft, observations: [{ ...draft.observations![0]!, line: 200 }] }, load), /parse.rb:200/)
})

test('the sidebar keeps the graph example during source inspection unless a more severe test needs attention', () => {
  function sidebar(first: ReviewNode, stale = false) {
    const draft: Review = {
      ...review, id: 'pr:org/books/8', story: [review.story[0]!],
      nodes: [{ ...code, unit: undefined }, first, { ...retry, status: 'not-run' }],
      models: [{ spec: 'Retry.tla', states: 2, result: 'holds', unfired: ['Next'], run: 'retry' }],
    }
    const session = createSession(draft, createReviewMemory(memoryStorage()))
    session.getInitialState = session.getState
    const stage = { session, camera: createCameraRig() } as Parameters<typeof StageProvider>[0]['value']
    const preparation = { ...status, id: draft.id, stale, assessment: { head, state: 'idle' as const } }
    const chrome = { live: false, preparation, assessment: null, ask: null, close() {}, rebuild() {} }
    const render = (brief: boolean) => {
      const children = createElement(StepsPanel, { canvas: { width: 1200, height: 800 }, chrome, brief })
      const html = renderToStaticMarkup(createElement(StageProvider, { value: stage, children }))
      if (brief && !stale) assert.ok(html.split('<aside')[0]!.includes('Related test: ' + retry.title))
      return html.split('aria-label="Checks"')[1]!.split('</ul>')[0]!
    }
    const opening = render(true)
    session.getState().showSource(code.id)
    return [opening, render(false)]
  }
  const unrun = { ...fail, status: 'not-run' as const }
  for (const checks of sidebar(unrun)) assert.ok(checks.includes(retry.title), checks)
  for (const checks of sidebar(unrun, true)) assert.ok(checks.includes(fail.title))
  const [failed, inspecting] = sidebar(fail)
  assert.ok(failed?.includes(fail.title))
  assert.ok(!inspecting?.includes(retry.title), 'the decision already links the failed test')
})

test('implementation code keeps its own explanation, but a test or another source speaks for itself', () => {
  const { getState } = createSession(review, createReviewMemory(memoryStorage()))
  getState().walkTo(2)
  const { walk, story, focus } = getState()
  assert.equal(walk.steps[walk.index]?.id, 'parse')
  assert.ok(walk.lesson?.now[0]?.text.includes('deadline'))
  assert.ok(getState().openCode())
  assert.equal(briefSource(getState()), 'alongside')
  assert.equal(getState().walk, walk)
  for (const id of [retry.id, other.id]) {
    getState().showSource(id)
    assert.equal(briefSource(getState()), 'reference')
    assert.equal(getState().walk, walk)
  }
  getState().closeCode()
  assert.equal(briefSource(getState()), null)
  assert.equal(getState().story, story)
  assert.equal(getState().focus, focus)
  getState().setMode('roam')
  getState().openCode('read')
  assert.equal(briefSource(getState()), null)
})

test('word overlap and model edges can suggest a case but cannot manufacture a path or a pass', () => {
  const proposed = { ...review, nodes: [code, { ...retry, status: 'not-run' as const, runnerError: true }],
    edges: [{ ...review.edges[0]!, certainty: 'model' as const }], paths: [{ id: 'p', test: retry.id, hops: [retry.id, code.id] }] }
  const plan = defense(proposed, proposed.story, status)
  assert.deepEqual(plan.path, [])
  assert.match(plan.cases[0]!.result!, /error/i)
  const broken = { ...review, edges: [{ ...review.edges[0]!, to: 'absent' }] }
  assert.deepEqual(defense(broken, broken.story, status).path, [])
})

test('stale, carried and wrong-base results are not current proof; a CI receipt never counts as local', () => {
  const stale = [{ stale: true }, { startsAt: head }, { carried: { from: base, why: 'rebased' } }]
  for (const override of stale) {
    const plan = defense(review, review.story, { ...status, ...override })
    assert.equal(plan.cases[0]!.result, null)
    assert.deepEqual(plan.models, [])
  }
  const ci = { ...retry, ranIn: { place: 'ci' as const, job: 'ruby', url: '' } }
  assert.match(defense({ ...review, nodes: [ci, code] }, review.story, status).cases[0]!.result!, /CI/)
})

test('a bounded reading neither traverses every file for each anchor nor treats an incomplete comparison as test-only', () => {
  let reads = 0
  const files = Array.from({ length: 100_000 }, (_, i) => ({ ...review.files[0]!, get path() { reads++; return `bulk/${i}.ts` } }))
  const plan = defense({ ...review, files, change: { ...review.change, files: files.length } }, review.story, status)
  assert.equal(plan.testOnly, false)
  assert(reads <= files.length * 2)
  assert.equal(defense({ ...review, files: [review.files[3]!] }, review.story, status).testOnly, false)
})

test('a shared directory or one word cannot splice an unrelated write into the main explanation', () => {
  const wrong = { ...other, title: 'new', subtitle: 'models/queue.rb' }
  const r = { ...review, nodes: [code, wrong, retry, fail], change: { ...review.change, description: 'Expired receipts affect twelve models.' }, observations: [
    ...review.observations!, { node: wrong.id, line: 13, side: 'added' as const, text: 'Deletes a row.' },
  ] }
  const plan = defense(r, r.story, status)
  assert.deepEqual(plan.after.map(row => row.node.id), ['read'])
  assert.deepEqual(plan.topics.map(row => row.step.id), ['reset'])
})

test('a current CI check, stale CI and an invalid pass remain distinct without changing case results', () => {
  const ci = { head, state: 'passed' as const, total: 2, running: 0, failed: [] }
  for (const [expected, input] of [['passed', ci], ['stale', { ...ci, head: base }], ['unavailable', { ...ci, running: 1 }]] as const) {
    const plan = defense(review, review.story, { ...status, ci: input })
    assert.equal(plan.ci?.state, expected)
    assert.match(plan.cases[0]!.result!, /locally/)
  }
})

test('a quoted trigger outranks a generic success name; a helper without a case exposes a changed setup without a receipt', () => {
  const trigger = node('trigger', 'reads "off" after a restart', 'ledger/parse_test.rb', 'passed')
  const r = { ...review, change: { ...review.change, title: 'Expired receipt ignores "off"' }, nodes: [...nodes, trigger] }
  assert.equal(defense(r, r.story, status).cases[0]?.node.id, trigger.id)
  const helper = { ...retry, status: undefined, title: 'setup' }
  const single = { ...review, change: { ...review.change, files: 1 }, files: [review.files[3]!], nodes: [helper] }
  const plan = defense(single, single.story, status)
  assert.equal(plan.cases.length, 0)
  assert.equal(plan.after[0]!.node.id, helper.id)
})

test('an unassessed comparison cannot invent a review from a bare author claim or a helper', () => {
  const helper = { ...retry, status: undefined }
  const unseen = { ...review, story: review.story.slice(0, 1), nodes: [helper], observations: [] }
  const plan = defense(unseen, unseen.story, status)
  assert.equal(plan.cases.length, 0)
  assert.equal(plan.main, null)
  assert.deepEqual(plan.reading, [])
})

test('support code in a test cannot be presented as a production rule; an explicit suite failure is never muted', () => {
  const helper = { ...retry, status: undefined, supports: [fail.id] }
  const r = { ...review, nodes: [code, helper, fail] }
  const plan = defense(r, r.story, status)
  assert.deepEqual(plan.after.map(({ node }) => node.id), [code.id])
  assert.equal(primaryDecision(r, matters, status)?.verdict, 'hold')
})

test('an extreme graph can decline to rank examples without concealing a blocker on its last node', () => {
  const nodes = Array.from({ length: 10_000 }, (_, i) => ({ ...code, id: `part${i}` }))
  const r = { ...review, nodes: [...nodes, fail] }
  const plan = defense(r, review.story, status)
  assert(plan.partial)
  assert.deepEqual(plan.cases, [])
  assert.deepEqual(primaryDecision(r, matters, status)?.evidenceTarget, { node: 'send' })
})

test('when only one operation names the distinctive outcome, keep that operation in the bounded reading', () => {
  const jobs = Array.from({ length: 26 }, (_, i) => ({ ...code, id: `n${i}` }))
  const observations = jobs.map((job, i) => ({ node: job.id, line: 12, side: 'added' as const,
    text: i === 25 ? 'Records the expired receipt as rejected.' : `Returns before writing row ${i}.` }))
  const r = { ...review, nodes: jobs, observations }
  const plan = defense(r, r.story, status)
  assert(plan.after.some(row => row.node.id === 'n25'))
  assert(plan.after.length <= 10)
})

test('when a symbol alone is ambiguous, a rule identifying a second topic word may disambiguate it but never establish a result', () => {
  const r = { ...review, story: [review.story[0]!], nodes: [{...other, title: 'acceptReceipt'}], change: {...review.change, files: 13},
    observations: [{ node: 'job', line: 12, side: 'added' as const, text: 'Checks `claim.expired`.' }] }
  assert.equal(defense(r, r.story, status).after.length, 1)
  assert.equal(defense(r, r.story, status).cases.length, 0)
})

test('framework names in rescue clauses cannot place unrelated writes beside a similarly worded request', () => {
  const r = { ...review, story: [review.story[0]!], nodes: [other], change: {...review.change, files: 21, title: 'The active job records a departure'},
    observations: [{ node: 'job', line: 12, side: 'added' as const, text: 'Handles `ActiveRecord::RecordNotFound`.' }] }
  assert.deepEqual(defense(r, r.story, status).after, [])
})

function receiptBoundary(): Review {
  const gate = { ...node('gate', 'authorizeRetry', 'ledger/access.rb'), unit: 'gate' }
  const guard = node('check', 'an expired receipt cannot authorize a second delivery', 'ledger/parse_test.rb', 'passed')
  return { ...review, nodes: [...nodes, gate, guard], files: [...review.files, { ...review.files[0]!, path: gate.subtitle!, id: gate.subtitle! }],
    change: { ...review.change, files: 5, description: 'An expired receipt must not authorize a retry. Check the delivery gate independently.' },
    story: [...review.story, { ...review.story[1]!, id: 'access', unit: gate.unit, title: 'A retry needs delivery authorization',
      text: 'A second delivery requires a valid receipt.', focus: [gate.id] }],
    edges: [...review.edges, { id: 'e2', certainty: 'host', kind: 'exercises', from: guard.id, to: gate.id }],
    observations: [
      { ...review.observations![0]!, contrast: 'Ignoring the date would let an expired receipt through.' },
      review.observations![1]!,
      { node: gate.id, line: 13, side: 'added', text: 'Checks the delivery gate.' },
      { node: guard.id, line: 11, side: 'added', text: 'Expects `retry_count` to stay at zero.' },
    ],
  }
}

function card(session: ReturnType<typeof createSession>, historical = false) {
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const { walk, nodeOf, view, review } = session.getState()
  const step = walk.detail ?? walk.steps[walk.index]!
  const children = createElement(StepBody, {
    content: { kind: 'step', step, index: walk.index, total: walk.steps.length, key: step.id, backTo: walk.detail ? walk.index : null },
    unit: undefined, blind: null, gap: null, ask: null, historical,
    actions: { openCode() {}, back() {}, showTest() {}, goTo() {} }, canOpenCode: true, compact: false, code: null, lesson: walk.lesson,
    graph: { nodeOf, covers: view.covers, groups: view.groups, nodes: review.nodes, edges: review.edges, paths: review.paths },
  })
  return renderToStaticMarkup(createElement(StageProvider, { value: stage, children }))
}

test('the sidebar follows the guide, separates whole-review checks and keeps the current position while inspecting code', () => {
  const session = createSession(receiptBoundary(), createReviewMemory(memoryStorage()))
  const value = { session } as Parameters<typeof StageProvider>[0]['value']
  const model = { spec: 'Mail.tla', file: 'Mail.tla', said: 'holds · 12 states', tone: 'ok' as const, run: null }
  const render = () => {
    session.getInitialState = session.getState
    return renderToStaticMarkup(createElement(StageProvider, { value,
      children: createElement(WhatMatters, { matters, ask: null, status, decision: null, models: [model] }) }))
  }
  session.getState().walkTo(3)
  const html = render()
  assert.doesNotMatch(html, /no check of this model/)
  assert.match(html, /holds · 12 states/)
  assert.match(html, /aria-current="step"[^>]*>[^]*?A retry needs delivery authorization/)
  assert.equal(html.match(/data-guide-stop=/g)?.length, 4)
  session.getState().setMode('roam')
  assert.doesNotMatch(render(), /data-guide-stop=/)
})

test('the sidebar shows all stops up to 15 in a multi-step guided review', () => {
  const baseReview = receiptBoundary()
  const manyUnits = Array.from({ length: 12 }, (_, i) => ({
    ...baseReview.story[2]!,
    id: `unit-${i + 1}`,
    unit: `u${i + 1}`,
    title: `Step ${i + 1} enforces rule ${i + 1}`,
  }))
  const session = createSession({ ...baseReview, story: [baseReview.story[0]!, ...manyUnits] }, createReviewMemory(memoryStorage()))
  session.getInitialState = session.getState
  const value = { session } as Parameters<typeof StageProvider>[0]['value']
  const html = renderToStaticMarkup(createElement(StageProvider, { value,
    children: createElement(WhatMatters, { matters, ask: null, status, decision: null, models: [] }) }))
  assert.equal(html.match(/data-guide-stop=/g)?.length, 13)
})

test('graph cards teach the rule, the alternative and the expected outcome without opening source', () => {
  const session = createSession(receiptBoundary(), createReviewMemory(memoryStorage()))
  session.getState().step(1)
  assert.equal(session.getState().walk.steps[session.getState().walk.index]?.id, 'reset')
  assert.equal(session.getState().walk.lesson, null)
  session.getState().step(1)
  const opening = card(session)
  assert.match(opening, /Ignoring the date/)
  assert.match(opening, /Next: A retry needs delivery authorization/)
  session.getState().step(1)
  assert.match(card(session), /Review actions/)
  assert.equal(session.getState().walk.index, 3)
  session.getState().step(-1)
  assert.match(opening, /receipt.deadline/)
  assert.match(opening, /allowed/)
  assert.doesNotMatch(opening, /retry_count/)
  assert.match(opening, /Passed locally/)
  assert.doesNotMatch(card(session, true), /Passed locally/)
})

test('all assessed units stay in the walk while only host-verified units earn a grounded lesson', () => {
  const baseReview = receiptBoundary()
  const offGuide = { ...baseReview.story[1]!, id: 'caller-extra', unit: undefined, title: 'Caller chain' }
  const r = { ...baseReview, story: [...baseReview.story, offGuide] }
  const session = createSession(r, createReviewMemory(memoryStorage()))
  const state = session.getState
  const route = () => state().walk.steps.map(step => step.id)
  assert.deepEqual(route(), ['goal', 'reset', 'parse', 'access'])
  state().walkTo(1)
  assert.equal(state().walk.lesson, null)
  state().walkTo(3)
  assert.deepEqual(state().story.seen, ['goal', 'reset', 'access'])
  assert.match(card(session), /retry_count/)
  assert.doesNotMatch(card(session), /receipt.deadline/)
  state().reach('check')
  state().back()
  assert.equal(state().walk.index, 3)
  state().step(-1)
  assert.deepEqual(state().focus, ['read'])
  state().goTo(state().view.stepOf['caller-extra']!)
  assert.deepEqual(route(), ['goal', 'reset', 'parse', 'access'])
  assert.equal(state().walk.detail?.id, 'caller-extra')
  assert.equal(state().walk.lesson, null)
  const additional = card(session)
  assert.match(additional, /Additional topic/)
  assert.doesNotMatch(additional, /Step \d+ of|data-review-explanation/)
  state().step(-1)
  assert.deepEqual(state().focus, ['read'])
  state().step(-2)
  assert(showsBrief(state()))
  assert.deepEqual(route(), ['goal', 'reset', 'parse', 'access'])
  // Model-proposed edges and out-of-anchor observations never manufacture a WalkLesson.
  state().adopt({ ...r, edges: r.edges.map(edge => ({ ...edge, certainty: 'model' })) })
  assert.deepEqual(route(), ['goal', 'reset', 'parse', 'access'])
  state().walkTo(3)
  assert.equal(state().walk.lesson, null)
  state().adopt({ ...r, observations: r.observations!.map(row => row.node === 'gate' ? { ...row, line: 200 } : row) })
  assert.equal(state().walk.lesson, null)
  assert.deepEqual(primaryDecision(r, matters, status)?.evidenceTarget, { node: 'send' })
})

test('an older assessment can connect separate decisions to distinct named tests, without inventing source observations', () => {
  const r = receiptBoundary()
  const second = { ...r.story.at(-1)!, id: 'copy', unit: 'copy' }
  const fixture = { ...r, observations: [], story: [...r.story, second] }
  const session = createSession(fixture, createReviewMemory(memoryStorage()))
  assert.deepEqual(session.getState().walk.steps.map(step => step.id), ['goal', 'reset', 'parse', 'access', 'copy'])
  session.getState().walkTo(3)
  assert.match(card(session), /second delivery requires a valid receipt/)
  assert.match(card(session), /expired receipt cannot authorize a second delivery/)
  assert.deepEqual(session.getState().walk.lesson?.now, [])
  session.getState().walkTo(4)
  assert.equal(session.getState().walk.lesson, null, 'a test already paired with another unit is not reused')
  session.getState().walkTo(3)
  session.getState().adopt({ ...fixture, edges: fixture.edges.slice(0, 1) })
  assert.equal(session.getState().walk.lesson, null, 'removing the host exercise edge drops the lesson')
})

test('a carried explanation cannot lead with an unqualified passing sentence', () => {
  const r = { ...review, story: review.story.map(step => step.id === 'parse' ? { ...step, text: step.text + ' The parser tests passed.' } : step) }
  const session = createSession(r, createReviewMemory(memoryStorage()))
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const historical = { ...status, stale: true }
  const page = createElement(DecisionPage, { matters, decision: null, status: historical, ask: null, left: 240 })
  const html = renderToStaticMarkup(createElement(StageProvider, { value: stage, children: page }))
  assert(html.includes('The parser tests passed.'))
  assert(html.indexOf('Historical comparison') >= 0 && html.indexOf('Historical comparison') < html.indexOf('The parser tests passed.'))
  assert(!html.includes('Passed locally'))
})
