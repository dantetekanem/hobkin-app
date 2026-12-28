import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterRows, isTable, type Table } from '../src/features/projects/tables.ts'

const table: Table = {
  id: 'sources', name: 'Sources',
  fields: [
    { id: 'notes', name: 'Notes', kind: 'text' },
    { id: 'page', name: 'Page', kind: 'number' },
    { id: 'date', name: 'Date', kind: 'date' },
    { id: 'read', name: 'Read', kind: 'check' },
  ],
  rows: [
    { id: 'first', item: 'interview', cells: { notes: 'Early overview', page: '24', date: '2026-11-03', read: 'true' } },
    { id: 'second', item: '', cells: { notes: 'Early report', read: 'false', removed: 'invisible' } },
    { id: 'third', item: 'missing', cells: {} },
  ],
}

const items = [{ id: 'interview', title: 'Site interview' }]

test('accepts empty tables and sparse records that round-trip through JSON', () => {
  assert.equal(isTable({ id: 'empty', name: 'Empty', fields: [], rows: [] }), true)
  assert.equal(isTable(JSON.parse(JSON.stringify(table))), true)
})

test('rejects malformed tables or duplicate field and record identities', () => {
  for (const invalid of [
    null,
    [],
    { ...table, name: 1 },
    { ...table, fields: [{ id: 'tags', name: 'Tags', kind: 'tags' }] },
    { ...table, fields: [table.fields[0], table.fields[0]] },
    { ...table, rows: [table.rows[0], table.rows[0]] },
    { ...table, rows: [{ id: 'new', item: null, cells: {} }] },
    { ...table, rows: [{ id: 'new', item: '', cells: { page: 24 } }] },
    { ...table, rows: [{ id: 'new', item: '', cells: [] }] },
  ]) {
    assert.equal(isTable(invalid), false)
  }
})

test('filters visible cells and linked item titles without changing record order', () => {
  const ids = (query: string) => filterRows(table, items, query).map(({ id }) => id)
  assert.deepEqual(ids('   '), ['first', 'second', 'third'])
  assert.deepEqual(ids('EARLY'), ['first', 'second'])
  assert.deepEqual(ids('  early\tinterview 24  '), ['first'])
  assert.deepEqual(ids('2026-11-03 yes'), ['first'])
  assert.deepEqual(ids('early no'), ['second'])
  assert.deepEqual(ids('missing'), [])
  assert.deepEqual(ids('invisible'), [])
})
