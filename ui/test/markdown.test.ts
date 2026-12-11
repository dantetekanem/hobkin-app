import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Markdown } from '../src/features/chat/markdown.ts'

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

const SAMPLE = [
  '# Release plan',
  '',
  'Ship on **Friday**, after the *last* review. See [the checklist](https://hobkin.dev/checklist) and run `pnpm test`.',
  '',
  '- Tag the build',
  '- Tell the team',
  '',
  '1. First',
  '2. Second',
  '',
  '| Step | Owner |',
  '| --- | --- |',
  '| Tag | hobkin |',
  '',
  '```ts',
  'const tag = "v1"',
  '```',
].join('\n')

test('plain first words and finished prose skip parsing but render exactly like the full plugin path', async () => {
  const { plainParagraph, GrowingMarkdown, drawReplyWith } = await import('../src/features/chat/markdown.ts')
  const plain = ['Hi', 'Qué tal?  ', 'It’s done.', 'Two  spaces', '日本語のテスト', 'One (1) step, then two.', '2026 is close!']
  const syntax = ['1. first', '42) next', '    code', 'First\n---', 'a\tb', 'Hello\0world', 'a &amp; b', 'a **test**', 'use ~/Code', 'Open /tmp/a', 'Go to WWW.example.org', 'a@b.dev', 'https://example.org', '<details>', '~~strike~~']
  for (const text of plain) assert.equal(plainParagraph(text), text.trimEnd())
  for (const text of syntax) assert.equal(plainParagraph(text), null, text)
  for (const text of [...plain, ...syntax]) {
    const full = (role: 'user' | 'assistant') => renderToStaticMarkup(drawReplyWith(text, { remarkPlugins: [], components: {} }, role))
    assert.equal(render(text), full('user'), text)
    assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text })), full('assistant'), text)
  }
})

test('simple paragraphs with emphasis or code match full Markdown, including while their marks are arriving', async () => {
  const { drawProse, drawReplyWith } = await import('../src/features/chat/markdown.ts')
  const prose = ['Go **now**.', 'All **clear**.\n', 'Done.  \n\n', 'Done.\n\n Next `step`  \n\n ', 'Try `build.ts` and `app_test`.', '**Completed** in two steps.\n\n Next **check** is tomorrow.', 'Olá **mundo**!\n\n日本語のテスト']
  const syntax = [
    '1. **item**', '    Code **only**', 'One\n---', 'Before\n\n- **nested _style_**', '**unfinished', '***both***', 'a **b ** c',
    '**a****b**', 'a `~/file`', 'a `inline **code**`', 'a ```code```', 'a &amp; b', 'Go to www.example.org',
    '**text**\n\n<script>', 'See [notes](relative)', '**name**@example.com', '`line\nbreak`',
  ]
  for (const text of prose) assert.ok(drawProse(text), text)
  for (const text of syntax) assert.equal(drawProse(text), null, text)
  for (const sample of [...prose, ...syntax]) {
    for (let i = 1; i <= sample.length; i++) {
      const text = sample.slice(0, i)
      const full = drawReplyWith(text, { remarkPlugins: [], components: {} }, 'user')
      assert.equal(render(text), renderToStaticMarkup(full), text)
    }
  }
})

test('flat headings and lists preserve addresses and formatting as each line grows', async () => {
  const { drawProse, drawReplyWith } = await import('../src/features/chat/markdown.ts')
  const simple = [
    '# Shipping\n\n- Checked **tests**\n- Read `log.txt`\n\nDone.',
    'See [release notes](https://docs.example.org/v3).\n\n## Next\n\n+ One\n+ Two',
    '### Olá\n\n* Café\n* 日本語\n\n#### Done\n\n### Again',
    '- [Support](http://example.net/help) or [FAQ](https://example.net/faq).',
  ]
  const other = [
    '- First\n\n- Loose', '- First\n\n  Continued', '- Item\n  - Child', '- [x] Done', '- # Title', '- ---', '- a\n+ b', '- a\n  more',
    '## Closing ##', '# Level\nBody', '##### Five', '````', '[a](javascript:x)', '[a](file:///a)', '[a](//example.org)',
    '![remote](https://example.net)', '[**text**](https://example.net)', '[broken](https://example.net', '[x](https://a/?p=1)',
  ]
  for (const text of simple) assert.ok(drawProse(text), text)
  for (const text of other) assert.equal(drawProse(text), null, text)
  for (const sample of [...simple, ...other]) {
    for (let end = 1; end <= sample.length; end++) {
      const text = sample.slice(0, end)
      const full = drawReplyWith(text, { remarkPlugins: [], components: {} }, 'user')
      assert.equal(render(text), renderToStaticMarkup(full), text)
    }
  }
})

