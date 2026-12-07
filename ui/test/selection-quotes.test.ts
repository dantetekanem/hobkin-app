import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addQuote, dropQuote, LONGEST_QUOTE, MOST_QUOTES, quotesOf, restoreQuotes, sliceText, takeQuotes, useQuotes, withQuotes } from '../src/features/selection/quotes.ts'

const reset = () => useQuotes.setState({ byTarget: {} })

test('a message with quotes sends each as a Markdown quote, with where it was picked, before the words', () => {
  const quotes = [
    { id: '1', text: 'The deploy failed.\n\nThe token expired.', from: null },
    { id: '2', text: 'Weekly review: 3 open items', from: 'On the Reports screen' },
  ]
  assert.equal(
    withQuotes(quotes, 'Can you refresh it?'),
    '> The deploy failed.\n>\n> The token expired.\n\nOn the Reports screen:\n> Weekly review: 3 open items\n\nCan you refresh it?',
  )
  assert.equal(withQuotes([], 'Just words'), 'Just words')
})

test('a slice is kept without the space around its lines, and a long one is cut', () => {
  assert.equal(sliceText('  first line   \r\n\n\n\nsecond line  '), 'first line\n\nsecond line')
  const long = sliceText('word '.repeat(2000))
  assert.ok(long.length <= LONGEST_QUOTE + 2)
  assert.ok(long.endsWith(' …'))
})

test('quotes wait per box, the same words once, the oldest going past the limit, and Drop removes one', () => {
  reset()
  addQuote('main', 'one', null)
  addQuote('main', 'one', null)
  addQuote('hobkin:abc', 'elsewhere', 'From hobkin’s main conversation')
  assert.deepEqual(quotesOf(useQuotes.getState(), 'main').map(({ text }) => text), ['one'])
  for (let n = 2; n <= MOST_QUOTES + 1; n++) addQuote('main', `q${n}`, null)
  const main = quotesOf(useQuotes.getState(), 'main')
  assert.equal(main.length, MOST_QUOTES)
  assert.equal(main[0]!.text, 'q2')
  dropQuote('main', main[0]!.id)
  assert.equal(quotesOf(useQuotes.getState(), 'main')[0]!.text, 'q3')
  assert.equal(addQuote('main', '   \n  ', null), null)
  assert.deepEqual(quotesOf(useQuotes.getState(), 'hobkin:abc').map(({ text }) => text), ['elsewhere'])
})

test('a send takes the quotes of its box, and one that does not go gives them back ahead of any picked meanwhile', () => {
  reset()
  addQuote('main', 'first', null)
  addQuote('main', 'second', null)
  const taken = takeQuotes('main')
  assert.deepEqual(taken.map(({ text }) => text), ['first', 'second'])
  assert.deepEqual(quotesOf(useQuotes.getState(), 'main'), [])
  addQuote('main', 'meanwhile', null)
  restoreQuotes('main', taken)
  assert.deepEqual(quotesOf(useQuotes.getState(), 'main').map(({ text }) => text), ['first', 'second', 'meanwhile'])
  reset()
})
