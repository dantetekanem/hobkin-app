import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Unit } from '#shared/review/assessment.ts'
import type { Note } from '#shared/review/notes.ts'
import { NO_SPEC_NOTICE, type Review, type ReviewNode } from '#shared/review/types.ts'
import { arrange } from '../src/features/review/graph/arrange.ts'
import { toStepUnit } from '../src/features/review/reading/model.ts'
import { pullAssessment, pullReview } from '../src/features/review/sample/pull.ts'
import { briefOf, closingBrief, openingBrief, PARTS, type BriefPart } from '../src/features/review/story/brief.ts'
import { testsFor } from '../src/features/review/story/node-tests.ts'
import { modelsWords, plainSentences, ratingGap, testsWords } from '../src/features/review/story/words.ts'

const pull = pullReview('pr:hobkin-sample/storefront/482')
const units = pullAssessment().units!.units
const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review

/** The names of a card's parts, in the order it shows them. */
const names = (parts: readonly BriefPart[]) => parts.map((part) => part.part)
/** One part of a card, by its name. */
const partOf = <Name extends BriefPart['part']>(parts: readonly BriefPart[], name: Name) => parts.find((part): part is Extract<BriefPart, { part: Name }> => part.part === name)
/** Every word a card says, for what it must never say. */
const wordsOf = (parts: readonly BriefPart[]) => JSON.stringify(parts)

/** The card of each walk step of a review, as the story layer tells it. */
function stepCards(review: Review, rated: readonly Unit[] | undefined) {
  const nodeOf = new Map(review.nodes.map((node) => [node.id, node]))
  const graph = { edges: review.edges, groups: arrange(review).groups, nodeOf, paths: review.paths, covers: {} }
  return review.story.flatMap((step, index) => {
    if (step.kind !== 'walk') return []
    const unit = rated?.find((entry) => entry.id === step.unit)
    const tests = testsFor(step.focus, graph)
    const content = { kind: 'step' as const, key: step.id, step, index, total: review.story.length }
    return [{ step, unit, tests, parts: briefOf({ content, unit, blind: null, gap: ratingGap(rated), tests, models: [], from: true, graph }) }]
  })
}

test('every step card shows its parts in the BRIEF order, and a part with nothing to say takes no room', () => {
  let cards = 0
  for (const [review, rated] of [[pull, units], [sample, undefined]] as const) {
    for (const { step, unit, parts } of stepCards(review, rated)) {
      const order = names(parts)
      const where = `${review.id} ${step.id}: ${order.join(', ')}`
      assert.deepEqual(order, PARTS.filter((name) => order.includes(name)), `${where}: in the order every card has`)
      assert.deepEqual(order.slice(0, 2), ['eyebrow', 'claim'], `${where}: the step and its bottom line first`)
      assert.equal(partOf(parts, 'eyebrow')!.text, `Step ${review.story.indexOf(step) + 1} of ${review.story.length}`)
      assert.equal(partOf(parts, 'claim')!.text, step.title)
      // A part with nothing to say is not there at all.
      for (const part of parts) {
        if ('text' in part) assert.ok(part.text.trim(), `${where}: ${part.part} says nothing`)
        if (part.part === 'todo') assert.ok(part.items.length > 0, `${where}: nothing to do`)
      }
      // Why is one short paragraph: at most two sentences, about 220 characters.
      const why = partOf(parts, 'why')
      if (why) assert.ok(plainSentences(why.text).length <= 2 && why.text.length <= 220, `${where}: why is ${why.text.length} characters`)
      // The catch only for a part that needs a look; how sure on every card; Discuss for each question it leaves.
      assert.equal(partOf(parts, 'catch') != null, unit != null && unit.level !== 'safe', `${where}: the catch`)
      assert.ok(partOf(parts, 'sure'), `${where}: how sure`)
      const questions = unit?.questions.length ?? 0
      assert.equal(partOf(parts, 'todo')?.items.filter((item) => item.discuss).length ?? 0, questions, `${where}: a Discuss for each question`)
      cards += 1
    }
  }
  assert.ok(cards > 10)
})

