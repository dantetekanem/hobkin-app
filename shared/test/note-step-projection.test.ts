import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countNotes, foldNotes, type NoteEntry } from '../review/notes.ts'

test('folded note identities contribute only to their current story step and intent', () => {
  const choices = ['none', 'a-comment', 'a-question', 'b-comment', 'b-question'] as const
  for (const first of choices) for (const second of choices) for (const replacement of choices) {
    const entry = (id: string, choice: typeof choices[number]): NoteEntry => {
      if (choice === 'none') return { op: 'remove', id }
      const [step, intent] = choice.split('-') as ['a' | 'b', 'comment' | 'question']
      return { op: 'put', note: { id, step, intent, target: { kind: 'step' }, author: 'user', text: 'Note', at: 1 } }
    }
    const counts = countNotes(foldNotes([entry('1', first), entry('2', second), entry('1', replacement)]))
    for (const step of ['a', 'b']) {
      const expected = { comments: [replacement, second].filter(value => value === `${step}-comment`).length, questions: [replacement, second].filter(value => value === `${step}-question`).length }
      const actual = counts.steps[step] ?? { comments: 0, questions: 0 }
      assert.deepEqual(actual, expected)
      assert.throws(() => assert.deepEqual(actual, { ...expected, comments: expected.comments + 1 }))
    }
  }
})
