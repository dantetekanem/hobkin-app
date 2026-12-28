import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dragLeft, dragRight } from '../src/app/drag-edge.ts'

test('the drag strip starts at the canvas shift, or at the edge a screen claimed when that is further right', () => {
  assert.equal(dragLeft(0, 0), 0)
  assert.equal(dragLeft(120, 0), 120)
  assert.equal(dragLeft(0, 52), 52)
  assert.equal(dragLeft(300, 52), 300)
})

test('the title bar reaches the right edge on ordinary pages and keeps room for window controls', () => {
  for (const page of ['home', 'reports', 'routines', 'work', 'reviews', 'actions']) assert.equal(dragRight(page), 0)
  for (const page of ['review', 'agent', 'settings']) assert.equal(dragRight(page), 320)
})

test('the window drag area leaves both the wider review agent’s close button and the adjacent review controls clickable', () => {
  assert.equal(dragLeft(470, 0, true), 517)
  assert.equal(dragLeft(470, 52, true), 569)
})
