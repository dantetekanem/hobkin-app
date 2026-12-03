import assert from 'node:assert/strict'

import { test } from 'node:test'
import { createElement, memo, useSyncExternalStore } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mountCounting } from './render-count.ts'

// The app's `@/` imports point at ui/src, as Vite resolves them.

const { blocksOf, BufferedMarkdown, GrowingMarkdown, MessageText } = await import('../src/features/chat/markdown.ts')

test('Blocks waits for complete Markdown and flushes the last block at the end', () => {
  const draw = (text: string, writing: boolean) => renderToStaticMarkup(createElement(BufferedMarkdown, { text, writing }))
  assert.equal(draw('First partial', true), '')
  const source = 'First paragraph.\n\n```ts\nunfinished\n\nline'
  const during = draw(source, true)
  assert.match(during, /First paragraph\./)
  assert.doesNotMatch(during, /aria-expanded|unfinished|<pre/)
  assert.match(draw(source, false), /aria-expanded="false"/)
  const closing = `${source}\n\`\`\``
  assert.doesNotMatch(draw(closing, true), /aria-expanded/)
  assert.doesNotMatch(draw(`${closing}not-a-close\n`, true), /aria-expanded/)
  assert.match(draw(`${closing}\n`, true), /aria-expanded="false"/)
  assert.match(draw(`${closing}\nNext partial`, true), /aria-expanded="false"/)
  assert.doesNotMatch(draw(`${closing}\nNext partial`, true), /Next partial/)
  assert.match(draw(closing, false), /aria-expanded="false"/)
  assert.match(draw('Final sentence.', false), /Final sentence\./)
  assert.match(draw('One.\n\nTwo.\n\nThree.', true), /Two\./)
})

/** Unmounts a counted tree and takes away the page it gave React, so Motion draws on the server again. */
async function unmount(mounted: { unmount: () => Promise<void> }) {
  await mounted.unmount()
  Reflect.deleteProperty(globalThis, 'window')
}

/** A reply that grows from outside React, as the host's words do. */
function growing(first: string) {
  let value = first
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return {
    set(next: string) {
      value = next
      for (const listener of listeners) listener()
    },
    use: () => useSyncExternalStore(subscribe, () => value),
  }
}

test('a 20 KB reply growing by one word parses only its last block', async () => {
  const part = '## A step\n\nThe agent reads `src/app.ts` and **changes** it.\n\n- one\n- two\n\n1. first\n\n2. second, a loose list\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> quoted\n\nThen it says more words. '
  const reply = part.repeat(Math.ceil(20000 / part.length)).slice(0, 20000)
  // Drawn block by block, it is the same Markdown as drawn whole.
  assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text: reply, whole: true })), renderToStaticMarkup(createElement(MessageText, { text: reply, role: 'assistant' })))
  const text = growing(reply)
  const parsed: string[] = []
  const Block = memo(function Block({ text }: { text: string; prefix: string }) {
    parsed.push(text)
    return null
  })
  function Reply() {
    return blocksOf(text.use()).map(({ key, text, prefix }) => createElement(Block, { key, text, prefix }))
  }
  const mounted = await mountCounting(() => createElement(Reply))
  const blocks = blocksOf(reply).length
  assert.ok(blocks > 10, `${blocks} blocks`)
  assert.equal(parsed.length, blocks)
  parsed.length = 0

  await mounted.change(() => text.set(`${reply}word `))
  assert.deepEqual(parsed, [blocksOf(`${reply}word `).at(-1)!.text])
  await unmount(mounted)
})

/** A paragraph long enough to be a block of its own. */
const PAD = `${'This paragraph is long enough to make its own block of more than five hundred characters. '.repeat(7)}`

