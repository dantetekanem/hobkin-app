import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review

test('closing a new draft retains its words while abandoning an edit preserves the original note', () => {
  for (const text of ['one', 'two']) {
    const storage = memoryStorage()
    const memory = createReviewMemory(storage)
    const session = createSession(sample, memory)
    session.connect()
    session.getState().startNote('comment')
    memory.getState().setDraft(sample, { intent: 'comment', text })
    session.getState().closeEditor()
    assert.equal(memory.getState().of(sample).draft?.text, text)
    assert.throws(() => assert.equal(memory.getState().of(sample).draft, null))
    session.getState().startNote('comment')
    const note = session.getState().saveNote()!
    assert.equal(note.text, text)
    assert.equal(memory.getState().of(sample).draft, null)
    session.getState().editNote(note.id)
    memory.getState().setDraft(sample, { intent: 'comment', text: 'abandoned', editing: note.id })
    session.getState().closeEditor()
    assert.equal(memory.getState().of(sample).draft, null)
    assert.equal(createReviewMemory(storage).getState().notesOf(sample)[0]?.text, text)
  }
})
