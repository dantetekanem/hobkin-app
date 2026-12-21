import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement, Fragment, useState } from 'react'
import type { CommandArgs, CommandResults } from '#shared/commands/registry.ts'
import type { AssessmentSummary, ChangeAssessment, ReviewSuggestion } from '#shared/review/assessment.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { Review } from '#shared/review/types.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import { createReviewLoader, type ReviewCommands } from '../src/features/review/loader.ts'
import { createReviewSuggestions } from '../src/features/review/suggested-comments.ts'
import { createVerdictChoices, type VerdictCommands } from '../src/features/review/verdict.ts'
import { submitKey, submitOf } from '../src/features/review/panel/foot.ts'
import { Submit } from '../src/features/review/panel/Submit.tsx'
import { SuggestedComments } from '../src/features/review/panel/SuggestedComments.tsx'
import { reviewMemory, StageProvider } from '../src/features/review/state/context.tsx'
import { createSession } from '../src/features/review/state/session.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { mountView } from './view-draws.ts'

const PULL = 'pr:fixture/project/9'
const WORK = 'change:project:task'
const base = 'a'.repeat(40), head = 'b'.repeat(40)
const review = { id: PULL, snapshot: 'c'.repeat(64), change: { base, head } }
const first: ReviewSuggestion = { id: '1'.repeat(24), level: 'mid', side: 'added', path: 'app.ts', line: 3, text: 'Keep the previous label when no replacement is found.' }
const second: ReviewSuggestion = { id: '2'.repeat(24), level: 'high', side: 'deleted', path: 'app.ts', line: 7, text: 'Preserve the empty-list guard before indexing.' }
const summary: AssessmentSummary = { range: { base, head }, level: 'high', critical: false, needsYou: 1, worthALook: 1, safe: 0, storyBy: 'model', at: '2026-12-03T12:00:00Z' }
const assessment: ChangeAssessment = { head, summary, suggestions: [first, second], story: '', units: null, triage: null, blind: null, progress: null, nodes: [] }
const status: ReviewStatus = { id: PULL, state: 'ready', phase: null, stale: false, head, error: null, preparedAt: summary.at, storyBy: 'host', assessment: { head, state: 'ready', summary } }
const example = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const displayed = { ...example, id: review.id, change: { ...example.change, ...review.change } }

function suggestions() {
  const store = createReviewSuggestions()
  store.sync(review, assessment, status)
  return store
}

test('default selection follows display order, retains individual exclusions on the same comparison, and resets at a new range', () => {
  const store = suggestions()
  assert.deepEqual(store.getState().drafts?.ids, [first.id, second.id])
  store.toggle(first.id, false)
  const unchecked = store.getState().drafts
  store.sync(review, assessment, { ...status, notesAt: 42 })
  assert.equal(store.getState().drafts, unchecked, 'unrelated status traffic is not a new preview revision')
  assert.deepEqual(store.getState().drafts?.ids, [second.id])
  store.sync({ ...review, snapshot: 'd'.repeat(64) }, assessment, status)
  assert.notEqual(store.getState().drafts, unchecked, 'a replacement graph invalidates a preview')
  assert.deepEqual(store.getState().drafts?.ids, [second.id], 'a replacement graph on the same range keeps the exclusions')
  store.sync(review, { ...assessment, suggestions: [second, first] }, status)
  store.toggle(first.id, true)
  assert.deepEqual(store.getState().drafts?.ids, [second.id, first.id])
  store.toggle(first.id, false)
  const moved = 'c'.repeat(40)
  const another = { ...summary, range: { base: moved, head } }
  store.sync({ ...review, change: { base: moved, head } }, { ...assessment, summary: another }, { ...status, startsAt: moved, assessment: { head, state: 'ready', summary: another } })
  assert.deepEqual(store.getState().drafts?.ids, [first.id, second.id])
})

