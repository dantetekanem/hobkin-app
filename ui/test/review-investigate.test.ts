import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ProofDecision } from '#shared/review/needs.ts'
import { whereInWords } from '#shared/review/notes.ts'
import { IDLE_STATUS, type ReviewStatus } from '#shared/review/status.ts'
import type { Review, ReviewNode } from '#shared/review/types.ts'
import { askHobkin, startInvestigation, type AskCommand } from '../src/features/review/panel/ask.ts'
import { InvestigationMenu } from '../src/features/review/panel/AskLink.tsx'
import { INVESTIGATION_ACTIONS, investigationPrompt, primaryDecision } from '../src/features/review/panel/investigate.ts'
import { WhatMatters } from '../src/features/review/panel/WhatMatters.tsx'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const criterion: ReviewNode = { ...sample.nodes[0]!, id: 'A1', kind: 'criterion', title: 'A1', summary: 'Empty input must return zero', status: 'unproven' }
// Keep the demo's intentionally broken TLA+ run out of these criterion-only cases.
const review = { ...sample, id: 'criterion-fixture', nodes: [criterion, ...sample.nodes.filter((node) => node.id !== criterion.id)] }
const matters = { does: null, units: [], questions: { count: 0, step: null } }
const idle = { ...IDLE_STATUS(review.id), head: review.change.head }
const green = { ...idle, ci: { head: review.change.head, state: 'passed', total: 1, running: 0, failed: [] } } satisfies ReviewStatus
const missing = 'CI exercised only [1].'
const failure = 'Base returned 0. This change throws TypeError.'
function rated(state: 'contradicted' | 'missing', observed: string): ReviewStatus {
  const decision: ProofDecision = { policyVersion: 1, candidate: { base: review.change.base, head: review.change.head }, risk: state === 'contradicted' ? 'risky' : 'safe', proof: state, eligibility: 'held', requirements: [{ id: 'A1', summary: criterion.summary, mandatory: true, state, evidenceIds: [], observed }], evidenceIds: [], blockingReasons: [], nextAction: 'Run the empty case' }
  return { ...green, needs: [{ scores: { proof: { score: 4, evidence: missing } }, by: 'change-review', head: review.change.head, decision }] }
}
const hold = () => primaryDecision(review, matters, rated('missing', missing))!

test('contradicting observations outrank missing proof; green CI alone does not demonstrate a criterion', () => {
  assert.equal(primaryDecision(review, matters, rated('contradicted', failure))?.headline, 'Hold · A1 — Empty input must return zero')
  assert.match(primaryDecision(review, matters, rated('contradicted', failure))!.observed, /^Base returned 0\. This change throws TypeError\./)
  assert.match(hold().observed, /not been demonstrated.*CI exercised only \[1\]/i)
  assert.doesNotMatch(hold().observed, /TypeError|throws|failed/i)
  assert.match(primaryDecision(review, matters, green)!.observed, /not been demonstrated/i)
  const older = { ...review, change: { ...review.change, head: 'a'.repeat(40) } }
  assert.doesNotMatch(primaryDecision(older, matters, rated('contradicted', failure))!.observed, /TypeError/)
})

test('decision fallbacks distinguish failed checks, floors, risky units, waiting, and clean verdicts', () => {
  const plain = { ...review, nodes: review.nodes.filter((node) => node.kind !== 'criterion').map((node) => node.kind === 'test' ? { ...node, status: 'passed' as const } : node) }
  const ci = { ...green, ci: { ...green.ci, state: 'pending', running: 1 } } satisfies ReviewStatus
  const safe = { ...idle, assessment: { head: review.change.head, state: 'ready', summary: { deploy: 'safe', level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'host', at: '' } } } satisfies ReviewStatus
  assert.equal(primaryDecision(plain, matters, idle), null)
  assert.equal(primaryDecision(plain, matters, safe)?.verdict, 'ready')
  assert.equal(primaryDecision(plain, matters, ci)?.verdict, 'waiting')
  const risky = { ...matters, units: [{ key: 'u1', text: 'Call compatibility', level: 'high', critical: true, step: null, node: null, asks: 'What breaks?' }] } as const
  const units = { ...matters, units: [...risky.units] }
  assert.match(primaryDecision(plain, units, ci)!.observed, /has not demonstrated/)
  const low = { ...ci, needs: [{ by: 'change-review', head: review.change.head, scores: {}, floors: [{ name: 'proof', score: 4, needs: 5 }] }] } satisfies ReviewStatus
  assert.match(primaryDecision(plain, units, low)!.observed, /required floor is 5/)
  const failed = { ...low, ci: { ...green.ci, state: 'failed', failed: ['unit'] } } satisfies ReviewStatus
  assert.match(primaryDecision(plain, units, failed)!.observed, /CI reported a failed check: unit/)
})

test('what matters renders the decision before ratings; opening the disclosure leaves the review and draft alone', () => {
  const memory = createReviewMemory(memoryStorage())
  const session = createSession(review, memory)
  session.getState().focusOn(criterion.id)
  session.getState().startNote('comment')
  memory.getState().setDraft(review, { intent: 'comment', text: 'Keep this note.' })
  const before = session.getState()
  const draft = memory.getState().of(review).draft
  let calls = 0
  const ask = async () => { calls++; return true }
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const draw = (children: Parameters<typeof StageProvider>[0]['children']) => renderToStaticMarkup(createElement(StageProvider, { value: stage, children }))
  const view = draw(createElement(WhatMatters, { matters, status: rated('missing', missing), decision: hold(), models: [], ask }))
  const banner = view.indexOf('Hold · A1')
  assert.ok(banner >= 0 && banner < view.indexOf('aria-label="Scores"'))
  assert.match(view, /aria-expanded="false"/)
  assert.doesNotMatch(view, /Trace callers/)
  const opened = draw(createElement(InvestigationMenu, { scope: hold().scope, ask, open: true, setOpen: () => {} }))
  assert.match(opened, /aria-expanded="true"/)
  assert.match(opened, /role="dialog"/)
  for (const { label } of INVESTIGATION_ACTIONS) assert.ok(opened.includes(label))
  assert.equal(calls, 0)
  assert.equal(session.getState(), before)
  assert.equal(memory.getState().of(review).draft, draft)
})

