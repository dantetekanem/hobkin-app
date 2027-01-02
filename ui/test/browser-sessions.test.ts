import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBrowserSessions, type Wanted } from '../src/features/canvas-panel/browser.ts'
import type { BrowserShell } from '../src/lib/native.ts'

const page = { url: 'https://example.com/', visit: 1, area: { x: 1, y: 2, width: 420, height: 600 } }

function fixture() {
  const pages = new Map<string, Wanted>([['a', page], ['b', page]])
  const documents = new Map<string, { url: string; draft: string }>()
  let active = ''
  const events: string[] = []
  const shell: BrowserShell = {
    async open(url, _area, scope, session) {
      assert.ok(session)
      events.push(`${documents.has(session) ? 'resume' : 'open'} ${scope}`)
      if (!documents.has(session)) documents.set(session, { url, draft: '' })
      active = session
    },
    async park(session) { assert.equal(active, session); active = ''; events.push('park') },
    async close(session) { assert.ok(session); documents.delete(session); if (session === active) active = ''; events.push('close') },
    async navigate(url) { events.push('navigate'); documents.set(active, { url, draft: '' }) },
    async place(area) { events.push(area ? 'place' : 'hide') },
    async reload() { events.push('reload') }, async back() { events.push('back') }, async forward() {},
    async shown() { return null }, async onShown() { return () => {} }, async onKey() { return () => {} },
  }
  const pool = createBrowserSessions(shell, (owner) => pages.get(owner))
  return { pool, shell, events, pages, documents, current: () => documents.get(active) }
}

test('switching agents restores the live document with a fresh control scope, even for identical start URLs', async () => {
  const { pool, events, current } = fixture()
  const a = pool.attach('a', 'first')
  await a.sync(page)
  await a.go('https://example.com/checkout')
  const original = current()
  assert.ok(original)
  original.draft = 'unsent'
  await a.close()
  assert.equal(current(), undefined)
  const b = pool.attach('b', 'second')
  await b.sync(page)
  assert.notEqual(current(), original)
  await b.close()
  const back = pool.attach('a', 'third')
  await back.sync(page)
  assert.equal(current(), original)
  assert.equal(current()?.draft, 'unsent')
  assert.deepEqual(events, ['open first', 'navigate', 'park', 'open second', 'park', 'resume third'])
})

test('a retired browser closes without a render and late placement cannot bring it back', async () => {
  const { pool, events, pages, documents } = fixture()
  const pane = pool.attach('a', 'old')
  await pane.sync(page)
  pages.delete('a')
  await pool.prune()
  assert.equal(pane.owns(), false)
  assert.equal(documents.size, 0)
  await pane.sync(page)
  await pane.reload()
  await pane.close()
  assert.deepEqual(events, ['open old', 'close'])
})

test('a late exit cannot hide, navigate or close the incoming agent’s page', async () => {
  const { pool, events, current } = fixture()
  const a = pool.attach('a', 'old')
  const b = pool.attach('b', 'new')
  await a.sync(page)
  await Promise.all([b.sync(page), a.sync({ ...page, area: null }), a.sync(page), a.go('https://example.com/old'), a.close()])
  assert.equal(current()?.url, page.url)
  assert.deepEqual(events, ['open old', 'park', 'open new'])
  await b.sync({ ...page, area: null })
  await b.sync(page)
  assert.deepEqual(events.slice(-2), ['hide', 'place'])
})

test('a late first placement cannot claim a newer mount’s document, even after the newer mount closes', async () => {
  const { pool, events } = fixture()
  const late = pool.attach('a', 'late')
  const current = pool.attach('b', 'current')
  await current.sync(page)
  await late.sync(page)
  assert.equal(current.owns(), true)
  await current.close()
  await late.sync(page)
  assert.deepEqual(events, ['open current', 'park'])
})

test('an agent claim flushing the native queue sees the entire handoff, not just the outgoing hide', async () => {
  const { pool, shell, events } = fixture()
  const a = pool.attach('a', 'old')
  const b = pool.attach('b', 'new')
  await a.sync(page)
  let queue = Promise.resolve()
  const { park, open } = shell
  assert.ok(park)
  shell.queuesCommands = true
  shell.park = id => queue = queue.then(() => park(id))
  shell.open = (...args) => queue = queue.then(() => open(...args))
  void b.sync(page)
  await queue
  assert.deepEqual(events, ['open old', 'park', 'open new'])
})

test('a new canvas revision, a closed background canvas and a real close discard only that document', async () => {
  const { pool, pages, documents, current, events } = fixture()
  const a = pool.attach('a', 'a1')
  await a.sync(page)
  const first = current()
  await a.close()
  pages.set('a', { ...page, visit: 2 })
  const again = pool.attach('a', 'a2')
  await again.sync({ ...page, visit: 2 })
  assert.notEqual(current(), first)
  assert.equal(documents.size, 1)
  await again.close()
  const b = pool.attach('b', 'b1')
  await b.sync(page)
  const second = current()
  pages.delete('a')
  await pool.prune()
  assert.equal(documents.size, 1)
  assert.equal(current(), second)
  pages.delete('b')
  await b.close()
  assert.equal(documents.size, 0)
  assert.equal(events.at(-1), 'close')
})
