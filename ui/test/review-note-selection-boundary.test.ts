import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review

test('a new note cannot inherit selected lines after the code target changes or closes', () => {
  for (const transition of ['navigate', 'close'] as const) {
    const session = createSession(sample, createReviewMemory(memoryStorage()))
    session.getState().goTo(3)
    assert.equal(session.getState().openCode(), true)
    const anchor = session.getState().nodeOf.get(session.getState().code!)!.anchors[0]!
    const lines = { kind: 'lines', fileId: anchor.fileId, side: anchor.side, startLine: anchor.startLine, endLine: anchor.startLine, hash: 'h' } as const
    session.getState().selectLines(lines)
    session.getState().startNote('comment')
    assert.deepEqual(session.getState().editor?.target, lines)
    session.getState().closeEditor()
    session.getState().selectLines(lines)
    if (transition === 'navigate') session.getState().goTo(5)
    else session.getState().closeCode()
    assert.equal(session.getState().selection, null)
    session.getState().startNote('comment')
    const target = session.getState().editor?.target
    assert.deepEqual(target, { kind: 'step' })
    assert.throws(() => assert.deepEqual(target, lines))
  }
})
