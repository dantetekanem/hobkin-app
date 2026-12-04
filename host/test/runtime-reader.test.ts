import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runtimeDocument } from '../src/runtime-reader.ts'

test('reads the current immutable document without calling state()', async () => {
  type View = { runs: { run: { status: string } } }
  const first: View = Object.freeze({ runs: Object.freeze({ run: Object.freeze({ status: 'running' }) }) })
  let current: View = first
  const runtime = {
    document: async () => current,
    state: async () => { throw new Error('state() should not be called') },
  }
  const read = () => runtimeDocument(runtime)
  assert.equal(await read(), first)

  const next = Object.freeze({ runs: Object.freeze({ run: Object.freeze({ status: 'finished' }) }) })
  current = next
  assert.equal(await read(), next)
  assert.equal((await read()).runs.run.status, 'finished')
})

test('falls back to state() for runtimes without document()', async () => {
  const state = Object.freeze({ runs: Object.freeze({ run: Object.freeze({ status: 'running' }) }) })
  let calls = 0
  const runtime = { state: async () => { calls++; return state } }
  assert.equal(await runtimeDocument(runtime), state)
  assert.equal(calls, 1)
})
