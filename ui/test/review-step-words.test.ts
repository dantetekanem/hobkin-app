import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pullAssessment } from '../src/features/review/sample/pull.ts'
import { isBlindNote, plainSentences, proofWords, ratingGap, tldrOf, watchWords } from '../src/features/review/story/words.ts'

const units = pullAssessment().units!.units

test('what to watch is said for a unit that needs a look, and only for one', () => {
  const high = units.find((unit) => unit.level === 'high')!
  const watch = high.watch === 'not assessed' ? null : high.watch
  const lines = watchWords(high)
  // Each signal, each gap nothing watches, and the way back.
  assert.equal(lines.length, watch!.signals.length + watch!.gaps.length + 1)
  assert.ok(lines[0]!.includes(watch!.signals[0]!.name) && lines[0]!.includes(watch!.signals[0]!.at))
  for (const unit of units.filter((entry) => entry.level === 'safe')) assert.deepEqual(watchWords(unit), [])
  // A fact says what it means and the evidence for it.
  assert.ok(proofWords(high.facts).includes(high.facts.proof.evidence))
})

test("a step's TL;DR is one short paragraph of plain words, never the engine's", () => {
  const engine = "show in app/controllers/comments_controller.rb (lines 2 to 13) was changed, with 4 changed lines. Effect: behaviour (executable lines changed (from patterns)). It now loads the comment's post first. Stop 1. Reached from ErrorsController#show (controller), ErrorsController#show."
  // The engine's own sentences go: what it found by pattern, the stop it is on.
  assert.deepEqual(plainSentences(engine), ["show in app/controllers/comments_controller.rb (lines 2 to 13) was changed, with 4 changed lines.", "It now loads the comment's post first."])
  assert.deepEqual(plainSentences('Floor rule 3: no test executes the changed lines.'), ['No test executes the changed lines.'])

  // The step's own words come first, at most two sentences and about 220 characters (the BRIEF's why, 2026-12-03).
  const unit = { title: 'show loads the post first', what: 'It loads the post before the comment. Then it renders both.' }
  assert.equal(tldrOf({ text: 'One. Two. Three. Four.' }, unit), 'One. Two.')
  const long = `${'A sentence that goes on and on about what changed. '.repeat(10)}`.trim()
  assert.ok(tldrOf({ text: long }, unit).length <= 220)
  assert.ok(tldrOf({ text: 'x'.repeat(500) }, unit).endsWith('…') && tldrOf({ text: 'x'.repeat(500) }, unit).length <= 220)
  // Without words of its own, or only a count of lines, the unit's first sentence says it.
  assert.equal(tldrOf({ text: '' }, unit), 'It loads the post before the comment.')
  assert.equal(tldrOf({ text: '4 lines added and 1 line removed.' }, unit), 'It loads the post before the comment.')
  assert.equal(tldrOf({ text: 'Effect: behaviour (from patterns).' }, null), '')
})

test("the blind check's notes are told apart from the reviewer's questions", () => {
  const blind = { text: 'The blind check could not decide from the story alone: "who calls show". Can you settle it?', why: 'The blind check reads only the story and the units, and this was not in them.' }
  assert.equal(isBlindNote(blind), true)
  assert.equal(isBlindNote({ text: 'Should a tag in a code block link?', why: 'No test covers it.' }), false)
})

test('a change review that found nothing that runs is not a missing review', () => {
  // No units yet: the change has not been rated. No units at all: it was rated, and nothing that runs changed.
  assert.ok(ratingGap(undefined), 'not rated yet')
  assert.ok(ratingGap([]), 'rated, with nothing to tell')
  assert.notEqual(ratingGap([]), ratingGap(undefined), 'the two never read the same')
  assert.equal(ratingGap(units), null, 'a rated change with units needs no such line')
})