test('only the exact non-carried live assessment is selectable', () => {
  for (const next of [null, { ...status, head: null }, { ...status, stale: true }, { ...status, historical: { base, head } }, { ...status, id: WORK }, { ...status, assessment: { head, state: 'running' } as const }, { ...status, assessment: { head, state: 'ready', summary: { ...summary, at: 'new run' } } as const }]) {
    const store = suggestions()
    store.sync(review, assessment, next)
    assert.equal(store.getState().drafts, null)
  }
  const store = suggestions()
  store.sync(review, { ...assessment, summary: { ...summary, carried: { from: head, why: 'test', tests: 1 } } }, status)
  assert.equal(store.getState().drafts, null)
})

type Preview = CommandResults['review.preview']
type Args = CommandArgs<'review.preview'> | CommandArgs<'review.verdict'>
function journey(id = PULL, commandPreview?: (verdict: Verdict) => Promise<Preview>) {
  const store = suggestions()
  const calls: Array<{ name: string; args: Args }> = []
  const command = (async (name: string, args: Args) => {
    calls.push({ name, args })
    if (name === 'review.preview') return commandPreview ? commandPreview(args.verdict) : preview(args.verdict)
    return { message: 'Done' }
  }) as VerdictCommands
  const choices = createVerdictChoices({ id, head, command, saveNotes: async () => {}, current: () => true, suggestions: () => store.getState().drafts })
  return { choices, store, calls }
}
const preview = (verdict: Verdict): Preview => ({ verdict, lines: ['Exact host action'], confirm: 'c'.repeat(64) })

test('only comment-sending verdicts on both presses carry the same ordered selection; an empty selection is omitted', async () => {
  for (const [id, verdict, omit] of [[PULL, 'approve-merge', false], [PULL, 'comment', false], [PULL, 'discard-branch', true], [WORK, 'request-changes', false], [WORK, 'approve', true]] as const) {
    const { choices, store, calls } = journey(id)
    store.toggle(first.id, false)
    await choices.press(verdict)
    assert.deepEqual(calls.map(({ args }) => args.suggestionIds), [omit ? undefined : [second.id]])
    await choices.press(verdict)
    assert.deepEqual(calls.map(({ args }) => args.suggestionIds), omit ? [undefined, undefined] : [[second.id], [second.id]])
    assert.equal(calls[0]?.args.suggestionIds, calls[1]?.args.suggestionIds)
    choices.dispose()
  }
  const { choices, store, calls } = journey()
  store.toggle(first.id, false)
  store.toggle(second.id, false)
  await choices.press('comment')
  await choices.press('comment')
  assert.ok(calls.every(({ args }) => !Object.hasOwn(args, 'suggestionIds')))
  choices.dispose()
})

test('changing a selection during the first host call invalidates it, even if the old selection is restored', async () => {
  let resolve!: (value: Preview) => void
  let markStarted!: () => void
  const pending = new Promise<Preview>((done) => { resolve = done })
  const started = new Promise<void>((done) => { markStarted = done })
  const { choices, store, calls } = journey(PULL, async () => { markStarted(); return pending })
  const ask = choices.press('comment')
  await started
  store.toggle(first.id, false)
  store.toggle(first.id, true)
  resolve(preview('comment'))
  await ask
  assert.equal(choices.armed(), null)
  assert.equal(choices.getState().busy, false)
  assert.deepEqual(calls.map(({ name }) => name), ['review.preview'])
  choices.dispose()
})

test('a different assessment revokes permission to confirm an already shown preview', async () => {
  const { choices, store, calls } = journey()
  await choices.press('approve')
  const replacement = { ...summary, at: '2026-12-04T11:00:00Z' }
  store.sync(review, { ...assessment, summary: replacement }, { ...status, assessment: { head, state: 'ready', summary: replacement } })
  await choices.confirm()
  assert.equal(choices.armed(), null)
  assert.deepEqual(calls.map(({ name }) => name), ['review.preview'])
  choices.dispose()
})

