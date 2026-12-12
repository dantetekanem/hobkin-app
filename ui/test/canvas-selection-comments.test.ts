import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canvasSource, placeInWindow, quoteTargetOf } from '../src/features/canvas-panel/comments.ts'
import { LONGEST_FRAME_SELECTION, readFrameMessage } from '../src/features/canvas-panel/live-frame.ts'
import { afterFramed, type FramedSlice } from '../src/features/selection/framed.ts'
import type { Slice } from '../src/features/selection/slice.ts'

const BOX = { top: 120, bottom: 140, left: 200, right: 360 }

test('words selected in a drawing reach the window only as the contract has them', () => {
  assert.deepEqual(readFrameMessage({ hobkin: 'canvas', type: 'selection', text: 'The login step', box: BOX, moved: false }), {
    type: 'selection',
    selected: { text: 'The login step', box: BOX, moved: false },
  })
  assert.deepEqual(readFrameMessage({ hobkin: 'canvas', type: 'selection', text: 'step', box: BOX, moved: true }), {
    type: 'selection',
    selected: { text: 'step', box: BOX, moved: true },
  })
  assert.deepEqual(readFrameMessage({ hobkin: 'canvas', type: 'selection', text: null }), { type: 'selection', selected: null })
  const wrong = [
    { hobkin: 'canvas', type: 'selection' },
    { hobkin: 'canvas', type: 'selection', text: '   ', box: BOX },
    { hobkin: 'canvas', type: 'selection', text: 'words' },
    { hobkin: 'canvas', type: 'selection', text: 'words', box: { ...BOX, top: Number.NaN } },
    { hobkin: 'canvas', type: 'selection', text: 'words', box: { ...BOX, bottom: 100 } },
    { hobkin: 'canvas', type: 'selection', text: 'words', box: { top: 1, bottom: 2, left: 3 } },
    { hobkin: 'canvas', type: 'selection', text: 'a'.repeat(LONGEST_FRAME_SELECTION + 1), box: BOX },
    { hobkin: 'canvas', type: 'selection', text: 42, box: BOX },
    { type: 'selection', text: 'words', box: BOX },
  ]
  for (const data of wrong) assert.equal(readFrameMessage(data), null, JSON.stringify(data).slice(0, 120))
})

test('a comment on a canvas goes to the box of the hobkin whose canvas it is, saying where it was picked', () => {
  assert.equal(quoteTargetOf('main'), 'main')
  assert.equal(quoteTargetOf('6625f210'), 'hobkin:6625f210')
  assert.equal(quoteTargetOf('session-fix-login'), 'session:fix-login')

  assert.equal(canvasSource('drawing', 'Login flow', 'http://127.0.0.1:9/canvas/k?r=1'), 'On the canvas drawing “Login flow”')
  assert.equal(canvasSource('drawing', '  Two\n lines ', null), 'On the canvas drawing “Two lines”')
  assert.equal(canvasSource('drawing', null, null), 'On the canvas drawing')
  assert.equal(canvasSource('drawing', '   ', null), 'On the canvas drawing')
  assert.equal(canvasSource('drawing', 't'.repeat(200), null), `On the canvas drawing “${'t'.repeat(80)}…”`)

  assert.equal(canvasSource('page', 'Ignored', 'https://example.com/docs?q=1'), 'On the canvas page https://example.com/docs?q=1')
  assert.equal(canvasSource('page', null, 'javascript:alert(1)'), 'On the canvas page', 'only an address the canvas shows')
  assert.equal(canvasSource('page', null, 'https://user:secret@example.com/'), 'On the canvas page', 'never a sign-in')
  assert.equal(canvasSource('page', null, ''), 'On the canvas page')
  assert.ok(canvasSource('page', null, `https://example.com/${'p'.repeat(500)}`).length < 340)
})

test('words in a drawing sit in the window where its frame is, and nowhere once out of its view', () => {
  const frame = { top: 64, left: 420, width: 600, height: 500 }
  assert.deepEqual(placeInWindow(frame, BOX), { top: 184, bottom: 204, left: 620, right: 780 })
  assert.deepEqual(placeInWindow(frame, { top: -10, bottom: 12, left: 0, right: 30 }), { top: 54, bottom: 76, left: 420, right: 450 }, 'partly in view')
  assert.equal(placeInWindow(frame, { top: -30, bottom: 0, left: 0, right: 30 }), null, 'above')
  assert.equal(placeInWindow(frame, { top: 500, bottom: 520, left: 0, right: 30 }), null, 'below')
  assert.equal(placeInWindow(frame, { top: 10, bottom: 20, left: 600, right: 640 }), null, 'to the right')
})

test('a drawing offers its words to the menu, moves and withdraws only its own, and never another’s', () => {
  const released: string[] = []
  const framed = (source: string, text: string): FramedSlice => ({
    text,
    target: 'main',
    from: 'On the canvas drawing',
    box: BOX,
    source,
    release: () => released.push(source),
  })
  const windowSlice: Slice = { text: 'chat words', target: 'main', from: null, box: BOX }
  const mine = framed(':r1:', 'drawing words')

  assert.equal(afterFramed(null, { kind: 'offer', slice: mine }), mine)
  assert.equal(afterFramed(windowSlice, { kind: 'offer', slice: mine }), mine, 'the newest selection takes the menu')

  const moved = afterFramed(mine, { kind: 'move', source: ':r1:', box: { ...BOX, top: 10, bottom: 30 } })
  assert.deepEqual(moved?.box, { ...BOX, top: 10, bottom: 30 })
  assert.equal(moved?.text, 'drawing words')
  assert.equal(afterFramed(mine, { kind: 'withdraw', source: ':r1:' }), null)

  assert.equal(afterFramed(mine, { kind: 'withdraw', source: ':r2:' }), mine, 'another drawing’s word leaves it')
  assert.equal(afterFramed(mine, { kind: 'move', source: ':r2:', box: BOX }), mine)
  assert.equal(afterFramed(windowSlice, { kind: 'withdraw', source: ':r1:' }), windowSlice, 'words selected in the window stay')
  assert.equal(afterFramed(windowSlice, { kind: 'move', source: ':r1:', box: BOX }), windowSlice)
  assert.equal(afterFramed(null, { kind: 'move', source: ':r1:', box: BOX }), null, 'a move never brings a menu back')
  assert.deepEqual(released, [], 'only Comment lets the words go')
})
