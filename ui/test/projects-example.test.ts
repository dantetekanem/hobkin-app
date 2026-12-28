import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeProjects, itemPath } from '../src/features/projects/model.ts'
import { hushlings } from '../src/features/projects/hushlings.ts'

test('the example is an editable board of local references, with coherent map, table and filmstrip identities', () => {
  const [p] = decodeProjects(JSON.stringify([hushlings]))
  assert.ok(p)
  const ids = new Set(p.items.map(i => i.id))
  assert.equal(p.board.length, 7)
  for (const key of p.board) {
    const frame = p.items.find(i => i.id === key)
    assert.equal(frame?.kind, 'Art')
    assert.ok(itemPath(p, frame!.path))
    assert.ok(p.links.some(l => l.from === key || l.to === key))
  }
  for (const t of p.tables) for (const row of t.rows) assert.ok(ids.has(row.item))
  assert.equal(p.items.every(i => i.decision === 'open'), true)
})
