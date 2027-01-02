import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readUpdate, watchUpdate } from '../src/features/update/watch.ts'

const offer = { state: 'offer', version: '1.2.3', revision: 1 } as const
const settle = () => new Promise((done) => setTimeout(done, 0))

test('only a tagged revision can distinguish an offer from an installed update', () => {
  assert.deepEqual(readUpdate(offer), offer)
  assert.deepEqual(readUpdate({ ...offer, state: 'ready' }), { ...offer, state: 'ready' })
  for (const invalid of [null, '1.2.3', { version: '1.2.3' }, { ...offer, revision: -1 },
    { ...offer, state: 'unknown' }, { ...offer, version: ' ' }, { ...offer, version: '1.2.3\nother' }]) {
    assert.equal(readUpdate(invalid), null)
  }
})

test('registers before reading, ignores a late snapshot, duplicate revisions and events after stop', async () => {
  const order: string[] = []
  const registered = Promise.withResolvers<() => void>()
  const snapshot = Promise.withResolvers<unknown>()
  let emit = (_: unknown) => {}
  const stop = watchUpdate({
    onChange: (notify) => { emit = notify; return registered.promise },
    status: () => { order.push('read'); return snapshot.promise },
    show: (update) => void order.push(update.state),
  })
  assert.equal(order.length, 0)
  registered.resolve(() => order.push('stop'))
  await settle()
  emit(offer)
  emit(offer)
  snapshot.resolve({ state: 'idle', revision: 0 })
  await settle()
  assert.deepEqual(order, ['read', 'offer'])
  stop()
  emit({ ...offer, state: 'ready', revision: 3 })
  assert.deepEqual(order, ['read', 'offer', 'stop'])
})

test('a late window recovers the exact retained offer even if listening failed', async () => {
  const shown: unknown[] = []
  const stop = watchUpdate({ status: async () => offer, onChange: async () => { throw Error() }, show: value => void shown.push(value) })
  await settle()
  stop()
  assert.deepEqual(shown, [offer])
})

test('without the commands nothing is shown and nothing throws', async () => {
  const shown: unknown[] = []
  watchUpdate({ status: async () => { throw Error() }, onChange: async () => { throw Error() }, show: value => void shown.push(value) })
  await settle()
  assert.deepEqual(shown, [])
})