test('receipt refresh retries a failed read and adopts the unsent suggestions without replacing the graph', async () => {
  let receipt = 0
  const command = (async (name: string) => {
    const now = { ...status, notesAt: receipt ? 1 : 0 }
    if (name === 'review.status') return now
    assert.equal(name, 'review.get')
    if (receipt === 1) {
      receipt++
      throw new Error('Synthetic transient read failure')
    }
    return { review: displayed, status: now, notes: { entries: [], draft: null }, assessment: receipt ? { ...assessment, suggestions: [second] } : assessment }
  }) as ReviewCommands
  const loader = createReviewLoader({ id: PULL, scope: 'host:fixture:receipt', memory: createReviewMemory(), command })
  try {
    await loader.load()
    const graph = loader.getState().review
    assert.ok(graph)
    assert.deepEqual(loader.getState().assessment?.suggestions, [first, second])
    receipt++
    await loader.check()
    assert.deepEqual(loader.getState().assessment?.suggestions, [first, second])
    await loader.check()
    assert.equal(loader.getState().review, graph)
    assert.deepEqual(loader.getState().assessment?.suggestions, [second])
  } finally {
    loader.dispose()
  }
})

test('native Submit shares the review selection, allows just suggestions, and disarms when a checkbox changes', async () => {
  const store = suggestions()
  const stage = { session: createSession(displayed, reviewMemory), source: {} as never, camera: {} as never, suggestions: store }
  const calls: Array<{ name: string; args: Args }> = []
  const command = (async (name: string, args: Args) => {
    calls.push({ name, args })
    return name === 'review.preview' ? preview(args.verdict) : { message: 'Done' }
  }) as VerdictCommands
  let setOpen!: (open: boolean) => void
  function ReviewActions() {
    const [open, show] = useState(true)
    setOpen = show
    return createElement(StageProvider, { value: stage, children: createElement(Fragment, null,
      createElement(SuggestedComments, { className: 'fixture-review' }),
      open ? createElement(Submit, { review: displayed, notes: [], verdict: command, live: true, status, asked: { choice: null, key: 1 }, onClose: () => show(false) }) : null,
    ) })
  }
  const mounted = await mountView(() => createElement(ReviewActions), true)
  try {
    const page = mounted.container
    const dialog = () => page.querySelector('[role="dialog"]')!
    const checkboxes = () => page.querySelectorAll('input[data-review-comment-checkbox]')
    const publish = () => dialog().querySelector('button[data-verdict="comment"]')!
    assert.deepEqual(checkboxes().map((box) => box.checked), [true, true, true, true])
    assert.match(dialog().textContent, /Sends 2 suggested comments/)
    assert.equal(publish().disabled, false, 'suggestion drafts suffice without authored notes')
    await mounted.change(() => publish().click())
    assert.equal(String(publish().getAttribute('data-armed')), 'true')
    await mounted.change(() => checkboxes()[2]!.click())
    assert.deepEqual(checkboxes().map((box) => box.checked), [false, true, false, true])
    assert.equal(String(publish().getAttribute('data-armed')), 'false')
    assert.match(dialog().textContent, /Suggested comments changed/)
    await mounted.change(() => setOpen(false))
    await mounted.change(() => setOpen(true))
    assert.deepEqual(checkboxes().map((box) => box.checked), [false, true, false, true])
    await mounted.change(() => publish().click())
    await mounted.change(() => publish().click())
    assert.deepEqual(calls.map(({ name, args }) => [name, args.suggestionIds]), [
      ['review.preview', [first.id, second.id]], ['review.preview', [second.id]], ['review.verdict', [second.id]],
    ])
  } finally {
    await mounted.unmount()
  }
})

test('a focused suggestion checkbox never confirms a selected action via Enter or its shortcut', () => {
  const { lines } = submitOf(PULL, undefined, 0)
  const key = (key: string) => submitKey({ key, meta: false, ctrl: false, alt: false, shift: false, repeat: false, onButton: false, onSuggestion: true }, lines, 'approve')
  assert.deepEqual(key('Enter'), { do: 'none' })
  assert.deepEqual(key('a'), { do: 'none' })
  assert.equal(key(' '), null, 'Space toggles the focused native checkbox')
  assert.deepEqual(key('Escape'), { do: 'close' })
})
