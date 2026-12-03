import assert from 'node:assert/strict'
import { test } from 'node:test'
import { descriptionImages, describedMarkdown } from '../review/description.ts'

test("an image GitHub keeps as HTML in a description becomes an image the window draws, on its own lines", () => {
  const written = 'Before and after:\n<img width="1512" alt="The new panel" src="https://github.com/user-attachments/assets/1f2e">\nDone.'
  assert.equal(describedMarkdown(written), 'Before and after:\n\n![The new panel](<https://github.com/user-attachments/assets/1f2e>)\n\nDone.')
  // An image with no words says it is one, and one that is not on the web is left out.
  assert.equal(describedMarkdown('<img src="https://example.com/a.png">'), '![image](<https://example.com/a.png>)')
  assert.equal(describedMarkdown('<img src="javascript:alert(1)" alt="x">'), '')
})

test('the HTML a template leaves is read as Markdown: comments go, line breaks, a folded section and a link stay', () => {
  const written = [
    '<!-- Describe your change -->',
    '## Why',
    'One line<br>and the next',
    '<details><summary>The logs</summary>',
    '',
    'It failed twice.',
    '',
    '</details>',
    'See <a href="https://example.com/issue/4">the issue</a>.',
    '<p align="center">centered</p>',
  ].join('\n')
  const drawn = describedMarkdown(written)
  assert.ok(drawn.startsWith('## Why'), 'the comment a template leaves goes')
  assert.match(drawn, /One line {2}\nand the next/)
  assert.match(drawn, /\*\*The logs\*\*\n\nIt failed twice\./)
  assert.match(drawn, /See \[the issue\]\(<https:\/\/example\.com\/issue\/4>\)\./)
  assert.match(drawn, /\ncentered$/)
  assert.doesNotMatch(drawn, /<\/?(?:details|summary|p|a)\b|\n{3}/)
})

test('code is kept exactly as written, in a fence or between backticks, and words that only look like tags stay', () => {
  const written = ['Returns `<img src="https://a.dev/x.png">` now.', '```html', '<img src="https://a.dev/y.png">', '<!-- kept -->', '```', 'A Map<String, Int> stays.'].join('\n')
  assert.equal(describedMarkdown(written), written)
  assert.deepEqual(descriptionImages(written), [])
})

test("the images a description shows are listed once each, in order, and only those on the web", () => {
  const written = [
    '![one](https://example.com/one.png)',
    '<img alt="two" src="https://github.com/user-attachments/assets/2">',
    '![one again](https://example.com/one.png "title")',
    '![local](./docs/three.png)',
    '![angled](<https://example.com/four (1).png>)',
  ].join('\n')
  assert.deepEqual(descriptionImages(written), ['https://example.com/one.png', 'https://github.com/user-attachments/assets/2', 'https://example.com/four (1).png'])
})
