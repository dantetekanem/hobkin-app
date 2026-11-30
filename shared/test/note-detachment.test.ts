import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashLines } from '../review/lines.ts'
import { countNotes, detached, type Note } from '../review/notes.ts'

test('a line note stays counted when its source changes or disappears', () => {
  const note: Note = {
    id: 'line', step: 's', intent: 'comment', text: 'Check this', author: 'user', at: 1,
    target: { kind: 'lines', fileId: 'f', side: 'added', startLine: 1, endLine: 1, hash: hashLines('original', 1, 1) },
  }
  const notes = [note]
  for (const [text, expected] of [['original', []], ['changed', ['line']], [null, ['line']], ['original', []]] as const) {
    const actual = detached(notes, () => text)
    assert.deepEqual(actual, expected)
    assert.deepEqual(notes, [note])
    assert.equal(countNotes(notes).lines[0]?.count, 1)
    assert.equal(countNotes(notes).steps.s?.comments, 1)
    assert.throws(() => assert.deepEqual(actual, expected.length ? [] : ['line']))
  }
})
