import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as engine from '../../packages/change-review/src/index.ts'
import { createClientTool } from '../src/client-tool.ts'
import { commandDefinition } from '#shared/commands/registry.ts'

test('changeReview is the engine entry point, including for older callers', () => {
  assert.equal(typeof engine.changeReview, 'function')
  assert.equal(engine.changeReview, engine.reviewChange)
})

test('Change Review discovers, describes and dispatches the same gated review command exactly once', async () => {
  const calls: unknown[] = []
  const client = createClientTool({ run: async (name, args) => {
    calls.push({ name, args })
    return { ok: true, value: 'preparing' }
  } })
  const call = async (request: Parameters<typeof client.execute>[1]) => (await client.execute('test', request)).details
  const listed = await call({ action: 'list' })
  assert.ok(Array.isArray(listed))
  assert.equal(listed.filter(row => row.name === 'Change Review').length, 1)
  const { description, args } = commandDefinition('review.prepare')!
  assert.deepEqual(await call({ action: 'describe', name: 'Change Review' }), { name: 'Change Review', description, args })
  assert.deepEqual(calls, [])
  const request = { id: 'pr:org/app/47', refresh: true }
  assert.equal(await call({ action: 'run', name: 'Change Review', args: request }), 'preparing')
  assert.deepEqual(calls, [{ name: 'review.prepare', args: request }])
  for (const name of ['changeReview', 'review.prepare']) await call({ action: 'run', name, args: request })
  assert.deepEqual(calls, Array(3).fill({ name: 'review.prepare', args: request }))
  await assert.rejects(call({ action: 'run', name: 'review.verdict' }))
  assert.equal(calls.length, 3)
})
