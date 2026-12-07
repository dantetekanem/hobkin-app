import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { foldsOf } from '../src/features/reports/folds.ts'
import { extractFoldOnlyLinks, extractReportLinks, extractWebLinks, formatWebLink } from '../src/features/reports/report-links.ts'
import { ReportMarkdown } from '../src/features/reports/ReportMarkdown.tsx'

const render = (text: string) => renderToStaticMarkup(createElement(ReportMarkdown, { text }))

test('formatWebLink derives clean readable labels and rejects unsafe or credentialed URLs', () => {
  assert.deepEqual(formatWebLink('https://www.londontourism.ca/events/london-collectibles-expo'), {
    href: 'https://www.londontourism.ca/events/london-collectibles-expo',
    label: 'London collectibles expo',
    host: 'londontourism.ca',
    path: '/events/london-collectibles-expo',
  })
  assert.deepEqual(formatWebLink('https://weather.gc.ca/en/location/index.html?coords=42.9849%2C-81.2453'), {
    href: 'https://weather.gc.ca/en/location/index.html?coords=42.9849%2C-81.2453',
    label: 'weather.gc.ca',
    host: 'weather.gc.ca',
    path: '/en/location',
  })
  assert.deepEqual(formatWebLink('https://collectorshows.ca/events/expo/', 'Organizer listing'), {
    href: 'https://collectorshows.ca/events/expo/',
    label: 'Organizer listing',
    host: 'collectorshows.ca',
    path: '/events/expo',
  })

  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pass@example.com/secret', 'not a url']) {
    assert.equal(formatWebLink(bad), null, bad)
  }
})

test('extractWebLinks ignores code blocks, inline code, and unsafe links while preserving order and labels', () => {
  const md = [
    'See [London Expo](https://www.londontourism.ca/events/london-collectibles-expo) and https://collectorshows.ca/events/expo/.',
    '',
    'Ignore `https://inline.example/code` and [trap](javascript:alert(1)).',
    '',
    '```sh',
    'curl https://fenced.example/error',
    '```',
  ].join('\n')

  assert.deepEqual(
    extractWebLinks(md).map((link) => ({ href: link.href, label: link.label })),
    [
      { href: 'https://www.londontourism.ca/events/london-collectibles-expo', label: 'London Expo' },
      { href: 'https://collectorshows.ca/events/expo/', label: 'Expo' },
    ],
  )
})

test('extractFoldOnlyLinks surfaces hidden fold links when the visible body has none, and stays silent when body already links out', () => {
  const buried = [
    'Visit Centennial Hall on December 12 around 11am.',
    '',
    '<details>',
    '<summary>Official sources and limits</summary>',
    '',
    'https://www.londontourism.ca/events/london-collectibles-expo',
    '',
    'https://collectorshows.ca/events/saturday-december-12th-the-london-toy-collectibles-expo/',
    '',
    'https://weather.gc.ca/en/location/index.html?coords=42.9849%2C-81.2453',
    '</details>',
  ].join('\n')

  const surfaced = extractFoldOnlyLinks(foldsOf(buried))
  assert.deepEqual(
    surfaced.map((link) => link.host),
    ['londontourism.ca', 'collectorshows.ca', 'weather.gc.ca'],
  )

  const visibleLink = [
    'See ![London Collectibles Expo](https://www.londontourism.ca/events/london-collectibles-expo).',
    '',
    '<details><summary>Sources</summary>\n\nhttps://weather.gc.ca/en/location/index.html\n\n</details>',
  ].join('\n')
  assert.deepEqual(extractFoldOnlyLinks(foldsOf(visibleLink)), [])
  assert.deepEqual(
    extractReportLinks(visibleLink).map((link) => link.host),
    ['londontourism.ca'],
  )

  const errorFold = 'The run failed.\n\n<details><summary>Error details</summary>\n\n```text\nGET https://internal.example/500 failed\n```\n\n</details>'
  assert.deepEqual(extractFoldOnlyLinks(foldsOf(errorFold)), [])
})

test('ReportMarkdown renders standalone URLs as clickable link chips and surfaces fold-only links before the disclosure', () => {
  const report = [
    'Visit Centennial Hall on December 12 around 11am.',
    '',
    '<details>',
    '<summary>Official sources and limits</summary>',
    '',
    'https://www.londontourism.ca/events/london-collectibles-expo',
    '',
    '</details>',
  ].join('\n')

  const html = render(report)
  const detailsAt = html.indexOf('<details')
  const firstChipAt = html.indexOf('data-report-link-chip=')
  assert.ok(detailsAt > 0 && firstChipAt > 0 && firstChipAt < detailsAt, 'fold-only links surface before the collapsed fold')
  assert.match(html, /href="https:\/\/www\.londontourism\.ca\/events\/london-collectibles-expo"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/)
  assert.ok(html.includes('London collectibles expo'))
  assert.ok(html.includes('londontourism.ca'))

  // Inline prose links keep their paragraph and render with an external-link affordance.
  const inline = render('Read the [expo page](https://www.londontourism.ca/events/london-collectibles-expo) before going.')
  assert.match(inline, /^<p /)
  assert.doesNotMatch(inline, /data-report-link-chip=/)
  assert.match(inline, /href="https:\/\/www\.londontourism\.ca\/events\/london-collectibles-expo"[^>]*target="_blank"/)
})
