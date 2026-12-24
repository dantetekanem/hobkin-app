import assert from 'node:assert/strict'
import { test } from 'node:test'
import { moveUnitInOrder, orderAgents, unitPlacement } from '../src/app/dock-order.ts'
import type { Grid } from '../src/app/grids.ts'
import { agentGroups, type ListedAgent } from '../src/features/hobkins/list.ts'

const grid = (ids: string[]): Grid => ({
  axis: 'row',
  lines: ids.map((agent) => ({ size: 1, cells: [{ agent, size: 1 }] })),
  joined: ids,
})

const durable = (id: string): ListedAgent => ({
  id,
  title: id,
  project: 'p',
  doing: 'waiting',
  mood: 'idle',
  tier: 'mid',
  hue: 10,
  kind: 'session',
  durable: { id: id.replace(/^hobkin:/, ''), state: 'waiting', run: null, unseen: false, engine: { kind: 'tier', tier: 'mid' }, cwd: '/p' },
})

const run = (id: string): ListedAgent => ({
  id,
  title: id,
  project: 'p',
  doing: 'working',
  mood: 'working',
  tier: 'mid',
  hue: 20,
  kind: 'routine',
})

test('orderAgents keeps new unranked agents ahead of saved order and preserves saved order among ranked agents', () => {
  const list = [{ id: 'new' }, { id: 'a' }, { id: 'b' }, { id: 'c' }]
  assert.deepEqual(
    orderAgents(list, ['c', 'a', 'b']).map((x) => x.id),
    ['new', 'c', 'a', 'b'],
  )
})

test('moving an individual agent up, down, and to top reorders cleanly past groups and standalone rows', () => {
  const grids = [grid(['a', 'b']), grid(['c', 'd'])]
  const agents = [durable('a'), durable('b'), durable('c'), durable('d'), durable('e')]
  const initial = agentGroups(agents, grids).durable.map((x) => x.id)
  assert.deepEqual(initial, ['a', 'b', 'c', 'd', 'e'])

  const placeE = unitPlacement(initial, grids, 'e')!
  assert.equal(placeE.isGroup, false)
  assert.equal(placeE.canMoveUp, true)
  assert.equal(placeE.canMoveDown, false)
  assert.equal(placeE.canMoveTop, true)

  // Move standalone e up past group [c, d].
  const afterUp = moveUnitInOrder(initial, grids, 'e', 'up', [])
  assert.deepEqual(agentGroups(agents, grids, afterUp).durable.map((x) => x.id), ['a', 'b', 'e', 'c', 'd'])

  // Move standalone e to top past group [a, b].
  const afterTop = moveUnitInOrder(['a', 'b', 'e', 'c', 'd'], grids, 'e', 'top', afterUp)
  assert.deepEqual(agentGroups(agents, grids, afterTop).durable.map((x) => x.id), ['e', 'a', 'b', 'c', 'd'])
})

test('moving a combined grid group moves all of its members together as one unit', () => {
  const grids = [grid(['a', 'b']), grid(['c', 'd'])]
  const agents = [durable('a'), durable('b'), durable('c'), durable('d'), durable('e')]

  const placeB = unitPlacement(['a', 'b', 'c', 'd', 'e'], grids, 'b')!
  assert.equal(placeB.isGroup, true)
  assert.deepEqual(placeB.ids, ['a', 'b'])
  assert.equal(placeB.canMoveUp, false)
  assert.equal(placeB.canMoveDown, true)

  // Right-clicking any member of [a, b] and moving down moves the whole group past [c, d].
  const movedDown = moveUnitInOrder(['a', 'b', 'c', 'd', 'e'], grids, 'b', 'down', [])
  assert.deepEqual(agentGroups(agents, grids, movedDown).durable.map((x) => x.id), ['c', 'd', 'a', 'b', 'e'])

  // Moving [a, b] down again moves it past e.
  const movedDownAgain = moveUnitInOrder(['c', 'd', 'a', 'b', 'e'], grids, 'a', 'down', movedDown)
  assert.deepEqual(agentGroups(agents, grids, movedDownAgain).durable.map((x) => x.id), ['c', 'd', 'e', 'a', 'b'])

  // Moving [a, b] back to top brings the whole group to index 0.
  const movedTop = moveUnitInOrder(['c', 'd', 'e', 'a', 'b'], grids, 'b', 'top', movedDownAgain)
  assert.deepEqual(agentGroups(agents, grids, movedTop).durable.map((x) => x.id), ['a', 'b', 'c', 'd', 'e'])
})

test('reordering durable agents preserves saved order of ephemeral runs in the other section', () => {
  const agents = [durable('d1'), durable('d2'), run('r1'), run('r2')]
  const orderAfterRunMove = moveUnitInOrder(['r1', 'r2'], [], 'r2', 'up', [])
  const orderAfterDurableMove = moveUnitInOrder(['d1', 'd2'], [], 'd2', 'up', orderAfterRunMove)
  const grouped = agentGroups(agents, [], orderAfterDurableMove)
  assert.deepEqual(grouped.durable.map((x) => x.id), ['d2', 'd1'])
  assert.deepEqual(grouped.others.map((x) => x.id), ['r2', 'r1'])
  assert.deepEqual(grouped.walk.map((x) => x.id), ['d2', 'd1', 'r2', 'r1'])
})
