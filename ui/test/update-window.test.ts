import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isUpdateWindowView, matchesUpdateWindowReceipt, type UpdateSourceState, type UpdateWindowAction } from '#shared/protocol/ui-drive-update.ts'
import { parseUpdateWindow } from '../../packages/hobkin/src/cli/update-window-contract.mjs'
import { LATER_MS, remindLater, putOff } from '../src/features/update/later.ts'
import { createUpdateWindowDriver, type UpdateWindowNotice } from '../src/features/update/window.ts'

const NOW = Date.UTC(2026, 11, 4, 15)
const allowed = () => true
const storage = () => {
  const kept = new Map<string, string>()
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) }
}
const action = (op: UpdateWindowAction['op'], version?: string): UpdateWindowAction =>
  op === 'later' ? { kind: 'update-window', op, version: version! } : { kind: 'update-window', op }

function notice(version: string, counters: { opened: string[]; later: number[] }, windowStorage: ReturnType<typeof storage>): UpdateWindowNotice {
  return {
    source: 'source', version,
    open: async () => (counters.opened.push(version), true),
    later: () => {
      const until = remindLater(version, NOW, windowStorage)
      if (until !== null) counters.later.push(until)
      return until ?? false
    },
  }
}

test('status is local and read-only; source is unsupported and packaged failure does not open or persist anything', async () => {
  let nativeReads = 0
  const source = createUpdateWindowDriver({ source: 'source', version: '0.5.12', status: async () => (nativeReads++, 'unexpected'), notice: () => null })
  assert.deepEqual(await source(action('status'), allowed), {
    op: 'status', source: 'source', version: '0.5.12', readiness: 'unsupported', readyVersion: null,
    sourceState: { localState: 'unknown', localObservedAt: null, previousObservedAt: null, checkedAt: null, current: '0.5.12', newest: null, available: null, cachedInTheWay: null,
      problem: 'No previous source version lookup is available for this checkout; update status does not perform one.', updaterAgent: { id: null, state: 'unknown', run: null } },
  })
  assert.equal(nativeReads, 0, 'source status never reaches the updater or provider')

  let opened = 0
  let persisted = 0
  const unsupported = createUpdateWindowDriver({
    source: 'packaged', version: '0.5.12', status: async () => { throw Error('no native command') },
    notice: () => ({ source: 'packaged', version: '0.5.13', open: async () => (opened++, true), later: () => (persisted++, false) }),
  })
  assert.deepEqual(await unsupported(action('status'), allowed), {
    op: 'status', source: 'packaged', version: '0.5.12', readiness: 'unsupported', readyVersion: null, sourceState: null,
  })
  assert.equal(opened, 0)
  assert.equal(persisted, 0)
})

test('a replaced notice reopens and Later applies only to the exact current version for 24 hours', async () => {
  const kept = storage()
  const counters = { opened: [] as string[], later: [] as number[] }
  let current: UpdateWindowNotice | null = notice('0.5.13', counters, kept)
  const driver = createUpdateWindowDriver({
    source: 'source', version: '0.5.12', status: async () => null, notice: () => current,
    clearNotice: () => { current = null },
  })
  current = notice('0.5.14', counters, kept)

  const opened = await driver(action('open'), allowed)
  assert.equal(opened.op, 'open')
  if (opened.op !== 'open') throw Error('Expected an open receipt')
  assert.equal(opened.noticeVersion, '0.5.14')
  assert.deepEqual(counters.opened, ['0.5.14'])
  await assert.rejects(driver(action('later', '0.5.13'), allowed), /not the exact current source update notice/)

  const later = await driver(action('later', '0.5.14'), allowed)
  assert.equal(later.op, 'later')
  if (later.op !== 'later') throw Error('Expected a Later receipt')
  assert.equal(later.noticeVersion, '0.5.14')
  assert.equal(later.until, NOW + LATER_MS)
  assert.equal(putOff('0.5.14', NOW + 1, kept), true)
  assert.deepEqual(counters.later, [NOW + LATER_MS])
  assert.equal(current, null)
  assert.equal(matchesUpdateWindowReceipt(action('later', '0.5.13'), later), false)
  assert.equal(matchesUpdateWindowReceipt(action('later', '0.5.14'), later), true)
})