/** The review's 36 replies (lanes/v1/review.md, finding 4): every Markdown construct that could reach across a blank line. */
const CASES: Record<string, string> = {
  'reference definition inside a block quote': `See [the docs][d].\n\n${PAD}\n\n> [d]: https://example.com`,
  'reference definition indented four spaces in a list item': `See [the docs][d].\n\n${PAD}\n\n1.  item\n\n    [d]: https://example.com`,
  'reference label with an escaped bracket': `See [a\\]b].\n\n${PAD}\n\n[a\\]b]: https://example.com`,
  'footnote': `A claim.[^1]\n\n${PAD}\n\n[^1]: The source.`,
  'unclosed fence': `${PAD}\n\n\`\`\`ts\nconst a = 1\n\nconst b = 2`,
  'fence in a list item with a blank line': `${PAD}\n\n- item\n\n  \`\`\`\n  one\n\n  two\n  \`\`\`\n\nafter`,
  'nested list across a blank line': `${PAD}\n\n- one\n  - nested\n\n- two\n\ntext`,
  'list continues after a blank line (ordered)': `${PAD}\n\n1. first\n\n2. second\n\n3. third`,
  'list item continues with an indented paragraph': `${PAD}\n\n- item\n\n  more of the item\n\n- next`,
  'loose list where the next item changes marker': `${PAD}\n\n- a\n\n* b\n\n+ c`,
  'list then paragraph then list': `${PAD}\n\n- a\n\npara\n\n- b`,
  'table after blank': `${PAD}\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nafter`,
  'block quote across a blank line': `${PAD}\n\n> one\n\n> two`,
  'block quote lazy continuation': `${PAD}\n\n> one\ncontinued\n\nafter`,
  'setext heading after blank': `${PAD}\n\nTitle\n=====\n\nbody`,
  'setext underline alone after blank': `${PAD}\n\n---\n\nbody`,
  'html block with blank lines': `${PAD}\n\n<details>\n\nhidden\n\n</details>`,
  'indented code block across a blank line': `${PAD}\n\n    code one\n\n    code two\n\nafter`,
  'indented code after a paragraph': `${PAD}\n\npara\n\n    code\n\n    more\nnext`,
  'fence opened with tildes and backticks inside': `${PAD}\n\n~~~\n\`\`\`\n\nstill code\n~~~\n\nafter`,
  'inline triple backticks at line start': `${PAD}\n\n\`\`\`x\`\`\` is inline\n\npara\n\n${PAD}\n\nend`,
  'fence with four backticks closed by three': `${PAD}\n\n\`\`\`\`\ncode\n\`\`\`\n\nstill code\n\`\`\`\`\n\nafter`,
  'tab-indented continuation': `${PAD}\n\n- item\n\n\tcontinued\n\nafter`,
  'list item at margin after a list in a quote': `${PAD}\n\n> - a\n\n- b`,
  'ordered list with paren continues': `${PAD}\n\n1) a\n\n2) b`,
  'definition list of links later used earlier, plain [x]': `Use [x].\n\n${PAD}\n\n[x]: <https://example.com>`,
  'html comment': `${PAD}\n\n<!--\n\ncomment\n\n-->\n\nafter`,
  'list item then blank then lazy line at margin': `${PAD}\n\n- a\n\nb\n- c`,
  'empty list item': `${PAD}\n\n-\n\n  foo`,
  'thematic break vs list': `${PAD}\n\n- a\n\n* * *\n\nb`,
  'hr after list': `${PAD}\n\n- a\n\n---`,
  'list item followed by blank and a heading': `${PAD}\n\n- a\n\n# H`,
  'code fence inside block quote with blank': `${PAD}\n\n> \`\`\`\n> a\n>\n> b\n> \`\`\`\n\nafter`,
  'numbered item 10 continues': `${PAD}\n\n9. a\n\n10. b`,
  'numbered list 1 with 10 digit': `${PAD}\n\n1. a\n\n1234567890. b`,
  'paragraph then list then continuation para indented 3': `${PAD}\n\n1. a\n\n   b\n\nc`,
}

const whole = (text: string) => renderToStaticMarkup(createElement(MessageText, { text, role: 'assistant' }))
const offsets = (text: string) => blocksOf(text).map((block) => block.offset)

test('each of the 36 replies, drawn block by block once complete, is the Markdown drawn whole', () => {
  for (const [name, text] of Object.entries(CASES)) {
    assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text, whole: true })), whole(text), name)
    if (name !== 'unclosed fence') assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text })), whole(text), name)
  }
})

test('only a definition reaches back: a late character class or HTML line keeps the blocks before it, and so does a late definition', () => {
  const reply = `See [the docs][d].\n\n${PAD}\n\n${PAD}\n\n${PAD}\n\nTo match it, use `
  const before = offsets(reply)
  assert.ok(before.length > 2, `${before.length} blocks`)
  for (const more of ['`[^a-z]` and ', '\n\n<br>\n\nthen ', '\n\n[d]: https://example.invalid\n\nand ']) {
    assert.deepEqual(offsets(`${reply}${more}`).slice(0, before.length), before, more)
  }
  // The definition still makes the link in the first block.
  assert.match(renderToStaticMarkup(createElement(GrowingMarkdown, { text: `${reply}\n\n[d]: https://example.invalid\n` })), /<a href="https:\/\/example.invalid"[^>]*>the docs<\/a>/)
})

