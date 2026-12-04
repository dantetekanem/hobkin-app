import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dragLeft } from '../src/app/drag-edge.ts'

test('the drag strip starts at the canvas shift, or at the edge a screen claimed when that is further right', () => {
  assert.equal(dragLeft(0, 0), 0)
  assert.equal(dragLeft(120, 0), 120)
  assert.equal(dragLeft(0, 52), 52)
  assert.equal(dragLeft(300, 52), 300)
})

test('the window drag area leaves both the wider review agent’s close button and the adjacent review controls clickable', () => {
  assert.equal(dragLeft(470, 0, true), 517)
  assert.equal(dragLeft(470, 52, true), 569)
})
