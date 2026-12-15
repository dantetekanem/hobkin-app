import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Grade, QueueRow } from '#shared/protocol/work.ts'
import { opensQueue, queueCount, queueSignature, sheetRows, shownBefore } from '../src/features/work/queue-sheet.ts'

const row = (key: string, slug = 'storefront', skipped = false, grade: Grade = 'P2'): QueueRow => ({
  key,
  kind: 'item',
  slug,
  project: slug,
  item: key,
  title: `Item ${key}`,
  grade,
  why: null,
  waiting: null,
  skipped,
  picked: false,
  tokens: null,
})
const keys = (rows: readonly QueueRow[]) => rows.map(({ key }) => key)

test('the sheet lists runnable rows, then blocked, paused and skipped rows, preserving plan order within each group', () => {
  const blocked = { ...row('blocked', 'storefront', false, 'P0'), waiting: 'needs its study' }
  const queue = [blocked, row('a'), row('p1', 'api'), row('s', 'storefront', true), row('b'), row('p2', 'api'), row('ps', 'api', true)]
  const { rows, paused, skipped } = sheetRows(queue, new Set(['api']), null)
  assert.deepEqual(keys(rows), ['a', 'b', 'blocked'])
  assert.deepEqual(keys(paused), ['p1', 'p2'])
  assert.deepEqual(keys(skipped), ['s', 'ps'])
})

test('a project choice keeps its rows only, and all projects shows the rest', () => {
  const queue = [row('a'), row('x', 'web'), row('b'), row('y', 'web')]
  assert.deepEqual(keys(sheetRows(queue, new Set(), 'web').rows), ['x', 'y'])
  assert.deepEqual(keys(sheetRows(queue, new Set(), null).rows), ['a', 'x', 'b', 'y'])
})

test('the count is every waiting row hobkin has, paused projects included, and what the status cut short', () => {
  const shown = [row('a'), row('b'), row('s', 'storefront', true)]
  assert.equal(queueCount({ queue: shown, queued: 64 }), 65, '64 waiting and one skipped')
  assert.equal(queueCount({ queue: shown, queued: 1 }), 3, 'never fewer than the rows listed')
  assert.equal(queueCount({ queue: [], queued: 0 }), 0)
})

test('the control shows only when the queue lists fewer rows than it holds', () => {
  assert.equal(shownBefore(5, 65), true)
  assert.equal(shownBefore(5, 5), false)
  assert.equal(shownBefore(0, 0), false)
})

test('the signature changes when order, skip, pick, count or the reason a row waits changes', () => {
  const one = [row('a'), row('b')]
  assert.equal(queueSignature(one, 2), queueSignature([row('a'), row('b')], 2))
  assert.notEqual(queueSignature(one, 2), queueSignature([row('b'), row('a')], 2))
  assert.notEqual(queueSignature(one, 2), queueSignature([row('a'), row('b', 'storefront', true)], 2))
  assert.notEqual(queueSignature(one, 2), queueSignature([row('a'), { ...row('b'), picked: true }], 2))
  assert.notEqual(queueSignature(one, 2), queueSignature(one, 60))
  const held = [row('a'), { ...row('b'), waiting: 'a free worker' }]
  assert.notEqual(queueSignature(one, 2), queueSignature(held, 2))
  assert.notEqual(queueSignature(held, 2), queueSignature([row('a'), { ...row('b'), waiting: 'shipping first' }], 2))
})

test('Q opens the queue once, with no modifier, while nothing is typed in or used it', () => {
  const press = { key: 'q', metaKey: false, ctrlKey: false, altKey: false, repeat: false, handled: false, typing: false }
  assert.equal(opensQueue(press), true)
  assert.equal(opensQueue({ ...press, key: 'Q' }), true)
  assert.equal(opensQueue({ ...press, metaKey: true }), false, '⌘Q quits the app')
  assert.equal(opensQueue({ ...press, repeat: true }), false)
  assert.equal(opensQueue({ ...press, typing: true }), false)
  assert.equal(opensQueue({ ...press, key: 'w' }), false)
})
