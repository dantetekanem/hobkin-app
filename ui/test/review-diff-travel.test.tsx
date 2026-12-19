import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { useState, type ComponentProps } from 'react'
import { DiffLineRow } from '../src/features/review/code/DiffView.tsx'
import type { DiffLine } from '../src/features/review/code/diff-rows.ts'
import type { HighlightedText } from '../src/features/review/code/use-highlighted.ts'
import { mountView } from './view-draws.ts'

test('cursor travel updates the selected rows and clicks without re-reading unchanged line tokens', async () => {
  const rows = Array.from({ length: 48 }, (_, index): DiffLine => ({
    kind: 'added', marker: '+', newLine: index + 1, text: `let value = ${index + 1}`,
    words: [{ start: 4, end: 9 }], emphasis: false,
  }))
  let reads = 0
  const head: HighlightedText = {
    styles: [], done: true,
    lines: [],
  }
  rows.forEach(({ text }, index) => {
    Object.defineProperty(head.lines, index, { get() { reads++; return [[text, 0]] } })
  })
  const glyphs = [{ side: 'added' as const, startLine: 6, endLine: 7, comments: 1, questions: 1 }]
  const clicks: Array<[current: number, picked: number | undefined, column: string, extend: boolean]> = []
  let move!: (line: number) => void
  let finishHighlighting!: (source: HighlightedText) => void
  const draw = () => {
    const [at, setAt] = useState(1)
    const [source, setSource] = useState(head)
    move = setAt
    finishHighlighting = setSource
    const cursor = { side: 'added' as const, line: at, column: 'new' as const }
    const selection = { side: cursor.side, startLine: at, endLine: at }
    const onPick: ComponentProps<typeof DiffLineRow>['onPick'] = (line, extend, column) => clicks.push([at, line.newLine, column, Boolean(extend)])
    return rows.map((row) => <DiffLineRow key={row.newLine} line={row} numbers="new" base={head} head={source} dim={false} marks={undefined} cursor={cursor} selection={selection} glyphs={glyphs} onPick={onPick} />)
  }
  const page = await mountView(draw)
  try {
    assert.equal(reads, rows.length, 'mounted rows read their initial tokens')
    assert.equal(page.container.querySelector('[data-cursor=true]')?.querySelector('span[class="dv-no"]')?.textContent, '1')
    for (const at of [2, 3, 4, 5, 6, 7, 8, 9, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
      await page.change(() => move(at))
      const active = page.container.querySelectorAll('[data-cursor=true]')
      assert.equal(active.length, 1)
      assert.equal(String(active[0]?.attributes['data-selected']), 'true')
      assert.equal(active[0]?.querySelector('span[class="dv-no"]')?.textContent, String(at))
    }
    const line = page.container.querySelector('[data-cursor=true]')!
    assert.equal(line.querySelector('span[class="dv-word"]')?.textContent, 'value')
    assert.ok(page.container.querySelector('[aria-label="A comment and a question"]'))
    await page.change(() => line.querySelector('span[class="dv-no"]')?.click())
    assert.deepEqual(clicks, [[1, 1, 'new', false]])
    await page.change(() => move(8))
    await page.change(() => line.querySelector('span[class="dv-no"]')?.click())
    assert.deepEqual(clicks.at(-1), [8, 1, 'new', false], 'an unchanged row still uses the current click callback')
    assert.equal(reads - rows.length, 0, 'selection and cursor-only changes read no tokens again')

    await page.change(() => finishHighlighting({
      lines: rows.map(({ text }) => [[text, 0]]),
      styles: [{ light: '', dark: '', lightFont: 1, darkFont: 0 }],
      done: true,
    }))
    assert.equal(line.querySelector('span[data-li][class="dv-word"]')?.textContent, 'value', 'new highlighting still paints bold/italic data and word marks')
  } finally {
    await page.unmount()
  }
})