test('source state comes only from the cached ordinary lookup and can open only its exact live updater agent', async () => {
  const cached: UpdateSourceState = {
    localState: 'dirty', localObservedAt: '2026-12-04T15:10:00.000Z', previousObservedAt: '2026-12-04T15:00:00.000Z', checkedAt: '2026-12-04T15:00:00.000Z', current: '0.5.12', newest: '0.5.13', available: true,
    cachedInTheWay: 'This source copy has uncommitted changes.', problem: null,
    updaterAgent: { id: 'a1b2c3d4', state: 'working', run: 'turn-7' },
  }
  let opened: string | null = null
  const driver = createUpdateWindowDriver({
    source: 'source', version: '0.5.12', status: async () => { throw Error('source status must not query native/provider') },
    notice: () => null, sourceState: () => cached,
    openUpdaterAgent: (id) => (opened = id, id === 'a1b2c3d4'),
  })
  const status = await driver(action('status'), allowed)
  assert.equal(status.op, 'status')
  if (status.op === 'status') {
    assert.equal(status.readiness, 'busy')
    assert.deepEqual(status.sourceState, cached)
  }
  const receipt = await driver(action('open'), allowed)
  assert.equal(receipt.op, 'open')
  if (receipt.op === 'open') {
    assert.equal(receipt.result, 'opened')
    assert.equal(receipt.target, 'agent')
    assert.equal(receipt.agentId, 'a1b2c3d4')
  }
  assert.equal(opened, 'a1b2c3d4')
})

test('check and restart are explicit no-effect human handoffs', async () => {
  let reads = 0
  const driver = createUpdateWindowDriver({ source: 'packaged', version: '0.5.12', status: async () => (reads++, null), notice: () => null })
  const check = await driver(action('check'), allowed)
  assert.equal(check.op, 'check')
  if (check.op === 'check') {
    assert.equal(check.performed, false)
    assert.match(check.message, /not performed/i)
    assert.match(check.message, /Privacy & System.*Check for Updates/i)
  }
  const restart = await driver(action('restart'), allowed)
  assert.equal(restart.op, 'restart')
  if (restart.op === 'restart') {
    assert.equal(restart.performed, false)
    assert.equal(restart.readiness, 'not-ready')
    assert.match(restart.message, /not performed/i)
  }
  assert.equal(reads, 1, 'check does not contact a provider; restart only reads native readiness')
})

test('busy status and an absent ready presenter never claim a notice was opened', async () => {
  let release!: (version: string | null) => void
  let reads = 0
  const driver = createUpdateWindowDriver({
    source: 'packaged', version: '0.5.12',
    status: () => { reads++; return new Promise<string | null>(resolve => { release = resolve }) }, notice: () => null,
  })
  const pending = driver(action('status'), allowed)
  const busy = await driver(action('status'), allowed)
  assert.equal(busy.op, 'status')
  if (busy.op === 'status') assert.equal(busy.readiness, 'busy')
  release('0.5.13')
  const ready = await pending
  assert.equal(ready.op, 'status')
  if (ready.op === 'status') assert.equal(ready.readiness, 'ready')
  assert.equal(reads, 1)

  const noPresenter = createUpdateWindowDriver({ source: 'packaged', version: '0.5.12', status: async () => '0.5.13', notice: () => null })
  await assert.rejects(noPresenter(action('open'), allowed), /no native ready-notice presenter/)
})

test('CLI grammar and views keep hidden status separate from visible notice actions', () => {
  assert.deepEqual(parseUpdateWindow('update', ['status']), { action: action('status'), json: false })
  assert.deepEqual(parseUpdateWindow('update', ['later', '--version', '0.5.13']), { action: action('later', '0.5.13'), json: false })
  assert.deepEqual(parseUpdateWindow('open', ['update', '--json']), { action: action('open'), json: true })
  assert.throws(() => parseUpdateWindow('update', ['restart', '--force']), /Invalid update operation/)

  const statusView = { screen: 'update', revision: 0, visible: false, focus: null, overlay: null, selection: null,
    update: { op: 'status', source: 'source', version: '0.5.12', readiness: 'unsupported', readyVersion: null,
      sourceState: { localState: 'unknown', localObservedAt: null, previousObservedAt: null, checkedAt: null, current: '0.5.12', newest: null, available: null, cachedInTheWay: null,
        problem: 'No previous source version lookup is available for this checkout; update status does not perform one.', updaterAgent: { id: null, state: 'unknown', run: null } } } }
  assert.equal(isUpdateWindowView(statusView), true)
  const knownAgentUnknown = { ...statusView, update: { ...statusView.update, sourceState: { ...statusView.update.sourceState, updaterAgent: { id: 'a1b2c3d4', state: 'unknown', run: null } } } }
  assert.equal(isUpdateWindowView(knownAgentUnknown), true, 'a known agent remains unknown after its pinned host seat changes')
  const sensitiveError = { ...statusView, update: { ...statusView.update, sourceState: { ...statusView.update.sourceState, problem: 'git fetch https://user:secret@example.test/repo' } } }
  assert.equal(isUpdateWindowView(sensitiveError), false, 'raw Git diagnostics are not permitted in the CLI receipt')
  const hiddenOpen = { ...statusView, update: { op: 'open', source: 'source', version: '0.5.12', result: 'human-handoff', target: null, noticeVersion: null, agentId: null, message: 'No notice.' } }
  assert.equal(isUpdateWindowView(hiddenOpen), false)
})