test('a definition that arrives late parses the blocks before it again once', async () => {
  const reply = `See [the docs][d].\n\n${PAD}\n\n${PAD}\n\nThe end `
  const defined = `${reply}\n\n[d]: https://example.invalid\n`
  const text = growing(reply)
  const parsed: string[] = []
  const Block = memo(function Block({ text }: { text: string; prefix: string }) {
    parsed.push(text)
    return null
  })
  function Reply() {
    return blocksOf(text.use()).map(({ key, text, prefix }) => createElement(Block, { key, text, prefix }))
  }
  const mounted = await mountCounting(() => createElement(Reply))
  const blocks = blocksOf(defined).length
  parsed.length = 0

  await mounted.change(() => text.set(defined))
  assert.equal(parsed.length, blocks)
  parsed.length = 0
  await mounted.change(() => text.set(`${defined}More `))
  assert.deepEqual(parsed, [blocksOf(`${defined}More `).at(-1)!.text])
  await unmount(mounted)

  const html = renderToStaticMarkup(createElement(GrowingMarkdown, { text: defined }))
  assert.match(html, /<a href="https:\/\/example.invalid"/)
})

test('incomplete structured fences never become cards on a growing agent page', () => {
  for (const fence of ['```ts', '```copy', '```hobkin-pet', '```hobkin-files', '~~~']) {
    const text = `Before.\n\n${fence}\npartial body\n`
    assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text })), whole('Before.\n\n'))
  }
  const closed = '```ts\nconst a = 1\n```'
  assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text: closed })), '')
  assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text: `${closed}not-a-close\n` })), '')
  assert.match(renderToStaticMarkup(createElement(GrowingMarkdown, { text: `${closed}\n` })), /aria-expanded="false"/)
  assert.match(renderToStaticMarkup(createElement(GrowingMarkdown, { text: closed, whole: true })), /aria-expanded="false"/)
})

test('indented code also waits across blank lines for the next paragraph or message end', () => {
  const draw = (text: string, whole = false) => renderToStaticMarkup(createElement(GrowingMarkdown, { text, whole }))
  const source = 'Before.\n\n    first line\n\n    second line'
  assert.doesNotMatch(draw(source), /aria-expanded/)
  assert.match(draw(`${source}\nNext paragraph`), /aria-expanded="false"/)
  assert.match(draw(source, true), /aria-expanded="false"/)
})

test('stopped special fences cannot turn into an action in either mode or saved replies', () => {
  for (const fence of ['```hobkin-pet', '```hobkin-files']) {
    const text = `Before.\n\n${fence}\npartial body\n`
    const expected = whole('Before.\n\n')
    assert.equal(whole(text), expected)
    assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text, whole: true })), expected)
    const buffered = renderToStaticMarkup(createElement(BufferedMarkdown, { text, writing: false }))
    assert.match(buffered, /Before\./)
    assert.doesNotMatch(buffered, /aria-expanded|partial body|hobkin-/)
  }
})

test("a growing step on an agent's page draws ordinary prose plainly", () => {
  for (const [name, text] of Object.entries(CASES)) {
    for (let length = 1; length <= text.length; length++) {
      const arrived = text.slice(0, length)
      const markup = renderToStaticMarkup(createElement(GrowingMarkdown, { text: arrived }))
      if (!/fence|triple backticks|indented code|indented four spaces/.test(name)) assert.equal(markup, whole(arrived), `${name} at ${length}`)
    }
  }
  // The middle of a line shows as it arrives, not held back to its last whole word.
  assert.match(renderToStaticMarkup(createElement(GrowingMarkdown, { text: 'The agent reads the fi' })), />The agent reads the fi</)
})

test("one more word of a growing step on an agent's page parses only its last block", async () => {
  const reply = `${PAD}\n\n${PAD}\n\n${PAD}\n\nThe agent reads the fi`
  const text = growing(reply)
  const parsed: string[] = []
  // The blocks as GrowingMarkdown draws them: one memo block each, drawn again only for its text or its prefix.
  const Block = memo(function Block({ text }: { text: string; prefix: string }) {
    parsed.push(text)
    return null
  })
  function Step() {
    return blocksOf(text.use()).map(({ key, text: block, prefix }) => createElement(Block, { key, text: block, prefix }))
  }
  const mounted = await mountCounting(() => createElement(Step))
  parsed.length = 0
  await mounted.change(() => text.set(`${reply}le `))
  assert.deepEqual(parsed, [blocksOf(`${reply}le `).at(-1)!.text])
  await unmount(mounted)
})
