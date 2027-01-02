import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Markdown } from '../src/features/chat/markdown.ts'
import { catchLinks, decideLink, type LinkEnvironment } from '../src/features/viewer/catch.ts'
import { ReportMarkdown } from '../src/features/reports/ReportMarkdown.tsx'
import { localPathOf, remarkFilePaths, splitPaths } from '../src/features/viewer/paths.ts'

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))
const paths = (text: string) => splitPaths(text).flatMap((piece) => ('path' in piece ? [piece.path] : []))

test('absolute and home paths in text are found, and prose that only looks like a path is not', () => {
  assert.deepEqual(paths('Open /Users/x/notes.md or ~/Projects/x/README.md.'), ['/Users/x/notes.md', '~/Projects/x/README.md'])
  assert.deepEqual(paths('see (/tmp/out.log), then /var/log/system.log: done'), ['/tmp/out.log', '/var/log/system.log'])
  assert.deepEqual(paths('/Users/x/a.ts:12'), ['/Users/x/a.ts'])
  assert.deepEqual(paths('and/or 1/2 /api/users src/app/main.ts ./here.md https://example.com/Users/x ~ alone /tmp'), [])
  assert.deepEqual(splitPaths('a /tmp/x. b'), [{ text: 'a ' }, { path: '/tmp/x' }, { text: '. b' }])
  assert.deepEqual(splitPaths('nothing here'), [{ text: 'nothing here' }])
})

test('a link destination is a local file when it is a full path or starts with ~/', () => {
  assert.equal(localPathOf('/Users/x/notes.md'), '/Users/x/notes.md')
  assert.equal(localPathOf('~/Projects/x/README.md'), '~/Projects/x/README.md')
  assert.equal(localPathOf('/Users/x/My%20Docs/a.md'), '/Users/x/My Docs/a.md')
  for (const href of ['https://example.com/Users/x', '//example.com/x', 'mailto:a@b.c', '#top', './a.md', 'a.md', '', undefined]) assert.equal(localPathOf(href), null, String(href))
})

test('markdown shows local paths as file links and keeps web links as they were', () => {
  const html = render(['Read /Users/x/notes.md and `~/Projects/x/README.md`, or [the plan](~/plans/a.md), or [site](https://hobkin.dev).', '', '```', '/Users/x/in-a-block.md', '```'].join('\n'))
  assert.match(html, /<a [^>]*data-file="\/Users\/x\/notes\.md"[^>]*>\/Users\/x\/notes\.md<\/a>/)
  assert.match(html, /<a [^>]*data-file="~\/Projects\/x\/README\.md"[^>]*><code[^>]*>~\/Projects\/x\/README\.md<\/code><\/a>/)
  assert.match(html, /<a [^>]*data-file="~\/plans\/a\.md"[^>]*>the plan<\/a>/)
  const file = html.match(/<a [^>]*data-file="\/Users\/x\/notes\.md"[^>]*>/)?.[0] ?? ''
  assert.doesNotMatch(file, /target=/, 'a file does not open a window')
  const site = html.match(/<a [^>]*href="https:\/\/hobkin\.dev"[^>]*>/)?.[0] ?? ''
  assert.match(site, /target="_blank"/)
  assert.doesNotMatch(site, /data-file/)
  assert.doesNotMatch(html.match(/<pre>.*<\/pre>/s)?.[0] ?? '', /<a /, 'code blocks stay code')
  // A path inside a link's own words is not linked twice.
  assert.equal((render('[see /Users/x/a.md](https://hobkin.dev)').match(/<a /g) ?? []).length, 1)
})

