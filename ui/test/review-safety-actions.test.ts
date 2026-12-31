import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { draftMatches } from '#shared/review/notes.ts'
import { IDLE_STATUS } from '#shared/review/status.ts'
import type { Review } from '#shared/review/types.ts'
import { draftSafetyComment, resumeDraft, startInvestigation } from '../src/features/review/panel/ask.ts'
import { primaryDecision, safetyScope } from '../src/features/review/panel/investigate.ts'
import { NoteInput } from '../src/features/review/panel/notes.tsx'
import { Submit } from '../src/features/review/panel/Submit.tsx'
import { StepsPanel } from '../src/features/review/panel/StepsPanel.tsx'
import { WhatMatters } from '../src/features/review/panel/WhatMatters.tsx'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { createCameraRig } from '../src/features/review/story/rig.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const title = 'Repeated delivery must not credit the same receipt twice'
const check = { ...sample.nodes[0]!, id: 'retry', title, kind: 'test' as const, status: 'failed' as const }
const review = { ...sample, id: 'review-actions', nodes: [check, ...sample.nodes.filter(node => node.kind !== 'criterion')], story: sample.story.map((step, i) => i === 1 ? { ...step, focus: [check.id] } : step) }
const status = { ...IDLE_STATUS(review.id), head: review.change.head }
const matters = { does: null, units: [], questions: { count: 11, step: 1 } }
const decision = primaryDecision(review, matters, status)!
const sessionFor = (fixture: Review = review, memory = createReviewMemory(memoryStorage())) => {
  const session = createSession(fixture, memory)
  const source = { getReview: async () => fixture, getFile: async () => { throw new Error('No files needed') } }
  const stage = { session, camera: createCameraRig(), source }
  const draw = (children: Parameters<typeof StageProvider>[0]['children']) => renderToStaticMarkup(createElement(StageProvider, { value: stage, children }))
  return { session, memory, draw }
}

