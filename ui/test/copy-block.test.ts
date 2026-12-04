import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { fenceOf } from '../src/features/chat/CopyBlock.ts'
import { GrowingMarkdown, Markdown, MessageText } from '../src/features/chat/markdown.ts'
import { AgentReply } from '../src/features/chat/CopyBlock.ts'

const code = (className: string | undefined, text: string) => createElement('code', { className }, text)

test('a fence says its language and gives back its raw text', () => {
  assert.deepEqual(fenceOf(code('language-copy', 'Hi,\n\nThanks.\n')), { copy: true, text: 'Hi,\n\nThanks.' })
  assert.deepEqual(fenceOf(code('language-ts', 'const a = 1\n')), { copy: false, text: 'const a = 1' })
  assert.deepEqual(fenceOf(code(undefined, 'plain')), { copy: false, text: 'plain' })
})

test('a copy fence draws as text with a button, other fences as code with one', () => {
  const copy = renderToStaticMarkup(createElement(Markdown, { text: '```copy\nHi Sam,\nsee you **Friday**\n```' }))
  assert.match(copy, /Copy/)
  assert.match(copy, /whitespace-pre-wrap/)
  assert.doesNotMatch(copy, /<pre/)
  const other = renderToStaticMarkup(createElement(Markdown, { text: '```ts\nconst a = 1\n```' }))
  assert.match(other, /<pre[^>]*><code[^>]*language-ts/)
  assert.match(other, /aria-label="Copy"/)
})

test('assistant code starts visible, including while it is growing, but a draft remains readable', () => {
  const text = '```ts\nconst a = 1\n```'
  const stored = renderToStaticMarkup(createElement(MessageText, { text, role: 'assistant' }))
  const growing = renderToStaticMarkup(createElement(AgentReply.Provider, { value: true }, createElement(GrowingMarkdown, { text: `${text}\n` })))
  for (const html of [stored, growing]) {
    assert.match(html, /aria-expanded="true"/)
    assert.match(html, /aria-label="Copy"/)
    assert.match(html, /<pre[^>]*><code[^>]*>const a = 1/)
  }
  const draft = renderToStaticMarkup(createElement(MessageText, { text: '```copy\nHello\n```', role: 'assistant' }))
  assert.match(draft, /Hello/)
  assert.doesNotMatch(draft, /aria-expanded/)
})

test('the code header says its language and how many lines it holds, so code still being written is seen to grow', () => {
  const stored = (text: string) => renderToStaticMarkup(createElement(MessageText, { text, role: 'assistant' }))
  const growing = (text: string) => renderToStaticMarkup(createElement(GrowingMarkdown, { text }))
  assert.match(stored('```ts\nconst a = 1\nconst b = 2\n```'), /Code<span[^>]*>· ts · 2 lines</)
  assert.match(stored('```\none\n```'), /Code<span[^>]*>· 1 line</)
  assert.match(growing('```ts\nconst a = 1\n'), /· ts · 1 line</)
  assert.match(growing('```ts\nconst a = 1\nconst b = 2\n'), /· ts · 2 lines</)
})

test('a diff in a reply colors removed and added lines and preserves their text', () => {
  const text = '```diff\n- const open = false\n+ const open = true\n```'
  for (const view of [createElement(MessageText, { text, role: 'assistant' }), createElement(GrowingMarkdown, { text })]) {
    const html = renderToStaticMarkup(view)
    assert.match(html, /<span class="text-bad-fg">- const open = false<\/span>/)
    assert.match(html, /<span class="text-ok-fg">\+ const open = true<\/span>/)
  }
})

test('the text of a fence is whole when spans mark what just arrived', () => {
  const marked = createElement('code', { className: 'language-copy' }, 'Hi ', createElement('span', null, 'Sam'), ',\n')
  assert.equal(fenceOf(marked).text, 'Hi Sam,')
})
