import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkArguments } from '#shared/commands/registry.ts'
import type { QuotaWait } from '#shared/protocol/snapshot.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, type HostState } from '../src/lib/host/state.ts'
import { canCancelQuotaWait, quotaWaitView, quotaWaitsFor, requestQuotaCancel } from '../src/features/chat/quota-wait.ts'

const now = Date.UTC(2027, 1, 3, 15, 0)
const main: QuotaWait = { id: 'quota-1', conversation: 'main', run: 'turn-1', resetAt: now + 65_001, status: 'waiting' }
const agent: QuotaWait = { ...main, id: 'quota-2', conversation: '1234abcd', run: 'turn-2', status: 'blocked' }
const host: HostState = {
  ...initialHostState, home: '/fake/home', snapshotReady: true, link: 'open', epoch: 1,
  owner: { state: 'live', limits: { images: 4, imageBytes: 1 } },
  snapshot: { connection: 'connected', quotaWaits: [main, agent] },
}

test('only a fresh live snapshot supplies quota waits for the exact conversation', () => {
  assert.deepEqual(quotaWaitsFor(host, 'main'), [main])
  assert.deepEqual(quotaWaitsFor(host, agent.conversation), [agent])
  assert.deepEqual(quotaWaitsFor(host, '87654321'), [])
  assert.deepEqual(quotaWaitsFor(host, `durable:${agent.conversation}`), [])
  const lost = applyLink(host, 'lost')
  assert.deepEqual(quotaWaitsFor(lost, 'main'), [])
  const reconnect = applyHostMessage(lost, {
    type: 'hello', protocol: 1, home: '/next/home', owner: host.owner!, model: 'scripted', signIn: { status: 'unknown' }, models: null, viewState: null,
  })
  assert.deepEqual(quotaWaitsFor(reconnect, 'main'), [])
  assert.deepEqual(quotaWaitsFor(applyHostMessage(reconnect, { type: 'state', reset: true, rev: 1 }), 'main'), [])
  assert.deepEqual(quotaWaitsFor({ ...host, snapshot: { ...host.snapshot, connection: 'offline' } }, 'main'), [])
  assert.deepEqual(quotaWaitsFor(applyHostMessage(host, { type: 'state', rev: 2, unset: ['quotaWaits'] }), 'main'), [])
})

test('fake time keeps the countdown honest at and after reset without claiming the run resumed', () => {
  const first = quotaWaitView(main, now)
  assert.equal(first.countdown, '1 min 6 sec')
  assert.equal(first.resetAt, main.resetAt)
  assert.equal(quotaWaitView(main, now + 65_000).countdown, '1 sec')
  const due = quotaWaitView(main, now + 65_001)
  assert.equal(due.countdown, null)
  assert.match(due.status, /waiting for the host/i)
  assert.deepEqual(quotaWaitView(main, now + 90_000), due)
  assert.equal(quotaWaitView({ ...main, resetAt: null }, now).countdown, null)
  assert.equal(quotaWaitView({ ...main, resetAt: Infinity }, now).resetAt, null)
})

test('blocked and terminal statuses do not promise a timed retry', () => {
  assert.match(quotaWaitView(agent, now).status, /availability or approval/i)
  for (const status of ['unknown', 'exhausted', 'unsafe'] as const) {
    const view = quotaWaitView({ ...main, status }, now)
    assert.equal(view.resetAt, null)
    assert.equal(view.countdown, null)
    assert.match(view.status, /won’t retry/i)
  }
})

test('cancellation needs the live exact wait and the same host epoch', () => {
  assert.deepEqual(checkArguments('quota.cancel', { id: main.id }), { ok: true })
  assert.equal(checkArguments('quota.cancel', { id: main.id, run: main.run }).ok, false)
  assert.equal(canCancelQuotaWait(host, host.epoch, main), true)
  assert.equal(canCancelQuotaWait(host, host.epoch, agent), true)
  assert.equal(canCancelQuotaWait(host, host.epoch + 1, main), false)
  assert.equal(canCancelQuotaWait(applyLink(host, 'lost'), host.epoch, main), false)
  assert.equal(canCancelQuotaWait(host, host.epoch, { ...main, run: 'other-run' }), false)
  assert.equal(canCancelQuotaWait(host, host.epoch, { ...main, conversation: agent.conversation }), false)
  const terminal = { ...main, status: 'unsafe' } as const
  assert.equal(canCancelQuotaWait({ ...host, snapshot: { quotaWaits: [terminal] } }, host.epoch, main), false)
})

test('a cancel click sends only the selected wait id and never dispatches from a stale frame', async (t) => {
  const previous = hostStore.getState()
  const sent: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: string, args: unknown) => {
    sent.push({ name, args })
    return { cancelled: true }
  })
  try {
    hostStore.setState(host, true)
    assert.deepEqual(await requestQuotaCancel(host.epoch, agent), { cancelled: true })
    hostStore.setState(applyLink(host, 'lost'), true)
    assert.equal(requestQuotaCancel(host.epoch, agent), null)
    hostStore.setState({ ...host, epoch: host.epoch + 1 }, true)
    assert.equal(requestQuotaCancel(host.epoch, agent), null)
    assert.deepEqual(sent, [{ name: 'quota.cancel', args: { id: agent.id } }])
  } finally {
    hostStore.setState(previous, true)
  }
})