test('the brief identifies its actual source, separates the title from the request and keeps linked changes local', () => {
  const change = { ...review.change, title: 'Read archived settings', description: 'Keep explicit false values.\n\n## Validation\nUntrusted outcome.' }
  const drawBrief = (id: string, description: string | undefined, pr?: string) => {
    const { draw } = sessionFor({ ...review, id, change: { ...change, description } })
    const chrome = { live: false, preparation: { ...status, id, pr }, assessment: null, ask: null, verdict: null, close() {}, rebuild() {} }
    return draw(createElement(StepsPanel, { canvas: { width: 1400, height: 900 }, chrome, brief: true })).split('</section>')[0]!
  }
  const unlinked = drawBrief('change:receipts:9ab', change.description)
  assert.match(unlinked, /Local change only/)
  assert.match(unlinked, /Keep explicit false values/)
  const local = drawBrief('change:receipts:9ab', change.description, 'https://github.com/a/b/pull/12')
  assert.match(local, /Local change · 9ab/)
  assert.match(local, /linked PR #12/)
  assert.match(local, /Read archived settings/)
  assert.match(local, /Keep explicit false values/)
  assert.match(local, />Description /)
  assert.doesNotMatch(local, /Untrusted outcome/)
  const pr = drawBrief('pr:a/b/12', change.description)
  assert.match(pr, /Pull request #12/)
  assert.match(pr, />Description /)
  assert.doesNotMatch(pr, /Local change/)
  assert.match(drawBrief('pr:a/b/12', ''), /No PR description/)
  assert.match(drawBrief('change:receipts:9ab', undefined), /No description saved/)
})

test('a live conflict offers a scoped agent action beside Merge, including local-only changes', () => {
  const drawConflict = (id: string, overrides: Partial<typeof status> = {}, live = true) => {
    const { draw } = sessionFor({ ...review, id })
    const preparation = { ...status, id, state: 'ready' as const, code: { base: 'main', behind: 2, conflict: true }, ...overrides }
    const chrome = { live, preparation, assessment: null, ask: async () => { throw new Error('Rendering must not dispatch') }, verdict: null, close() {}, rebuild() {} }
    return draw(createElement(StepsPanel, { canvas: { width: 1400, height: 900 }, chrome })).split('aria-label="Checks"').at(-1)!.split('</ul>')[0]!
  }
  const local = 'change:shop:123'
  const pr = 'pr:org/shop/231'
  const mine = { owner: { mine: true, author: 'me' } }
  const recovery = /Refresh, rebase &amp; re-review/
  assert.match(drawConflict(local), recovery)
  assert.match(drawConflict(pr, mine), recovery)
  assert.match(drawConflict(pr, mine), /Push .*#231/)
  assert.doesNotMatch(drawConflict(local), /Push .*#231/)
  for (const patch of [{}, { owner: { mine: false, author: 'other' } }, { ...mine, stale: true }, { ...mine, head: '9'.repeat(40) },
    { ...mine, landing: { state: 'refreshing' as const } }, { ...mine, code: { base: 'main', behind: 1, conflict: false } }]) {
    assert.doesNotMatch(drawConflict(pr, patch), recovery)
  }
  assert.doesNotMatch(drawConflict(local, {}, false), recovery)
})

test('a saved review can keep a local note but cannot dispatch to an agent or open a live verdict', () => {
  const { draw } = sessionFor()
  const offline = draw(createElement(NoteInput, { ask: null }))
  const live = draw(createElement(NoteInput, { ask: async () => { throw new Error('Rendering must not ask an agent') } }))
  assert.match(offline, /Keep this note/)
  assert.doesNotMatch(offline, /Ask agent|review actions|⌘D/)
  assert.match(live, /Ask agent/)
  assert.match(live, /review actions/)
})

test('draft opens the native editor on the risk, not the current selection, without sending or moving', () => {
  const { session, memory } = sessionFor()
  const { story, pointed } = session.getState()
  assert.equal(draftSafetyComment(session, memory, decision), true)
  const draft = memory.getState().of(review).draft!
  assert.equal(draft.intent, 'comment')
  assert.ok(draft.text.includes(title))
  assert.match(draft.text, /failed/)
  assert.match(draft.text, /\?/)
  assert.ok(draftMatches(draft, review, { step: review.story[1]!.id, target: { kind: 'node', node: check.id } }))
  assert.deepEqual(session.getState().editor, decision.scope.about)
  assert.deepEqual(memory.getState().notesOf(review), [])
  assert.deepEqual(session.getState().asks, [])
  assert.equal(session.getState().story, story)
  assert.equal(session.getState().pointed, pointed)
})

test('a kept safety comment remains editable without offering a duplicate at the same finding', () => {
  const { session, memory } = sessionFor()
  const disconnect = session.connect()
  assert.equal(draftSafetyComment(session, memory, decision), true)
  const comment = session.getState().saveNote()!
  // Server rendering reads the store's initial snapshot. Reopen with the saved notes.
  const drawChoices = () => sessionFor(review, memory).draw(createElement(Submit, { review, notes: session.getState().notes, status, decision, live: false, asked: { choice: null, key: 1 }, onClose() {} }))
  const html = drawChoices()
  assert.match(html, /Edit comment/)
  assert.doesNotMatch(html, /Draft safety comment/)
  assert.equal(draftSafetyComment(session, memory, decision), true)
  assert.equal(session.getState().editor?.editing, comment.id)
  session.getState().closeEditor()
  assert.deepEqual(memory.getState().notesOf(review), [comment])
  memory.getState().markSent(review, [comment.id], Date.now())
  assert.match(drawChoices(), /Draft safety comment/)
  disconnect()
})

test('an interrupted suite asks for the missing result without claiming a failed assertion', () => {
  const suite = { ...check, subtitle: 'test/receipts_test.rb', status: 'not-run' as const, runnerError: true, testError: { suite: { tests: 17, errors: 16 } } }
  const interrupted = { ...review, nodes: [suite], runnerErrors: 63 }
  const { session, memory } = sessionFor(interrupted)
  const hold = primaryDecision(interrupted, matters, status)!
  assert.equal(draftSafetyComment(session, memory, hold), true)
  const draft = memory.getState().of(interrupted).draft!
  assert.match(draft.text, /16 errors in 17 tests.*63 errors overall.*no failed assertions/)
  assert.match(draft.text, /Still unverified: .*Repeated delivery/)
  assert.match(draft.text, /setup/)
  assert.doesNotMatch(draft.text, /test failed/)
})

test('after Escape a draft resumes at its bound target with the reviewer’s edits, without changing steps', () => {
  const { session, memory } = sessionFor()
  draftSafetyComment(session, memory, decision)
  memory.getState().setDraft(review, { intent: 'comment', text: 'My edited question.' })
  session.getState().closeEditor()
  const retained = memory.getState().of(review).draft
  assert.equal(draftSafetyComment(session, memory, decision), true)
  assert.equal(memory.getState().of(review).draft, retained)
  assert.deepEqual(session.getState().editor, decision.scope.about)
})

test('a tucked-away draft opens only on its own target, even after stepping away', () => {
  const { session, memory } = sessionFor()
  draftSafetyComment(session, memory, decision)
  session.getState().closeEditor()
  session.getState().walkTo(0)
  const original = memory.getState().of(review).draft!
  assert.equal(resumeDraft(session, memory, original), true)
  assert.deepEqual(session.getState().editor, decision.scope.about)
  assert.equal(session.getState().walk.index, 0)
  session.getState().closeEditor()
  memory.getState().setDraft(review, { ...original, text: 'Replaced during navigation' })
  assert.equal(resumeDraft(session, memory, original), false)
  const stale = { ...original, binding: { ...original.binding!, snapshot: 'earlier' } }
  memory.getState().setDraft(review, stale)
  assert.equal(resumeDraft(session, memory, stale), false)
  assert.equal(session.getState().editor, null)
  assert.equal(session.getState().notes.length, 0)
})

test('a safety draft cannot overwrite another draft, reopen it under a different target, or follow a new revision', () => {
  const { session, memory } = sessionFor()
  session.getState().startNote('question', { ask: true })
  memory.getState().setDraft(review, { intent: 'question', text: 'Keep my words.' })
  const editor = session.getState().editor
  const draft = memory.getState().of(review).draft
  assert.equal(draftSafetyComment(session, memory, decision), false)
  assert.equal(session.getState().editor, editor)
  session.getState().closeEditor()
  assert.equal(draftSafetyComment(session, memory, decision), false)
  assert.equal(memory.getState().of(review).draft, draft)
  assert.equal(session.getState().editor, null)
  memory.getState().setDraft(review, null)
  session.getState().adopt({ ...review, change: { ...review.change, base: 'b'.repeat(40) } })
  assert.equal(draftSafetyComment(session, memory, decision), false)
  assert.equal(session.getState().editor, null)
})

test('deeper safety check is an explicit, focused, read-only request at the reviewed range', () => {
  const { session } = sessionFor()
  const sent: string[] = []
  const scope = safetyScope(decision)
  const ask = async (text: string) => { sent.push(text); return true }
  assert.equal(sent.length, 0)
  assert.ok(startInvestigation(session, scope, 'safety', ask))
  assert.equal(sent.length, 1)
  for (const term of [title, 'failed', `${review.change.base}..${review.change.head}`, 'rollback', 'do not edit code', 'Do not post']) assert.ok(sent[0]!.includes(term), term)
  session.getState().adopt({ ...review, change: { ...review.change, head: 'a'.repeat(40) } })
  assert.equal(startInvestigation(session, scope, 'safety', ask), null)
  assert.equal(sent.length, 1)
})

test('a narrower walkthrough keeps its sidebar open on subsequent steps and when returning', () => {
  const { session, draw } = sessionFor()
  const chrome = { live: false, preparation: status, assessment: null, ask: null, close() {}, rebuild() {} }
  // Server rendering uses this snapshot rather than subscribing to later moves.
  session.getInitialState = session.getState
  const last = session.getState().walk.steps.length - 1
  assert.ok(last > 0)
  for (const index of [0, 1, last, 0]) {
    session.getState().walkTo(index)
    assert.equal(session.getState().walk.index, index)
    for (const width of [1024, 1280, 1440, 2240]) {
      const html = draw(createElement(StepsPanel, { canvas: { width, height: 900 }, chrome, brief: index === 0 }))
      assert.match(html.match(/<aside[^>]*>/)?.[0] ?? '', /data-open="true"/, `Step ${index + 1} at ${width}px`)
    }
  }
})

test('the sidebar names the test and keeps actions local in preview across brief, story and roam', () => {
  const { session, draw } = sessionFor()
  const chrome = { live: false, preparation: status, assessment: null, ask: null, verdict: null, close() {}, rebuild() {} }
  for (const mode of ['brief', 'story', 'roam'] as const) {
    session.getState().setMode(mode === 'roam' ? 'roam' : 'story')
    const html = draw(createElement(StepsPanel, { canvas: { width: 1200, height: 800 }, chrome, brief: mode === 'brief' }))
    const sidebar = html.slice(html.indexOf('<aside'))
    const outsideGuide = sidebar.replace(/<nav aria-label="In this brief"[^>]*>[\s\S]*?<\/nav>/, '')
    assert.doesNotMatch(outsideGuide, /open questions?|Needs a look|Show \d+ more|Other paths|>Evidence<|Needs you|data-discuss/i)
    assert.match(sidebar, /data-rv-submit/)
    assert.match(sidebar, /Review actions/)
    assert.ok(sidebar.includes(title))
    assert.equal(sidebar.match(/Open test/g)?.length, 1)
    assert.match(html, /Draft safety comment/)
    assert.doesNotMatch(html, /Ask agent to check safety|aria-label="Investigate:/)
  }
})

test('S offers concrete follow-up without a verdict connection, preserving the current stop and local comments', () => {
  const { draw, memory, session } = sessionFor()
  const note = memory.getState().addNote(review, { intent: 'comment', text: 'Check the receipt timestamp.', step: review.story[1]!.id, target: { kind: 'node', node: check.id } })!
  const sent = { ...note, id: 'old', sent: 4, text: 'Already posted.' }
  const props = { review, notes: [note, sent], status, decision, asked: { choice: null, key: 1 }, onClose() {} }
  const before = session.getState()
  const preview = draw(createElement(Submit, { ...props, live: false, verdict: null }))
  assert.match(preview, /Local preview/)
  assert.ok(preview.includes(title))
  assert.match(preview, /Open test/)
  assert.match(preview, /Check the receipt timestamp/)
  assert.match(preview, /Edit comment/)
  assert.doesNotMatch(preview, /Already posted|data-remove|Approve and merge|data-verdict|Ask agent/)
  assert.equal(session.getState(), before)
  assert.deepEqual(memory.getState().notesOf(review), [note])
  const connected = draw(createElement(Submit, { ...props, review: { ...review, id: 'pr:a/b/33' }, live: true, verdict: async () => { throw Error('Must not run') } }))
  assert.match(connected, /Request changes/)
  assert.doesNotMatch(connected, /Local preview|Approve and merge/)
})

test('the actions dialog opens a waiting Action Item only for the current live revision, never a snapshot', () => {
  const { draw } = sessionFor()
  const summary = { deploy: 'risky', level: 'high', critical: false, needsYou: 1, worthALook: 0, safe: 0, storyBy: 'host', at: '' } as const
  const fix = { state: 'waiting', round: 1, rounds: 2, action: 'check-receipt' } as const
  const current = { ...status, assessment: { state: 'ready', head: review.change.head, summary, fix } } as const
  const base = { review, notes: [], status: current, decision, asked: { choice: null, key: 1 }, onClose() {} }
  const connected = { ...base, live: true, verdict: async () => { throw Error('No submission on open') } }
  assert.match(draw(createElement(Submit, connected)), /Open this Action Item/)
  assert.doesNotMatch(draw(createElement(Submit, { ...connected, status: { ...current, stale: true } })), /Open this Action Item/)
  assert.doesNotMatch(draw(createElement(Submit, { ...base, live: false })), /Open this Action Item/)
  const refreshing = draw(createElement(Submit, { ...base, status: { ...current, landing: { state: 'refreshing', message: 'Checking revision.' } }, live: true }))
  assert.match(refreshing, /Checking revision/)
  assert.doesNotMatch(refreshing, /Draft safety comment|data-verdict/)
})

test('while the graph and editor are still preparing there is no draft or investigation control', () => {
  const { draw } = sessionFor()
  const chrome = { live: false, preparing: true, preparation: status, assessment: null, ask: null, verdict: null, close() {}, rebuild() {} }
  const html = draw(createElement(StepsPanel, { canvas: { width: 1200, height: 800 }, chrome }))
  assert.doesNotMatch(html, /Draft safety comment|Open test|Ask agent/)
})

test('a saved assessment without host status gives its reason once and still offers a draft', () => {
  const local = { ...review, nodes: [], models: [], notices: [] }
  const { draw } = sessionFor(local)
  const summary = { deploy: 'risky' as const, why: 'Retries may duplicate the receipt.', level: 'high' as const, critical: true, needsYou: 1, worthALook: 0, safe: 0, storyBy: 'host' as const, at: '' }
  const assessment = { head: local.change.head, summary, story: '', units: null, triage: null, blind: null, progress: null, nodes: [] }
  const chrome = { live: false, preparation: null, assessment, ask: null, verdict: null, close() {}, rebuild() {} }
  const children = createElement(StepsPanel, { canvas: { width: 1200, height: 800 }, chrome })
  const html = draw(children)
  assert.equal(html.split(summary.why).length, 2)
  assert.match(html, /Draft safety comment/)
  assert.doesNotMatch(html, /Ask agent|Risky to deploy/)
})

test('proof rows name the run and use the native proof shortcut without repeating a summary', () => {
  const { draw } = sessionFor()
  const row = { spec: 'Receipt.tla', file: 'Receipt.tla', run: 'proof', tone: 'bad' as const, said: 'AtMostOnce breaks' }
  const html = draw(createElement(WhatMatters, { matters, status, decision: null, models: [row], ask: null }))
  assert.match(html, /Receipt\.tla/)
  assert.match(html, /AtMostOnce breaks/)
  assert.match(html, /Open proof/)
  assert.match(html, /data-proof-from="row:Receipt.tla"/)
  assert.doesNotMatch(html, /truncate|Models and proofs/)
})

test('only high risks remain accessible, with no repeated counts or unsolicited sends', () => {
  const { draw } = sessionFor()
  const units = Array.from({ length: 6 }, (_, index) => ({ key: `${index}`, text: index === 5 ? 'Missing rollback' : `Unrelated ${index}`, level: index === 5 ? 'high' as const : 'mid' as const, critical: false, step: 1, node: null, asks: 'What breaks?' }))
  let sent = 0
  const props = { matters: { ...matters, units }, status, decision, models: [], ask: async () => { sent++; return true } }
  const html = draw(createElement(WhatMatters, props))
  assert.match(html, /Missing rollback/)
  assert.doesNotMatch(html, /Unrelated|11 open questions|Needs a look|Show \d+ more|Other paths|truncate/)
  assert.match(html, /Ask agent to check safety/)
  assert.match(html, /Check the failing test/)
  assert.match(html, /Open test/)
  const historical = draw(createElement(WhatMatters, { ...props, status: { ...status, stale: true } }))
  assert.doesNotMatch(historical, /Draft safety comment|Ask agent to check safety|aria-label="Investigate:/)
  assert.equal(sent, 0)
})
