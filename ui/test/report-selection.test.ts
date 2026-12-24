import assert from 'node:assert/strict'
import { test } from 'node:test'
import { visitReports } from '../src/features/reports/selection.ts'
import { createInbox } from '../src/features/reports/inbox.ts'

const old = { id: 'old', title: 'Recap', body: 'Old', outcome: 'completed', at: '2026-11-01', scheduleId: 'recap' }
const latest = { ...old, id: 'new', at: '2026-11-02' }

test('a visit waits for readiness and the first eligible filtered report, then selects once', async () => {
  let changed = () => {}
  const state = { ready: false, inbox: createInbox([latest]), kind: 'scheduled' as const, title: 'recap', unreadOnly: false, kept: new Set<string>(), openId: null as string | null, selectionRevision: 0, open: (id: string) => { state.openId = id } }
  const stop = visitReports(() => state, (listener) => { changed = listener; return () => { changed = () => {} } })
  await Promise.resolve()
  assert.equal(state.openId, null)
  state.ready = true
  state.title = 'missing'
  changed()
  await Promise.resolve()
  assert.equal(state.openId, null)
  state.title = 'RECAP'
  state.inbox = createInbox([old, latest])
  changed()
  await Promise.resolve()
  assert.equal(state.openId, 'new')
  state.openId = null
  changed()
  await Promise.resolve()
  assert.equal(state.openId, null, 'a consumed visit never reopens')
  stop()
})

test('a visit prefers the newest unread report, falling back to the newest when all are read', async () => {
  const readLatest = { ready: true, inbox: createInbox([old, latest], ['new']), kind: 'all' as const, title: '', unreadOnly: false, kept: new Set<string>(), openId: null as string | null, selectionRevision: 0, open: (id: string) => { readLatest.openId = id } }
  const stopUnread = visitReports(() => readLatest, () => () => {})
  await Promise.resolve()
  assert.equal(readLatest.openId, 'old', 'picks the newest unread report over a newer read one')
  stopUnread()

  const allRead = { ready: true, inbox: createInbox([old, latest], ['old', 'new']), kind: 'all' as const, title: '', unreadOnly: false, kept: new Set<string>(), openId: null as string | null, selectionRevision: 0, open: (id: string) => { allRead.openId = id } }
  const stopFallback = visitReports(() => allRead, () => () => {})
  await Promise.resolve()
  assert.equal(allRead.openId, 'new', 'falls back to newest report when all are read')
  stopFallback()
})

test('explicit close, selection, and unmount win over queued defaults', async () => {
  for (const choice of ['close', 'restored', 'retained', 'unmount']) {
    const state = { ready: true, inbox: createInbox([latest]), kind: 'all' as const, title: '', unreadOnly: false, kept: new Set<string>(), openId: null as string | null, selectionRevision: 0, open: (id: string) => { state.openId = id } }
    if (choice === 'retained') state.openId = 'existing'
    const stop = visitReports(() => state, () => () => {})
    if (choice === 'retained') state.openId = null
    else if (choice === 'unmount') stop()
    else { state.selectionRevision++; state.openId = choice === 'restored' ? 'exact' : null }
    await Promise.resolve()
    assert.equal(state.openId, choice === 'restored' ? 'exact' : null)
    stop()
  }
})