test('the warning says what the evidence misses, not what correctly failed on revert', () => {
  const first = units[0]!
  const shown = (unit: Unit) => stepCards(pull, [unit])[0]!.parts
  const why_level = ['Tests that call it directly fail without the change. No test goes through a request to it.']
  const direct: Unit = { ...first, level: 'mid', critical: false, why_level,
    facts: { ...first.facts, proof: { value: 'isolated', evidence: 'unit.rb fails when Delivery#credit? is put back to base; no request reaches it' } },
    members: [{ name: 'credit?', what: 'Checks for a receipt.' }, { name: 'send', what: 'Sends a message.' }] }
  const gap = partOf(shown(direct), 'catch')!
  assert.match(gap.text, /request.*credit\?/)
  assert.doesNotMatch(gap.text, /fail/)
  const other = { ...direct, members: [{name: 'send', what: 'Sends a message.'}] }
  assert.doesNotMatch(partOf(shown(other), 'catch')!.text, /credit\?/, 'an unmatched symbol is not blamed')
  const high = { ...direct, level: 'high' as const, why_level: ['The balance is debited twice.', ...why_level] }
  assert.equal(partOf(shown(high), 'catch')?.text, 'The balance is debited twice.')
  const load: Unit = { ...direct, why_level: ['It takes effect at load, or adds to the schema.'],
    facts: { ...first.facts, effect: { value: 'load', evidence: 'initializer' }, undo: { value: 'rollback', evidence: 'release' } } }
  const parts = shown(load)
  assert.match(partOf(parts, 'catch')!.text, /loads/)
  assert.equal(partOf(parts, 'catch')!.tone, 'info')
  assert.deepEqual(toStepUnit(load).why, [partOf(parts, 'catch')!.text], 'the code panel should explain the same rule')
  assert.doesNotMatch(wordsOf(parts), /schema/)
})

test('the catch says what could break a part that needs a look, in one line, and how sure joins the proof and the tests', () => {
  const [high, mid, text, report] = stepCards(pull, units).map((card) => card.parts)

  // The first reason the part has its level, the first sentence of it: what could make it wrong.
  assert.deepEqual(partOf(high!, 'catch'), {
    part: 'catch',
    text: 'It runs for every reader of every post, and for the feed.',
    whole: units[0]!.why_level.join(' '),
    tone: 'bad',
  })
  assert.equal(partOf(mid!, 'catch')!.tone, 'warn')
  assert.equal(partOf(text!, 'catch'), undefined, 'a safe part has none')

  // One line of evidence: the proof and the tests together, a failure first to the eye. A press shows the tests.
  assert.equal(partOf(high!, 'sure')!.text, 'Proven by tests of this code alone · 7 tests, 1 without a result')
  const failing = partOf(mid!, 'sure')!
  assert.equal(failing.text, 'Proven against stand-ins · 6 tests, 1 fails')
  assert.equal(failing.tone, 'bad')
  assert.equal(failing.list, true)
  assert.ok(failing.whole.startsWith('Proven against stand-ins: '), 'the evidence for the proof in its tooltip')
  const untested = partOf(text!, 'sure')!
  assert.equal(untested.text, 'No runtime proof assigned')
  assert.equal(untested.list, false, 'nothing to press with no tests')
  assert.equal(partOf(report!, 'sure')!.tone, 'quiet', 'a test that did not run is no pass')

  // With no change review yet, how sure says so before the tests.
  const [first] = stepCards(sample, undefined)
  assert.match(partOf(first!.parts, 'sure')!.text, /^No change review yet · /)
})

test('with the code open the card keeps its eyebrow, its bottom line, where it is run from and how sure', () => {
  const { step, unit, tests } = stepCards(pull, units)[0]!
  const nodeOf = new Map(pull.nodes.map((node) => [node.id, node]))
  const content = { kind: 'step' as const, key: step.id, step, index: 1, total: pull.story.length }
  const parts = briefOf({ content, unit, blind: null, gap: null, tests, models: [], from: true, graph: { nodeOf, covers: {} }, compact: true })
  assert.deepEqual(names(parts), ['eyebrow', 'claim', 'from', 'sure'])
  assert.deepEqual(names(briefOf({ content, unit, blind: null, gap: null, tests, models: [], from: false, graph: { nodeOf, covers: {} }, compact: true })), ['eyebrow', 'claim', 'sure'], 'the way in only for changed code')
})

