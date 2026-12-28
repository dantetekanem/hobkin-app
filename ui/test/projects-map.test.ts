import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapEdges, mapPositions, PROJECT_CARD, PROJECT_STEP } from '../src/features/projects/map.ts'

test('unsaved assets start on a three-column grid with room for pins and wires', () => {
  const ids = ['a', 'b', 'c', 'd']
  const { x, y } = PROJECT_STEP
  assert.ok(x > PROJECT_CARD.width && y > PROJECT_CARD.height)
  assert.deepEqual([...mapPositions(ids.map(id => ({ id })))], [
    ['a', { x: 0, y: 0 }], ['b', { x, y: 0 }], ['c', { x: 2 * x, y: 0 }], ['d', { x: 0, y }],
  ])
})

test('saved positions stay exact and take precedence over fallback cards', () => {
  const position = { x: -10, y: 0 }
  const items = [{ id: 'a' }, { id: 'b', position }]
  assert.deepEqual([...mapPositions(items)], [
    ['a', { x: PROJECT_STEP.x, y: 0 }], ['b', position],
  ])
})

test('moving one asset does not repack the other assets', () => {
  const ids = ['a', 'b', 'c', 'd']
  const original = mapPositions(ids.map(id => ({ id })))
  const moved = mapPositions(ids.map(id => ({ id, position: id === 'a' ? { x: -400, y: 0 } : undefined })))
  assert.deepEqual([...moved].slice(1), [...original].slice(1))
})

test('existing links retain direction, skip missing endpoints, and have distinct ids', () => {
  const a = 'a-b', b = 'b-c', ids = new Set([a, b, 'a', 'c'])
  const edges = mapEdges([
    { from: a, to: 'c' }, { from: 'a', to: b }, { from: b, to: 'a' }, { from: 'missing', to: 'a' },
  ], ids)
  assert.deepEqual(edges.map(({ source, target }) => [source, target]), [[a, 'c'], ['a', b], [b, 'a']])
  assert.equal(new Set(edges.map(edge => edge.id)).size, 3)
})
