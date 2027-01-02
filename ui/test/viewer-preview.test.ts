import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { FileContent, ImageFile } from '#shared/protocol/files.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { screenStore } from '../src/lib/host/screen.ts'
import { keptImage, keptShown, loadShown, readPreview } from '../src/features/viewer/shown-file.ts'
import { useFile } from '../src/features/viewer/use-file.ts'

const version = 'a'.repeat(64)
const image = (path: string): ImageFile => ({
  kind: 'image', name: 'actual.jpg', path: '/real' + path, type: 'image/jpeg',
  bytes: 3, url: 'data:image/jpeg;base64,/9j/', version,
})

test('a chat image is ready on the first viewer render, before any effect or host answer', async (t) => {
  t.mock.method(screenStore, 'getInitialState', hostStore.getState)
  const path = '/tmp/first-frame.dat'
  const initial = hostStore.getState()
  try {
    hostStore.setState({ home: '/test', link: 'open', snapshotReady: true })
    const picture = image(path)
    await loadShown(path, async () => picture)
    function View({ path }: { path: string }) {
      const state = useFile(path)
      return state.status === 'ready' ? state.file.path : state.status
    }
    assert.equal(renderToStaticMarkup(createElement(View, { path })), picture.path)
    assert.equal(renderToStaticMarkup(createElement(View, { path: path + '.other' })), 'loading')
    hostStore.setState({ link: 'lost' })
    hostStore.setState({ link: 'open' })
    assert.equal(keptImage(path), null)
    assert.notEqual(renderToStaticMarkup(createElement(View, { path })), picture.path)
  } finally {
    hostStore.setState(initial, true)
  }
})

test('clicks join a pending chat read; repeat clicks validate once without transferring an unchanged image', async () => {
  const path = '/tmp/shared-preview.jpg'
  const calls: Array<string | undefined> = []
  const picture = image(path)
  const read = async (name: string, known?: string) => {
    assert.equal(name, path)
    calls.push(known)
    return known ? { kind: 'unchanged' as const, version: known } : picture
  }
  const [inline, first] = await Promise.all([loadShown(path, read), readPreview(path, read)])
  assert.deepEqual(inline, { kind: 'picture', url: picture.url })
  assert.equal(first, picture)
  assert.equal(keptImage(path), first)
  assert.deepEqual(calls, [undefined])
  const [again, concurrent] = await Promise.all([readPreview(path, read), readPreview(path, read)])
  assert.equal(again, first)
  assert.equal(concurrent, first)
  assert.deepEqual(calls, [undefined, version])
  assert.equal((await loadShown(path, read)).kind, 'picture')
  assert.equal(calls.length, 2)
})

test('images from older hosts render immediately but request a full update without a validator', async () => {
  const path = '/tmp/legacy.jpg'
  const first = { ...image(path), version: undefined }
  await loadShown(path, async () => first)
  assert.equal(keptImage(path), first)
  const fresh = image(path)
  assert.equal(await readPreview(path, async (_, known) => { assert.equal(known, undefined); return fresh }), fresh)
})

test('a replaced or refused file displaces the old picture; a refusal does not suppress explicit retry', async () => {
  const path = '/tmp/changed.jpg'
  const old = image(path)
  const next = { ...old, version: 'b'.repeat(64), url: old.url + 'AAAA', bytes: 6 }
  await readPreview(path, async () => old)
  await readPreview(path, async (_, known) => { assert.equal(known, old.version); return next })
  assert.equal(keptImage(path), next)
  assert.deepEqual(keptShown(path), { kind: 'picture', url: next.url })
  await assert.rejects(readPreview(path, async () => { throw Error('No longer readable') }), /No longer readable/)
  assert.equal(keptImage(path), null)
  assert.deepEqual(keptShown(path), { kind: 'link' })
  assert.equal(await readPreview(path, async () => old), old)
  await readPreview(path, async () => ({ kind: 'text', path, name: 'changed.jpg', text: 'plain text', bytes: 10, markdown: false }))
  assert.equal(keptImage(path), null)
})

test('old homes, expired entries and mismatched version answers cannot supply a picture', async () => {
  const path = '/tmp/owner.png'
  const initial = hostStore.getState()
  const old = Promise.withResolvers<FileContent>()
  try {
    const stale = loadShown(path, () => old.promise)
    const staleClick = readPreview(path, () => old.promise)
    hostStore.setState({ epoch: initial.epoch + 1 })
    const current = image(path)
    await readPreview(path, async () => current)
    old.resolve({ ...current, url: 'data:image/jpeg;base64,old' })
    assert.deepEqual(await stale, { kind: 'link' })
    await assert.rejects(staleClick, /home changed/)
    assert.equal(keptImage(path), current)
    hostStore.setState({ home: '/different' })
    assert.equal(keptImage(path), null)
    await loadShown(path, async () => current, 10)
    assert.equal(keptImage(path, 60_010), null)
    await assert.rejects(readPreview(path, async () => ({ kind: 'unchanged', version })), /changed|match/i)
    await readPreview(path, async () => current)
    await assert.rejects(readPreview(path, async () => ({ kind: 'unchanged', version: 'b'.repeat(64) })), /changed|match/i)
    assert.equal(keptImage(path), null)
  } finally {
    hostStore.setState(initial, true)
  }
})