test('each action supplies explicit output fields and a revision-bound, read-only target', () => {
  const outputs = ['Smallest failing input, expected and actual behavior, command and result.', 'Production entry, affected consumer and reachable input.', 'Shortest event sequence, persisted state and missing guard.', 'Exposed users, detection signal and side effects that survive reversal.', 'Relevant fix or revert and whether its failure case is still covered.', 'Exact dependency version, official source or installed implementation and a local check.']
  assert.deepEqual(INVESTIGATION_ACTIONS.map(({ id }) => id), ['counterexample', 'callers', 'races', 'rollback', 'regressions', 'api-contract'])
  for (const [index, { id, label }] of INVESTIGATION_ACTIONS.entries()) {
    const scope = hold().scope
    const prompt = investigationPrompt(review, scope, id)
    for (const expected of [label, outputs[index]!, `Criterion: A1 — ${criterion.summary}`, `${review.change.base}..${review.change.head}`, whereInWords(review, scope.about), missing, 'Research only: inspect and verify locally if safe; do not edit code, publish, push, or merge. Only verified results change eligibility.']) assert.ok(prompt.includes(expected), expected)
  }
})

test('same scoped investigation shares one host call, preserves the draft, and ignores late cancellation', async () => {
  const memory = createReviewMemory(memoryStorage())
  const session = createSession(review, memory)
  session.getState().focusOn(criterion.id)
  session.getState().startNote('comment')
  memory.getState().setDraft(review, { intent: 'comment', text: 'Still writing.' })
  const { pointed, focus, story, editor } = session.getState()
  const pending: ((value: Awaited<ReturnType<AskCommand>>) => void)[] = []
  const calls: string[] = []
  const command: AskCommand = (_name, args) => new Promise((resolve) => { calls.push(args.text!); pending.push(resolve) })
  const start = () => startInvestigation(session, hold().scope, 'counterexample', (text, onError, about) => askHobkin(session, command, text, { onError, about }))!
  const first = start()
  assert.equal(start(), first)
  assert.equal(calls.length, 1)
  assert.equal(session.getState().investigations.getState().cancel(first), true)
  const retry = start()
  assert.notEqual(retry, first)
  assert.equal(calls.length, 2)
  const receipt = { hobkin: 'h1', started: false, reopened: false, sent: true }
  pending[0]!(receipt)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(session.getState().investigations.getState().entries.map(({ state }) => state), ['cancelled', 'in-flight'])
  pending[1]!(receipt)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(session.getState().investigations.getState().entries.map(({ state }) => state), ['cancelled', 'answered'])
  assert.deepEqual({ pointed: session.getState().pointed, focus: session.getState().focus, story: session.getState().story, editor: session.getState().editor }, { pointed, focus, story, editor })
  assert.equal(memory.getState().of(review).draft?.text, 'Still writing.')
  assert.deepEqual(session.getState().asks, [])

  const later = { ...review, change: { ...review.change, head: 'a'.repeat(40) }, snapshot: 'b'.repeat(40) }
  // A new snapshot remounts the canvas, so a new session with the same review memory must archive, too.
  const replaced = createSession(later, memory)
  assert.deepEqual(replaced.getState().investigations.getState().entries.map(({ state, stale, archivedForHead }) => [state, stale, archivedForHead]), [['cancelled', true, review.change.head], ['answered', true, review.change.head]])
  assert.equal(primaryDecision(later, matters, green)?.verdict, 'waiting')
  assert.match(primaryDecision(later, matters, { ...green, head: later.change.head })!.observed, /not been demonstrated/i)
})

test('failed requests retry; adoption prevents an old in-flight receipt from becoming an answer', async () => {
  const session = createSession(review, createReviewMemory(memoryStorage()))
  const ledger = session.getState().investigations
  const scope = hold().scope
  let calls = 0
  let resolve: ((sent: boolean) => void) | undefined
  const ask = () => {
    calls++
    if (calls === 1) return Promise.reject(new Error('Disconnected'))
    return new Promise<boolean>((done) => { resolve = done })
  }
  startInvestigation(session, scope, 'callers', ask)
  await Promise.resolve()
  assert.equal(ledger.getState().entries[0]?.state, 'failed')
  assert.equal(ledger.getState().entries[0]?.error, 'Disconnected')
  startInvestigation(session, scope, 'callers', ask)
  assert.equal(calls, 2)
  const later = { ...review, change: { ...review.change, head: 'c'.repeat(40) } }
  session.getState().adopt(later)
  assert.equal(startInvestigation(session, scope, 'callers', ask), null, 'stale buttons cannot resend old scopes')
  resolve!(true)
  await Promise.resolve()
  assert.deepEqual(ledger.getState().entries.map(({ state, stale, archivedForHead }) => [state, stale, archivedForHead]), [['failed', true, review.change.head], ['cancelled', true, review.change.head]])
  const newScope = primaryDecision(later, matters, null)!.scope
  assert.ok(startInvestigation(session, newScope, 'callers', ask))
  assert.equal(calls, 3)
})