test('standalone file links keep spaces in folders and filenames without joining neighboring paths', () => {
  const book = '/Users/x/Documents/Sample Projects/Example/SourceArt/books/birds_and_bees.jpg'
  const cover = '~/Book Art/Final Covers/Blueberry Weather.PNG'
  const notes = '/tmp/Project Demo/notes.md'
  const html = render(`${book}\n${cover}\n\n\`${notes}\``)
  assert.deepEqual([...html.matchAll(/data-file="([^"]+)"/g)].map(match => match[1]), [book, cover, notes])
  assert.ok(html.includes(`>${book}</a>`))
  assert.deepEqual(paths('/tmp/a.jpg and /tmp/b.jpg'), ['/tmp/a.jpg', '/tmp/b.jpg'])
  assert.deepEqual(paths('/tmp/a.jpg or ~/b.jpg'), ['/tmp/a.jpg', '~/b.jpg'])
  assert.deepEqual(paths('/tmp/a.jpg is ready.'), ['/tmp/a.jpg'])
})

test('a path inside emphasis is linked, and a tree with no path is left as it was', () => {
  assert.match(render('*see /tmp/x.md*'), /<em[^>]*>see <a [^>]*data-file="\/tmp\/x\.md"[^>]*>\/tmp\/x\.md<\/a><\/em>/)
  const words = [{ type: 'text', value: 'and/or 1/2 ' }, { type: 'inlineCode', value: 'src/app/main.ts' }]
  const paragraph = { type: 'paragraph', children: words }
  const top = [paragraph]
  const tree = { type: 'root', children: top }
  remarkFilePaths()(tree)
  assert.equal(tree.children, top, 'no copy of the top level')
  assert.equal(paragraph.children, words, 'no copy of a paragraph without a path')
})

const mac: LinkEnvironment = { inMacWindow: true, hasHost: true }

test('local HTML links from chat and reports reach only the browser action on a user click', () => {
  const chat = render('/tmp/Project Demo/index.HTML\n\n/tmp/data.json')
  const report = renderToStaticMarkup(createElement(ReportMarkdown, {
    text: '[Report](</tmp/Project Demo/report.html>)\n\n```\n/tmp/Project Demo/plot.HTML\n```',
  }))
  const files = (markup: string) => [...markup.matchAll(/<a [^>]*data-file="([^"]+)"/g)].map(match => match[1]!)
  assert.deepEqual(files(chat), ['/tmp/Project Demo/index.HTML', '/tmp/data.json'])
  assert.deepEqual(files(report), ['/tmp/Project Demo/report.html', '/tmp/Project Demo/plot.HTML'])

  const calls: unknown[] = []
  let listener: ((event: MouseEvent) => void) | undefined
  let hasHost = true
  const document = {
    addEventListener: (type: string, handle: typeof listener) => { if (type === 'click') listener = handle },
    removeEventListener: (type: string, handle: typeof listener) => { if (type === 'click' && listener === handle) listener = undefined },
  }
  const stop = catchLinks(document as unknown as Document, {
    environment: () => ({ ...mac, hasHost }),
    openFile: path => calls.push(['viewer', path]),
    openInApp: path => calls.push(['app', path]),
    openAddress: href => calls.push(['address', href]),
    openInBrowser: (path, available) => calls.push(['browser', path, available]),
  })
  function click(path: string, options: { trusted?: boolean; button?: number; meta?: boolean; prevented?: boolean } = {}) {
    const anchor = { getAttribute: (name: string) => name === 'data-file' ? path : '#' }
    const event = {
      target: { closest: () => anchor },
      button: options.button ?? 0,
      metaKey: options.meta ?? false,
      isTrusted: options.trusted ?? true,
      defaultPrevented: options.prevented ?? false,
      preventDefault() { this.defaultPrevented = true },
    }
    listener?.(event as unknown as MouseEvent)
    return event.defaultPrevented
  }
  const [page, json] = files(chat) as [string, string]
  click(page, { trusted: false })
  click(page, { button: 1 })
  click(page, { prevented: true })
  assert.deepEqual(calls, [])
  assert.equal(click(page), true)
  for (const path of files(report)) assert.equal(click(path, { meta: true }), true)
  assert.equal(click(json), true)
  hasHost = false
  assert.equal(click(page), true)
  stop()
  click(page)
  assert.deepEqual(calls, [
    ['browser', page, true],
    ['browser', '/tmp/Project Demo/report.html', true],
    ['browser', '/tmp/Project Demo/plot.HTML', true],
    ['viewer', json],
    ['browser', page, false],
  ])
})

test('a plain PDF click asks Chrome; command-click keeps the default-app shortcut', () => {
  const file = { href: '#', file: '/tmp/Two Pages.PDF' }
  assert.equal(decideLink(file, mac), 'chrome')
  assert.equal(decideLink({ ...file, meta: true }, mac), 'app')
  assert.equal(decideLink(file, { ...mac, hasHost: false }), 'file')
  assert.equal(decideLink({ ...file, file: '/tmp/notes.md' }, mac), 'file')
})

test('a click is caught for a file anywhere, and for the web only in the Mac window with a host', () => {
  assert.equal(decideLink({ href: '#', file: '/Users/x/a.md' }, { inMacWindow: false, hasHost: false }), 'file')
  assert.equal(decideLink({ href: 'https://example.com', file: null }, mac), 'system')
  assert.equal(decideLink({ href: 'HTTP://example.com', file: null }, mac), 'system')
  assert.equal(decideLink({ href: 'mailto:a@b.c', file: null }, mac), 'system')
  assert.equal(decideLink({ href: 'slack://channel?team=T0000&id=C0000', file: null }, mac), 'system', 'the Slack app opens it')
  // In a browser tab, or with no host to ask, the link works as a link does.
  assert.equal(decideLink({ href: 'https://example.com', file: null }, { inMacWindow: false, hasHost: true }), 'default')
  assert.equal(decideLink({ href: 'https://example.com', file: null }, { inMacWindow: true, hasHost: false }), 'default')
  // Not ours: the page's own anchors, other kinds of address and anchors with no address.
  for (const href of ['#section', '/settings', 'tel:123', 'javascript:alert(1)', '', null]) assert.equal(decideLink({ href, file: null }, mac), 'default', String(href))
})