/** The notices of the user's review of "Migrate React Flow to version 13" (2026-12-03). */
const NOTICES = [
  'The call-graph scan stopped early (max_nodes), so some callers and callees may be missing.',
  'The life cycle around the change shows 6 unchanged definitions. Left out: 67 callers matched only by name.',
  NO_SPEC_NOTICE,
  'GraphCanvas: the scan found nothing that calls it, but the map wires a caller to it. None of its callers in the review leads to a way in.',
]
const mids = units.map((unit) => ({ ...unit, level: unit.level === 'safe' ? ('safe' as const) : ('mid' as const) }))
const passing = (count: number) => Array.from({ length: count }, (): Pick<ReviewNode, 'status'> => ({ status: 'passed' }))

test('passing related tests are not a green check for behavior that was never verified', () => {
  const content = { kind: 'step' as const, key: 'gap', step: pull.story[1]!, index: 1, total: pull.story.length }
  const first = units[0]!
  for (const value of ['none', 'unknown'] as const) {
    const unit: Unit = { ...first, facts: { ...first.facts, proof: { value, evidence: 'No matching check' } } }
    const show = (tests: Pick<ReviewNode, 'status'>[]) => partOf(briefOf({
      content, unit, tests, blind: null, gap: null, models: [], from: false, graph: { nodeOf: new Map(), covers: {} },
    }), 'sure')!
    const related = show(passing(11))
    assert.equal(related.tone, 'quiet')
    assert.match(related.text, /11 tests pass.*unverified/)
    assert.equal(show([{ status: 'failed' }]).tone, 'bad')
  }
})

test('the step reports incomplete model coverage rather than a universal pass', () => {
  assert.equal(modelsWords([{ tone: 'ok' }, { tone: 'warn' }]), '1 model incomplete')
  assert.equal(modelsWords([{ tone: 'warn' }, { tone: 'bad' }]), '1 model fails')
  const content = { kind: 'step' as const, key: 'first', step: pull.story[1]!, index: 1, total: pull.story.length }
  const parts = briefOf({ content, unit: units[0], blind: null, gap: null, tests: passing(1), models: [{ tone: 'warn' }],
    from: false, graph: { nodeOf: new Map(), covers: {} } })
  assert.equal(partOf(parts, 'sure')?.tone, 'quiet')
})

test('the opening is the BRIEF of the whole change: what it does, the call, the catch that matters most and how sure', () => {
  const step = { title: 'React Flow 13 migration for the proof and review graphs', text: 'Both canvases pass the app theme through `forceColorMode`. Camera and background code read dimensions and zoom from `useViewportStore`.' }
  const parts = openingBrief({ step, index: 0, total: 12, units: mids, notices: NOTICES, tests: passing(4) })
  assert.deepEqual(names(parts), ['eyebrow', 'claim', 'why', 'catch', 'sure'])
  assert.equal(partOf(parts, 'eyebrow')!.text, 'Step 1 of 12')
  assert.equal(partOf(parts, 'claim')!.text, 'No high-risk parts flagged', 'a partial scan is not a merge recommendation')
  assert.equal(partOf(parts, 'why')!.text, 'Both canvases pass the app theme through `forceColorMode`.', 'what it does, in one sentence')
  // A notice that limits how far the review can be trusted is one catch line, in plain words. No other notice shows.
  assert.equal(partOf(parts, 'catch')!.text, 'Callers may be missing: the scan stopped early.')
  for (const notice of NOTICES) assert.ok(!wordsOf(parts).includes(notice.slice(0, 40)), `the opening says nothing of "${notice}"`)
  assert.equal(partOf(parts, 'sure')!.text, '4 tests pass')
  // No count of files and lines, and no title again: the panel's header has them.
  assert.ok(!/files|\+\d|−\d|React Flow 13 migration/.test(wordsOf(parts)))

  // A part that can break is the catch that matters most, and the call counts what needs the reader.
  const rated = openingBrief({ step, index: 0, total: 6, units, notices: NOTICES, tests: [{ status: 'failed' }, ...passing(2)] })
  assert.equal(partOf(rated, 'claim')!.text, '1 part needs you')
  assert.equal(partOf(rated, 'catch')!.text, units[0]!.title)
  assert.deepEqual([partOf(rated, 'sure')!.text, partOf(rated, 'sure')!.tone], ['3 tests, 1 fails', 'bad'])
  const two = openingBrief({ step, index: 0, total: 6, units: units.map((unit) => ({ ...unit, level: 'high' as const })), notices: [], tests: [] })
  assert.equal(partOf(two, 'claim')!.text, '4 parts need you')
  assert.equal(partOf(two, 'sure')!.text, 'No tests in this change')

  // Nothing rated yet: said in place of the call. A large change summarized is a catch too.
  const draft = openingBrief({ step: { title: 'Migrate React Flow to version 13', text: 'This change has no spec, so the story follows its code.' }, index: 0, total: 9, units: undefined, notices: ['140 files are summarized without their parts, because this change is over 60 files or 4,000 changed lines.', NO_SPEC_NOTICE], tests: [] })
  assert.deepEqual(names(draft), ['eyebrow', 'claim', 'catch', 'sure'], 'the review\'s own words about the spec are no "what it does"')
  assert.equal(partOf(draft, 'claim')!.text, 'No change review yet')
  assert.equal(partOf(draft, 'catch')!.text, 'Parts may be missing: 140 files are only summarized.')
  // A notice of the review's own that limits nothing leaves the catch to the parts.
  assert.equal(partOf(openingBrief({ step, index: 0, total: 6, units: mids, notices: [NO_SPEC_NOTICE], tests: [] }), 'catch')!.text, units[0]!.title)
  assert.equal(partOf(openingBrief({ step, index: 0, total: 6, units: [], notices: [NO_SPEC_NOTICE], tests: [] }), 'catch'), undefined)
})

