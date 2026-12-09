import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveAgentOpenTarget } from '../src/app/agent-open-target.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'

const snapshot = {
  connection: 'connected',
  hobkins: [{ id: 'a1b2c3d4', title: 'Twin', state: 'waiting' }],
  runs: [
    { id: 'a1b2c3d4', title: 'Twin', state: 'running' },
    { id: 'main-turn', title: 'Main', state: 'running', kind: 'main' },
    { id: 'turn', title: 'Durable turn', state: 'running', scheduleId: 'hobkin.a1b2c3d4' },
    { id: 'ended', title: 'Ended', state: 'completed' },
  ],
} as WireSnapshot

test('listed handles select the exact view, never a same-name sibling or retained history', () => {
  assert.deepEqual(resolveAgentOpenTarget(snapshot, 'main:main'), { screen: 'mind' })
  assert.deepEqual(resolveAgentOpenTarget(snapshot, 'durable:a1b2c3d4'), { screen: 'agent', id: 'hobkin:a1b2c3d4' })
  assert.deepEqual(resolveAgentOpenTarget(snapshot, 'job:a1b2c3d4'), { screen: 'agent', id: 'a1b2c3d4' })
  assert.deepEqual(resolveAgentOpenTarget(snapshot, 'hobkin:a1b2c3d4'), { screen: 'agent', id: 'hobkin:a1b2c3d4' })
  assert.equal(resolveAgentOpenTarget(snapshot, 'a1b2c3d4'), undefined)
  for (const id of ['Twin','main:main-turn','job:main-turn','job:turn','job:ended','durable:ended','job:missing']) assert.equal(resolveAgentOpenTarget(snapshot, id), undefined)
  assert.equal(resolveAgentOpenTarget({ ...snapshot, connection: 'offline' }, 'main:main'), undefined)
  assert.equal(resolveAgentOpenTarget({ ...snapshot, hobkins: [] }, 'durable:a1b2c3d4'), undefined)
  assert.equal(resolveAgentOpenTarget({ ...snapshot, runs: [...snapshot.runs!, snapshot.runs![0]!] }, 'job:a1b2c3d4'), undefined)
})
