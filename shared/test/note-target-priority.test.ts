import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noteTarget, type NoteContext } from '../review/notes.ts'

test('note target follows the code and story focus priority for every presence combination', () => {
  const selection = { kind: 'lines', fileId: 'f', side: 'added', startLine: 1, endLine: 2, hash: 'h' } as const
  for (const lines of [false, true]) for (const wire of [false, true]) for (const node of [false, true]) {
    const context: NoteContext = { step: 's', selection: lines ? selection : null, wire: wire ? 'w' : null, detour: node ? 'n' : null }
    const expected = lines ? selection : wire ? { kind: 'wire', wire: 'w' } : node ? { kind: 'node', node: 'n' } : { kind: 'step' }
    const actual = noteTarget(context)
    assert.deepEqual(actual, expected)
    assert.throws(() => assert.deepEqual(actual.kind, lines || wire || node ? 'step' : 'node'))
  }
})