test('the closing says what is left, and Submit', () => {
  const note = (intent: Note['intent'], sent?: number): Note => ({ id: `${intent}-${sent ?? 'kept'}-${Math.random()}`, step: 's1', target: { kind: 'step' }, intent, text: 'A note', author: 'user', at: 1, ...(sent ? { sent } : {}) })
  const notes = [note('question'), note('question', 5), note('comment'), note('comment'), note('comment')]
  const parts = closingBrief({ index: 13, total: 14, notes, unseen: 2 })
  assert.deepEqual(names(parts), ['eyebrow', 'claim', 'todo'])
  assert.equal(partOf(parts, 'eyebrow')!.text, 'Step 14 of 14')
  assert.equal(partOf(parts, 'claim')!.text, '3 things are left')
  assert.deepEqual(partOf(parts, 'todo')!.items, [
    { text: '1 question waits to discuss', keys: '⌘D' },
    { text: '3 comments are not sent yet' },
    { text: '2 parts that need you are not seen yet', keys: 'U' },
    { text: 'Review actions', keys: 'S' },
  ])
  const done = closingBrief({ index: 13, total: 14, notes: [note('question', 5)], unseen: 0 })
  assert.equal(partOf(done, 'claim')!.text, 'Ready to submit')
  assert.deepEqual(partOf(done, 'todo')!.items, [{ text: 'Review actions', keys: 'S' }])
})

test('how sure says how many of the tests ran in CI rather than here (spec 087)', () => {
  const ci = { place: 'ci' as const, job: 'javascript-tests', url: 'https://github.com/o/r/actions/runs/1/job/7' }
  assert.equal(testsWords([{ status: undefined }, { status: 'not-run', runnerError: true }]), '1 test in a suite with errors')
  assert.equal(testsWords([{ status: 'passed' }, { status: 'not-run', runnerError: true }, { status: 'not-run' }]), '3 tests, 1 in suites with errors, 1 without a result')
  assert.equal(testsWords([{ status: 'passed', ranIn: ci }]), '1 test passes in CI')
  assert.equal(testsWords([{ status: 'failed', ranIn: ci }]), '1 test fails in CI')
  assert.equal(testsWords([{ status: 'passed' }, { status: 'passed', ranIn: ci }, { status: 'passed', ranIn: ci }]), '3 tests pass, 2 in CI')
  assert.equal(testsWords([{ status: 'passed' }, { status: 'failed', ranIn: ci }, { status: 'not-run' }]), '3 tests, 1 fails, 1 without a result, 1 in CI')
})
