import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { QuestionStep, StepReply } from '../../shared/protocol/question.ts'
import { answersOf, draftOf, finalAnswer, give, goTo, keyIntent, replyWords, reviewing, severalReply, startProgress, stepsOf, toggle, type KeyPlace } from '../src/features/questions/steps.ts'

const database: QuestionStep = {
  question: 'Which database should the cache use?',
  header: 'Database',
  choices: [
    { value: '1', label: 'Postgres', description: 'Already running here' },
    { value: '2', label: 'Redis' },
  ],
  other: true,
}
const checks: QuestionStep = {
  question: 'Which checks should run before a merge?',
  header: 'Checks',
  choices: [
    { value: '1', label: 'Tests' },
    { value: '2', label: 'Lint' },
    { value: '3', label: 'Types' },
  ],
  multiple: true,
  other: true,
}
const deploy: QuestionStep = { question: 'Deploy it after the merge?', choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], other: false }
const steps = [database, checks, deploy]

test('a plain question is one step, with its own words and choices, and takes the user\'s words unless it says it does not', () => {
  const plain = { id: 'a', from: 'hobkin', question: 'Promote it?', tldr: 'Staging is ready.', choices: [{ value: 'go', label: 'Promote it' }, { value: 'wait', label: 'Wait' }] }
  assert.deepEqual(stepsOf(plain), [{ question: 'Promote it?', tldr: 'Staging is ready.', choices: plain.choices, other: true }])
  assert.equal(stepsOf({ ...plain, other: false })[0]!.other, false)
  assert.equal(stepsOf({ ...plain, steps })[2], deploy, 'a question asked in steps keeps its own')
})

test('each answer moves on to the next question still unanswered, and the review comes once every one has its answer', () => {
  let progress = startProgress(steps)
  assert.equal(progress.at, 0)

  progress = give(progress, steps, 0, { value: '2' })
  assert.equal(progress.at, 1, 'on to the next')
  progress = give(progress, steps, 1, { values: ['1', '3'] })
  assert.equal(progress.at, 2)
  assert.equal(reviewing(progress), false)
  assert.equal(answersOf(progress), null, 'nothing goes until every question has its answer')

  progress = give(progress, steps, 2, { value: 'no' })
  assert.equal(reviewing(progress), true)
  assert.deepEqual(answersOf(progress), [{ value: '2' }, { values: ['1', '3'] }, { value: 'no' }])
})

test('going back to change an answer comes back to the review, and an answer skipped ahead of is asked next', () => {
  let progress = startProgress(steps)
  progress = give(progress, steps, 0, { value: '1' })
  progress = give(progress, steps, 1, { values: ['2'] })
  progress = give(progress, steps, 2, { value: 'yes' })

  progress = goTo(progress, 0)
  assert.equal(progress.at, 0)
  progress = give(progress, steps, 0, { typed: '  SQLite, for now ' })

  assert.equal(reviewing(progress), true, 'every question still has its answer')
  assert.deepEqual(progress.given[0], { typed: 'SQLite, for now' }, 'own words are kept without their spaces')

  // Skipping ahead leaves a question behind, and answering the last one comes back to it.
  let skipped = goTo(startProgress(steps), 2)
  skipped = give(skipped, steps, 2, { value: 'yes' })

  assert.equal(skipped.at, 0, 'it wraps to the first question still unanswered')
})

test('a plain question sends its one answer as it always did, and questions in steps send theirs together', () => {
  const plain = { id: 'a', from: 'hobkin', question: 'Promote it?', choices: [{ value: 'go', label: 'Promote it' }, { value: 'wait', label: 'Wait' }] }
  assert.deepEqual(finalAnswer(plain, [{ value: 'go' }]), { value: 'go' })
  assert.deepEqual(finalAnswer(plain, [{ typed: 'After lunch' }]), { typed: 'After lunch' })
  assert.equal(finalAnswer(plain, [{ values: ['go'] }]), null, 'a plain question takes one choice')
  assert.equal(finalAnswer(plain, []), null)

  const answers = [{ value: '1' }, { values: ['1', '2'] }, { value: 'no' }]
  assert.deepEqual(finalAnswer({ ...plain, steps }, answers), { answers })
})

test('the review opens only once every question has its answer, and moving stays within the steps', () => {
  const start = startProgress(steps)
  assert.equal(goTo(start, 3), start, 'no review with questions unanswered')
  assert.equal(goTo(start, -1), start)
  assert.equal(goTo(start, 9), start)
  assert.equal(goTo(start, 1).at, 1)
})

test('an answer a question does not take changes nothing', () => {
  const start = startProgress(steps)
  const refused: [number, StepReply][] = [
    [0, { value: '9' }],
    [0, { values: ['1'] }],
    [0, { typed: '   ' }],
    [1, { values: [] }],
    [1, { values: ['1', '1'] }],
    [1, { values: ['4'] }],
    [2, { typed: 'Only on Fridays' }],
    [5, { value: '1' }],
  ]
  for (const [index, reply] of refused) {
    assert.equal(give(start, steps, index, reply), start, JSON.stringify(reply))
  }
})