test('an evolving Markdown block keeps the same formatting as the full GFM pipeline', async () => {
  const { GrowingMarkdown, drawReplyWith } = await import('../src/features/chat/markdown.ts')
  const samples = [
    '## Status\n\nCheck **this** and _that_ with `pnpm test`.',
    'Read /tmp/example.ts then run `bun test`.', 'First\n---', 'Next\n\n- one\n- two',
    '- [x] Checked', '~~removed~~', 'Name | Count\n--- | ---\nOne | 1', 'See [^1]\n\n[^1]: Footnote.',
    'Try www.example.org', 'https://example.org', 'user@example.org', 'Go to www&#46;example.org',
  ]
  for (const sample of samples) {
    for (const text of [sample.slice(0, Math.floor(sample.length / 2)), sample]) {
      const expected = renderToStaticMarkup(drawReplyWith(text, { remarkPlugins: [], components: {} }))
      assert.equal(renderToStaticMarkup(createElement(GrowingMarkdown, { text })), expected, text)
    }
  }
})

test('complete inline web links need no GFM extension, but bare, escaped and unfinished links still do', async () => {
  const { needsGfm, drawReplyWith } = await import('../src/features/chat/markdown.ts')
  const link = '[See the results](https://example.org/run-2)'
  const simple = [link, `- Check **this** ${link}`, '![Photo](http://example.org/image.png)', `${link} and ${link}`]
  const ambiguous = [
    link.slice(0, -1), `\\${link}`, `- [x] ${link}`, `https://example.org ${link}`, `[a \`code\`](https://example.org)`,
    `[${link}](other)`, `See ${link} and www.example.org`, 'foo@example.org', `~~~\n${link}`, `| ${link} |\n|---|`,
  ]
  for (const text of simple) assert.equal(needsGfm(text), false, text)
  for (const text of ambiguous) assert.equal(needsGfm(text), true, text)
  for (const text of [...simple, ...ambiguous]) {
    assert.equal(render(text), renderToStaticMarkup(drawReplyWith(text, { remarkPlugins: [], components: {} }, 'user')), text)
  }
})

