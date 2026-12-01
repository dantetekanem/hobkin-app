import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldNotes, type Note, type NoteEntry } from '../review/notes.ts'

const ids = ['a', 'b'] as const
const authors = ['absent', 'user', 'hobkin'] as const
const observations = ids.flatMap(id => authors.map(author => ({ id, author })))

test('folded note authors match the latest observation for each identity', () => {
  for (const first of observations) {
    for (const second of observations) {
      for (const third of observations) {
        const entries: NoteEntry[] = []
        const expected = { a: 'absent', b: 'absent' }
        for (const { id, author } of [first, second, third]) {
          const note = (author: Note['author']): Note => ({ id, step: 's', target: { kind: 'step' }, intent: 'comment', text: 'x', author, at: 1 })
          entries.push(author === 'absent' ? { op: 'remove', id } : { op: 'put', note: note(author) })
          expected[id] = author
          const folded = foldNotes(entries)
          const actual = ids.map(id => folded.find(note => note.id === id)?.author ?? 'absent')
          assert.deepEqual(actual, ids.map(id => expected[id]))
          assert.equal(folded.length, new Set(folded.map(note => note.id)).size)
          assert.throws(() => assert.deepEqual([actual[0] === 'absent' ? 'user' : 'absent', actual[1]], ids.map(id => expected[id])))
        }
      }
    }
  }
})
