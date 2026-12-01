import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAIT_MS, advance, answer, current, defer, emptyQueue, freshWait, onSheet, shouldPeek, raise, timeLeft, type Question } from '../src/features/questions/queue.ts'

const question = (id: string): Question => ({
  id,
  from: 'hobkin',
  question: `Question ${id}?`,
  choices: [
    { value: 'yes', label: 'Yes' },
    { value: 'no', label: 'No' },
  ],
})

test('questions show one at a time, in order', () => {
  let queue = raise(raise(emptyQueue, question('a')), question('b'))

  assert.equal(current(queue)?.id, 'a')
  assert.deepEqual(current(queue) && { at: queue.waiting.indexOf(current(queue)!) + 1, of: queue.waiting.length }, { at: 1, of: 2 })

  queue = answer(queue, 'a', { value: 'yes' })
  assert.equal(current(queue)?.id, 'b')

  queue = answer(queue, 'b', { value: 'no' })
  assert.equal(current(queue), null)
})

test('a question raised twice waits once', () => {
  const queue = raise(raise(emptyQueue, question('a')), question('a'))
  assert.equal(queue.waiting.length, 1)
})

test('a number, a click or Enter answers with the choice', () => {
  const queue = answer(raise(emptyQueue, question('a')), 'a', { value: 'no' })

  assert.equal(queue.waiting.length, 0)
  assert.deepEqual(queue.answered, [{ id: 'a', answer: { value: 'no' } }])
})

test('a choice the question does not offer answers nothing', () => {
  const before = raise(emptyQueue, question('a'))
  assert.equal(answer(before, 'a', { value: 'maybe' }), before)
})

test('typed text answers, and an empty field does not', () => {
  const before = raise(emptyQueue, question('a'))

  assert.equal(answer(before, 'a', { typed: '   ' }), before, 'only spaces is empty')
  assert.deepEqual(answer(before, 'a', { typed: '  ask me tomorrow ' }).answered, [{ id: 'a', answer: { typed: 'ask me tomorrow' } }])
})

test('a question asked in steps is answered with an answer each step takes, all together', () => {
  const steps = [
    { question: 'Which database?', choices: [{ value: '1', label: 'Postgres' }, { value: '2', label: 'Redis' }], other: true },
    { question: 'Which checks?', choices: [{ value: '1', label: 'Tests' }, { value: '2', label: 'Lint' }], multiple: true, other: true },
  ]
  const before = raise(emptyQueue, { ...question('a'), steps })

  assert.equal(answer(before, 'a', { answers: [{ value: '1' }] }), before, 'an answer short')
  assert.equal(answer(before, 'a', { answers: [{ value: '1' }, { value: '9' }] }), before, 'not one of the choices')
  assert.equal(answer(before, 'a', { value: 'yes' }), before, 'one plain answer for questions in steps')
  const answers = [{ value: '2' }, { values: ['1', '2'], typed: 'and the smoke test' }]
  assert.deepEqual(answer(before, 'a', { answers }).answered, [{ id: 'a', answer: { answers } }])
  assert.equal(answer(before, 'a', { answers }).waiting.length, 0)

  const plain = raise(emptyQueue, question('b'))
  assert.equal(answer(plain, 'b', { answers: [{ value: 'yes' }] }), plain, 'a plain question takes no answers for steps')
})

test('putting a question off sends it to action items', () => {
  const queue = defer(raise(raise(emptyQueue, question('a')), question('b')), 'a')

  assert.equal(current(queue)?.id, 'b', 'the next one comes up')
  assert.deepEqual(queue.deferred.map((item) => item.id), ['a'])
  assert.deepEqual(queue.deferred[0]!.choices, question('a').choices, 'with the same choices')
  assert.deepEqual(queue.answered, [])
})

test('the time runs only while the user is idle', () => {
  let queue = raise(emptyQueue, question('a'))
  assert.equal(timeLeft(queue), WAIT_MS)

  queue = advance(queue, 10_000, false)
  assert.equal(timeLeft(queue), WAIT_MS - 10_000)

  queue = advance(queue, 60_000, true)
  assert.equal(timeLeft(queue), WAIT_MS - 10_000, 'choosing or typing holds the clock')
  assert.equal(current(queue)?.id, 'a')
})

test('left alone for the whole wait, the question moves to action items', () => {
  const queue = advance(raise(raise(emptyQueue, question('a')), question('b')), WAIT_MS, false)

  assert.deepEqual(queue.deferred.map((item) => item.id), ['a'])
  assert.equal(current(queue)?.id, 'b')
  assert.equal(timeLeft(queue), WAIT_MS, 'the next question gets its own full wait')
})

test('a question arriving in the full prompt waits without opening until deliberately opened or the prompt closes', () => {
  const waiting = raise(raise(emptyQueue, question('a')), question('a'))
  const pending = onSheet(waiting, false)!
  assert.equal(shouldPeek(pending.id, true, false, undefined), true, 'even an idle prompt keeps its keyboard')
  assert.equal(shouldPeek(pending.id, true, true, undefined), true)
  assert.equal(shouldPeek(pending.id, true, false, pending.id), false, 'deliberate opening works')
  assert.equal(shouldPeek(pending.id, false, false, undefined), false, 'normal delivery resumes')
  assert.equal(waiting.waiting.length, 1)
  assert.deepEqual(waiting.answered, [])
  assert.deepEqual(waiting.deferred, [])
})

test('while the first-run setup or the tour covers the window the sheet shows nothing, and it comes back with a fresh wait', () => {
  const waiting = advance(raise(emptyQueue, question('a')), 20_000, false)

  assert.equal(onSheet(waiting, true), null, 'nobody is asked what they cannot reach')
  assert.equal(onSheet(waiting, false)?.id, 'a', 'uncovered, it shows what waits')
  assert.deepEqual(freshWait(waiting).waiting, waiting.waiting, 'stepping aside puts nothing off')
  assert.deepEqual(freshWait(waiting).deferred, [])
  assert.equal(timeLeft(freshWait(waiting)), WAIT_MS, 'the question gets its whole wait again')
  assert.equal(freshWait(emptyQueue), emptyQueue, 'a wait that is whole is left as it is')
})