test('renders markdown and neutralizes html', () => {
  const html = render(SAMPLE)
  assert.match(html, /<h1[^>]*>Release plan<\/h1>/)
  assert.match(html, /<strong[^>]*>Friday<\/strong>/)
  assert.match(html, /<em[^>]*>last<\/em>/)
  assert.match(html, /<ul[^>]*>\s*<li[^>]*>Tag the build<\/li>/)
  assert.match(html, /<ol[^>]*>\s*<li[^>]*>First<\/li>/)
  assert.match(html, /<table[^>]*>.*<th[^>]*>Step<\/th>.*<td[^>]*>hobkin<\/td>/s)
  assert.match(html, /<pre[^>]*><code[^>]*class="[^"]*language-ts[^"]*"[^>]*>const tag = &quot;v1&quot;\n<\/code><\/pre>/)
  assert.match(html, /<code[^>]*>pnpm test<\/code>/)

  // A link leaves the app: it opens outside, and the page it opens gets no handle on this window.
  assert.match(html, /<a [^>]*href="https:\/\/hobkin\.dev\/checklist"[^>]*>the checklist<\/a>/)
  const link = html.match(/<a [^>]*>/)?.[0] ?? ''
  assert.match(link, /target="_blank"/)
  assert.match(link, /rel="noopener noreferrer"/)

  // What a model writes is never markup of ours. HTML shows as the text it is, and nothing in it runs or loads.
  const hostile = render(
    [
      'Before <script>alert(1)</script> after.',
      '',
      '<img src=x onerror="alert(2)">',
      '',
      '<div onclick="alert(3)">click</div>',
      '',
      '[a trap](javascript:alert(4))',
      '',
      '![a pixel](https://tracker.example/pixel.png)',
      '',
      '<iframe src="https://example.com"></iframe>',
    ].join('\n'),
  )
  assert.doesNotMatch(hostile, /<script|<iframe|<img|<div onclick/i)
  assert.match(hostile, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(hostile, /&lt;img src=x onerror=&quot;alert\(2\)&quot;&gt;/)
  assert.doesNotMatch(hostile, /<[a-z][^>]*\son[a-z]+\s*=/i, 'no element carries an event handler')
  assert.doesNotMatch(hostile, /href="javascript:/i)
  assert.doesNotMatch(hostile, /<[a-z][^>]*\ssrc\s*=/i, 'nothing is fetched because a message said so')
  assert.match(hostile, /<a [^>]*>a pixel<\/a>/, 'a picture in a message shows as its words')

  assert.equal(render(''), '')
  assert.match(render('one\ntwo'), /one\s*<br\/?>\s*two|one\ntwo/)
})

test('source notes fold in chat history and streamed replies without enabling arbitrary HTML', async () => {
  const { MessageText, GrowingMarkdown, BufferedMarkdown } = await import('../src/features/chat/markdown.ts')
  const text = `Useful.\n\n<details> <summary>Official sources and limits</summary>\n${'Body. '.repeat(90)}\n\nhttps://london.ca/calendar\n\n<img src="https://example.invalid/pixel">\n</details>\n\nAfter.`
  const views = [
    createElement(MessageText, { text, role: 'assistant' }),
    createElement(GrowingMarkdown, { text }),
    createElement(BufferedMarkdown, { text, writing: true }),
  ]
  for (const view of views) {
    const html = renderToStaticMarkup(view)
    const disclosure = html.match(/<details\b[^>]*>([\s\S]*?)<\/details>/)
    assert.ok(disclosure, 'the source notes are a native disclosure')
    assert.doesNotMatch(disclosure[0], /^<details[^>]*\sopen[\s=>]/)
    assert.match(disclosure[1]!, /<summary[^>]*>Official sources and limits<\/summary>/)
    assert.match(disclosure[1]!, /href="https:\/\/london.ca\/calendar"/)
    assert.doesNotMatch(html, /<img\b|&lt;details&gt;/)
  }
  assert.doesNotMatch(render('```html\n<details><summary>Example</summary></details>\n```'), /<details/)
})

test('the preview and the sent message render the same markdown', async () => {
  const { MessageText } = await import('../src/features/chat/markdown.ts')
  const preview = render(SAMPLE)
  const sent = renderToStaticMarkup(createElement(MessageText, { text: SAMPLE, role: 'user' }))
  const answered = renderToStaticMarkup(createElement(MessageText, { text: SAMPLE, role: 'assistant' }))

  // A user's own message matches the editor. Assistant replies also show the code immediately.
  assert.equal(sent, preview)
  assert.match(answered, /<code[^>]*language-ts[^>]*>const tag =/)
  for (const html of [sent, answered]) {
    assert.match(html, /<h1[^>]*>Release plan<\/h1>/)
    assert.match(html, /<table/)
    assert.match(html, /<a [^>]*href="https:\/\/hobkin\.dev\/checklist"/)
  }
})

test('Home handoffs stay out of live replies and chat history, while ordinary code stays visible', async () => {
  const { GrowingMarkdown, MessageText } = await import('../src/features/chat/markdown.ts')
  const text = 'Continuing in hobkin-app.\n\n```js\nrun()\n```\n\n```hobkin-project\n{"project":"hobkin-app","task":"Fix routing."}\n```\n'
  for (const view of [createElement(GrowingMarkdown, { text }), createElement(MessageText, { text, role: 'assistant' })]) {
    const html = renderToStaticMarkup(view)
    assert.match(html, /Continuing in hobkin-app/)
    assert.match(html, /run\(\)/)
  }
  const handoff = text.slice(text.indexOf('```hobkin-project'))
  assert.equal(renderToStaticMarkup(createElement(MessageText, { text: handoff, role: 'assistant' })), '')
  assert.match(renderToStaticMarkup(createElement(MessageText, { text, role: 'user' })), /language-hobkin-project/)
})

test('a reply being written uses the same Markdown as ordinary prose', async () => {
  const { GrowingMarkdown } = await import('../src/features/chat/markdown.ts')
  const text = '## Plan\n\nShip on **Friday** after the review.\n\n- Tag the build'
  const html = renderToStaticMarkup(createElement(GrowingMarkdown, { text }))
  const words = (markup: string) => markup.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()

  // The same words in the same structure as the stored message will have.
  assert.equal(words(html), words(render(text)))
  for (const tag of ['h2', 'p', 'strong', 'ul', 'li']) assert.match(html, new RegExp(`<${tag}[ >]`))

  const hostile = renderToStaticMarkup(createElement(GrowingMarkdown, { text: 'Hi <script>alert(1)</script>' }))
  assert.doesNotMatch(hostile, /<script/i)
})

test('a canonical review link is a native button, preserving its exact identity', () => {
  for (const id of ['change:shop:AbC', 'pr:acme/shop/17', 'pr:work:acme/shop/17']) {
    const html = render(`[Open review](#review/${id})`)
    assert.match(html, /<button[^>]*type="button"[^>]*>Open review<\/button>/)
    assert.ok(html.includes(`data-review-id="${id}"`))
    assert.doesNotMatch(html, /target="_blank"/)
  }
  for (const id of ['pr:Acme/shop/17', 'change:shop:../x', 'https://github.com/acme/shop/pull/17']) {
    assert.doesNotMatch(render(`[Open review](#review/${id})`), /<button/)
  }
})
