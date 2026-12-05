import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canLoadStoredImage, StoredImageCache } from '../src/features/chat/stored-image.ts'
import { applyHostMessage, initialHostState } from '../src/lib/host/state.ts'
const image = { mimeType: 'image/png', data: 'eA==' }
test('restored image slots wait for both the hydrated state and live main owner', () => {
  const retained = { ...initialHostState, messages: [{ id: 'screenshots', role: 'user' as const, content: 'Look', images: 2 }] }
  const hello = applyHostMessage(retained, { type: 'hello', protocol: 1, home: '/home', model: 'scripted', owner: { state: 'opening' }, signIn: { status: 'signed-in' }, models: null, viewState: null })
  assert.equal(canLoadStoredImage(hello), false, 'a hello still shows retained rows from the last connection')
  assert.equal(canLoadStoredImage({ ...hello, owner: { state: 'live', limits: { images: 4, imageBytes: 67108864 } } }), false, 'even a live hello has not replaced the retained rows')
  const starting = applyHostMessage(hello, { type: 'state', rev: 1, reset: true, messages: [{ op: 'reset', messages: [...retained.messages] }] })
  assert.equal(canLoadStoredImage(starting), false, 'a startup snapshot can precede app installation')
  assert.equal(canLoadStoredImage(starting, 'history.jsonl'), true, 'history has its own selected file rather than the main app')
  const live = applyHostMessage(starting, { type: 'state', rev: 2, owner: { state: 'live', limits: { images: 4, imageBytes: 67108864 } } })
  assert.equal(canLoadStoredImage(live), true)
  assert.equal(live.messages[0]?.images, 2)
  assert.equal(canLoadStoredImage({ ...live, link: 'connecting' }), false)
})

test('lazy images reject late generations, deduplicate and evict bounded cached bytes', async () => {
  const cache = new StoredImageCache()
  let resolve!: (value: typeof image) => void
  let current = true
  const pending = cache.load('old', () => new Promise((done) => { resolve = done }), () => current)
  current = false
  resolve(image)
  await pending
  assert.equal(cache.get('old'), undefined)
  for (const key of ['a', 'b', 'c']) await cache.load(key, async () => image, () => true)
  await cache.load('c', async () => { throw Error('already loaded') }, () => true)
  assert.equal(cache.get('a'), undefined)
  assert.match(cache.get('c')!, /^data:image\/png;base64,eA==$/)
  await cache.load('svg', async () => ({ ...image, mimeType: 'image/svg+xml' }), () => true)
  assert.equal(cache.get('svg'), undefined)
  const stale = cache.load('stale', () => new Promise((done) => { resolve = done }), () => true)
  cache.clear()
  resolve(image)
  await stale
  assert.equal(cache.get('stale'), undefined)
  assert.equal(cache.get('c'), undefined)
})
