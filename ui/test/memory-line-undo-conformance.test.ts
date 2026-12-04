import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMemoryActions } from '../src/features/memory/actions.ts'
import { createMemoryStore, type MemorySend } from '../src/features/memory/store.ts'

type State = 'idle' | 'sending' | 'undone' | 'refused'
const allowed = (state: State, calls: number) => assert.equal(calls, state === 'idle' ? 0 : 1)

test('line undo sends exactly once through pending and either terminal outcome', async () => {
  for (const ok of [true, false]) {
    let calls = 0
    let resolve!: (answer: unknown) => void
    const send: MemorySend = async () => { calls++; return new Promise(done => { resolve = done }) }
    const store = createMemoryStore({ send })
    const actions = createMemoryActions(store, send)
    const state = () => store.getState().lines.change?.state ?? 'idle'
    const check = (expected: State) => { assert.equal(state(), expected); allowed(expected, calls) }
    check('idle')
    const pending = actions.undoLine('change')
    check('sending')
    await actions.undoLine('change')
    check('sending')
    resolve({ ok, reason: 'Changed since' })
    await pending
    check(ok ? 'undone' : 'refused')
    await actions.undoLine('change')
    check(ok ? 'undone' : 'refused')
  }
})

test('line undo comparator rejects sending twice', () => assert.throws(() => allowed('sending', 2)))
