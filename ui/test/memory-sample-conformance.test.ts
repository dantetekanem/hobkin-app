import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MEMORY_KINDS, type MemoryList } from '#shared/protocol/memory.ts'
import { createSampleHost } from '../src/features/memory/sample-host.ts'
import { sampleMemoryList } from '../src/features/memory/sample.ts'

const check = (start: string[], edited: string[], other: string[]) => {
  assert.deepEqual(other, start)
  assert.deepEqual(edited, ['extra', ...start])
}

test('editing a sample changes only the instance and reload restores the starting sample', async () => {
  const start = sampleMemoryList()
  assert.deepEqual(new Set(start.memories.map(memory => memory.kind)), new Set(MEMORY_KINDS))
  const names = (list: MemoryList) => list.memories.map(memory => memory.name)
  const initial = names(start)
  const first = createSampleHost(start)
  const other = createSampleHost(start)
  const list = async (host: typeof first) => names(await host.send('memory.list', {}) as MemoryList)
  assert.deepEqual(await list(first), initial)
  await first.send('memory.save', { name: 'extra', description: 'Reads novels', kind: 'preference' })
  check(initial, await list(first), await list(other))
  assert.deepEqual(await list(createSampleHost(start)), initial)
})

test('sample comparator rejects an edit reaching another instance', () => assert.throws(() => check(['start'], ['extra', 'start'], ['extra', 'start'])))
