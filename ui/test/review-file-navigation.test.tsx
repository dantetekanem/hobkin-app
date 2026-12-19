import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useState } from 'react'
import { FILE_ROW, FileList } from '../src/features/review/diff/FileList.tsx'
import type { FileRow } from '../src/features/review/diff/files.ts'
import { mountView } from './view-draws.ts'

test('moving through 200 files updates only the two changed rows, and a cursor redraw leaves the list alone', async () => {
  const observer = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const rulers: Element[] = []
  let disconnects = 0
  let resize: () => void
  class RulerObserver {
    constructor(measure: () => void) { resize = measure }
    observe(element: Element) { rulers.push(element) }
    disconnect() { disconnects++ }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: RulerObserver })
  let reads = 0
  const rows: FileRow[] = Array.from({ length: 200 }, (_, i) => ({
    file: { id: `file-${i}`, path: `src/file-${i}.ts`, status: 'modified', binary: false, summarized: false, additions: 1, deletions: 0 },
    letter: 'M',
    get additions() { reads++; return 1 },
    deletions: 0,
    comments: 0,
    questions: 0,
    needsYou: false,
    seen: false,
  }))
  const trips: ScrollToOptions[] = []
  const initialTop = (rows.length - 3) * FILE_ROW
  let scroller: HTMLDivElement | null = null
  const list = {
    get current() { return scroller },
    set current(node: HTMLDivElement | null) {
      scroller = node
      if (!node) return
      Object.defineProperty(node, 'clientHeight', { value: 3 * FILE_ROW })
      node.scrollTo = (options?: ScrollToOptions | number) => {
        if (typeof options !== 'object') return
        if (options.behavior === 'instant') {
          const files = node.querySelector('ul')!
          assert.equal(files.querySelectorAll('button').length, 1)
          assert.equal(files.style.height, `${rows.length * FILE_ROW}px`)
        }
        trips.push(options)
        // A smooth trip may not have advanced at all before the next key arrives.
      }
    },
  }
  const moves = [1, 2, 3, 4, 5, 4, 3, 2, 1, 0]
  let setActive: (file: string) => void
  let setLine: (line: number) => void
  let refresh: (next: FileRow[]) => void
  function Parent() {
    const [files, update] = useState(rows)
    refresh = update
    const [active, pick] = useState('file-199')
    const [line, move] = useState(1)
    setActive = pick
    setLine = move
    return <><FileList rows={files} active={active} focused onPick={pick} list={list} reduced={false} /><output>{line}</output></>
  }

  let view: Awaited<ReturnType<typeof mountView>> | undefined
  try {
    const mounted = view = await mountView(() => <Parent />)
    const listed = mounted.container.querySelector('[aria-label="Changed files"]')!
    const buttons = listed.querySelectorAll('button')
    assert.equal(buttons.length, 200)
    // Totals and widths read each row once apiece, then each row draws once (two reads).
    // Only the first row, used to measure the path column, may draw a second time.
    assert.ok(reads <= rows.length * 4 + 2, `opening the list took ${reads} additions reads`)
    assert.deepEqual(trips, [{ top: initialTop, behavior: 'instant' }])
    assert.equal(listed.querySelector('[aria-current="true"]'), buttons[199])
    reads = 0
    for (const i of moves) {
      await view.change(() => setActive(`file-${i}`))
      assert.deepEqual(listed.querySelectorAll('[aria-current="true"]'), [buttons[i]])
    }
    const switchReads = reads
    assert.deepEqual(trips.map(({ top }) => top), [initialTop, 0, 0, 28, 56, 84, 56, 28, 0, 0, 0])
    assert.ok(trips.slice(1).every(({ behavior }) => behavior === 'smooth'))
    await view.change(() => buttons[45]!.click())
    assert.deepEqual(listed.querySelectorAll('[aria-current="true"]'), [buttons[45]])
    reads = 0
    const tripCount = trips.length
    for (let line = 2; line <= 11; line++) await view.change(() => setLine(line))
    assert.equal(view.container.querySelector('output')?.textContent, '11')
    assert.equal(trips.length, tripCount)
    assert.deepEqual({ switchReads, cursorReads: reads }, { switchReads: 40, cursorReads: 0 })

    // A real file update must still reach a memoized row even if the active file has not changed.
    const changed = rows.map((row, index) => index === 45 ? { ...row, comments: 2, questions: 1, seen: true } : row)
    await view.change(() => refresh(changed))
    const current = listed.querySelector('[aria-current="true"]')!
    assert.ok(current.querySelector('[aria-label="Seen"]'))
    assert.ok(current.querySelector('[aria-label="2 comments"]'))
    assert.ok(current.querySelector('[aria-label="1 question"]'))
    assert.equal(trips.length, tripCount)
    assert.equal(rulers.length, 1)
    assert.equal(rulers[0]!.closest('button'), buttons[0])

    // A reorder moves the ruler to the new first row, even when the active button is reused.
    await view.change(() => refresh([changed[45]!, ...changed.slice(0, 45), ...changed.slice(46)]))
    assert.equal(listed.querySelector('button'), current)
    assert.deepEqual(trips.at(-1), { top: 0, behavior: 'smooth' })
    assert.equal(disconnects, 1)
    assert.equal(rulers.length, 2)
    assert.equal(rulers[1]!.closest('button'), current)
    Object.defineProperty(rulers[1]!, 'clientWidth', { value: 216 })
    await view.change(() => resize())
    assert.match(current.textContent, /src\/file-45\.ts/)
    assert.match(buttons[10]!.textContent, /src\/file-10\.ts/)
    await view.change(() => refresh([]))
    assert.equal(disconnects, 2)
    assert.equal(listed.querySelector('button'), null)
  } finally {
    await view?.unmount()
    if (observer) Object.defineProperty(globalThis, 'ResizeObserver', observer)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
  }
})