test('picks keep the order of the choices, and a question that takes several answers with its picks, the user\'s words, or both', () => {
  assert.deepEqual(toggle(checks, [], '3'), ['3'])
  assert.deepEqual(toggle(checks, ['3'], '1'), ['1', '3'])
  assert.deepEqual(toggle(checks, ['1', '3'], '3'), ['1'])
  assert.deepEqual(toggle(checks, ['1'], 'nope'), ['1'])

  assert.deepEqual(severalReply(['1'], ''), { values: ['1'] })
  assert.deepEqual(severalReply(['1', '2'], ' and the smoke test '), { values: ['1', '2'], typed: 'and the smoke test' })
  assert.deepEqual(severalReply([], 'Only the smoke test'), { typed: 'Only the smoke test' })
  assert.equal(severalReply([], '  '), null)
})

test('the review says each answer in words: the labels picked, then the user\'s own', () => {
  assert.equal(replyWords(database, { value: '1' }), 'Postgres')
  assert.equal(replyWords(checks, { values: ['1', '3'], typed: 'the smoke test' }), 'Tests, Types, the smoke test')
  assert.equal(replyWords(deploy, { typed: 'Ask me on Monday' }), 'Ask me on Monday')
})

test('coming back to a question shows what it was answered with', () => {
  assert.deepEqual(draftOf(database, null), { selected: 0, picks: [], typed: '' })
  assert.deepEqual(draftOf(database, null, '2'), { selected: 1, picks: [], typed: '' }, 'the pick is selected first')
  assert.deepEqual(draftOf(database, { value: '2' }), { selected: 1, picks: [], typed: '' })
  assert.deepEqual(draftOf(database, { typed: 'SQLite' }), { selected: 2, picks: [], typed: 'SQLite' }, 'own words select the field')
  assert.deepEqual(draftOf(checks, { values: ['2', '3'], typed: 'smoke' }), { selected: 1, picks: ['2', '3'], typed: 'smoke' })
})

const place = (more: Partial<KeyPlace> = {}): KeyPlace => ({ steps: 1, at: 0, choices: 3, multiple: false, other: true, selected: 0, inField: false, ...more })

test('the keys of one plain question stay as they were', () => {
  assert.deepEqual(keyIntent('2', place()), { kind: 'choose', index: 1 }, 'a number answers at once')
  assert.equal(keyIntent('4', place()), null, 'a number past the choices does nothing')
  assert.deepEqual(keyIntent('ArrowDown', place({ selected: 2 })), { kind: 'move', to: 3 }, 'down from the last choice goes into the field')
  assert.deepEqual(keyIntent('ArrowDown', place({ selected: 2, other: false })), { kind: 'move', to: 2 }, 'with no field it stays')
  assert.deepEqual(keyIntent('ArrowUp', place({ selected: 0 })), { kind: 'move', to: 0 })
  assert.deepEqual(keyIntent('Enter', place({ selected: 1 })), { kind: 'choose', index: 1 })
  assert.deepEqual(keyIntent('a', place()), { kind: 'type' }, 'a letter goes to the field')
  assert.equal(keyIntent('a', place({ other: false })), null)
  assert.deepEqual(keyIntent('Escape', place()), { kind: 'later' })
  assert.equal(keyIntent('ArrowRight', place()), null, 'one question has no other step to go to')

  const field = place({ selected: 3, inField: true })
  assert.deepEqual(keyIntent('ArrowUp', field), { kind: 'move', to: 2 })
  assert.deepEqual(keyIntent('Enter', field), { kind: 'done' })
  assert.equal(keyIntent('a', field), null, 'the field takes its own letters')
  assert.equal(keyIntent('ArrowLeft', field), null, 'and moves its own caret')
  assert.deepEqual(keyIntent('Escape', field), { kind: 'later' })
})

test('a question that takes several toggles with numbers and Space, and Enter answers it', () => {
  const several = place({ multiple: true, selected: 1 })
  assert.deepEqual(keyIntent('3', several), { kind: 'toggle', index: 2 })
  assert.deepEqual(keyIntent(' ', several), { kind: 'toggle', index: 1 })
  assert.deepEqual(keyIntent('Enter', several), { kind: 'done' })
  assert.equal(keyIntent(' ', place()), null, 'Space never answers a question that takes one')
})

test('questions in a row move with the arrows and Tab, and the review sends them or goes back to one', () => {
  const second = place({ steps: 3, at: 1 })
  assert.deepEqual(keyIntent('ArrowRight', second), { kind: 'step', to: 2 })
  assert.deepEqual(keyIntent('ArrowLeft', second), { kind: 'step', to: 0 })
  assert.deepEqual(keyIntent('Tab', second), { kind: 'step', to: 2 })
  assert.deepEqual(keyIntent('Tab', second, { shift: true }), { kind: 'step', to: 0 })
  assert.deepEqual(keyIntent('Tab', place({ steps: 3, at: 1, inField: true, selected: 3 })), { kind: 'step', to: 2 }, 'Tab leaves the field for the next question')

  const review = place({ steps: 3, at: 3 })
  assert.deepEqual(keyIntent('Enter', review), { kind: 'send' })
  assert.deepEqual(keyIntent('2', review), { kind: 'step', to: 1 }, 'a number opens that question again')
  assert.equal(keyIntent('4', review), null)
  assert.deepEqual(keyIntent('ArrowLeft', review), { kind: 'step', to: 2 })
  assert.deepEqual(keyIntent('Escape', review), { kind: 'later' })
  assert.equal(keyIntent('a', review), null)
})
