import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchesHistory } from '../src/features/chat/history-search.ts'

test('history search matches titles and source badges without changing newest-first order', () => {
  const rows = [{ title: 'Repair login', source: 'claude' }, { title: 'Login release', source: 'agent' }, { title: 'Plan', source: 'main' }] as const
  const titles = (query: string) => rows.filter(row => matchesHistory(row, query)).map(row => row.title)
  assert.deepEqual(titles(' LOGIN '), ['Repair login', 'Login release'])
  assert.deepEqual(titles('claude code'), ['Repair login'])
  assert.deepEqual(titles('agent'), ['Login release'])
  assert.deepEqual(titles('main'), ['Plan'])
  assert.deepEqual(titles('absent'), [])
  assert.equal(titles('').length, 3)
})
