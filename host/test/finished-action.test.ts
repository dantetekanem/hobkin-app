import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import * as store from 'hobkin/src/cli/work/store.mjs'
import { parseFinishedAction, finishedActionAccess } from 'hobkin/src/cli/work/finished-actions-access.mjs'
import { FinishedActionControl, inspectFinishedAction, type FinishedRequest, type FinishedActionSeat } from '../src/finished-action-control.ts'
import { finishedActionHttp } from '../src/finished-action-http.ts'

const head = 'a'.repeat(40)
const signal = () => new AbortController().signal
const request: FinishedRequest = { v: 1, project: 'web', item: 'abc123', head, action: 'refresh-merge', preview: true }
const fail = (code: string) => ({ ok: false, error: { code } })
function fixture() {
  const seat: FinishedActionSeat = { home: 'fixture', epoch: 'owner', app: {}, dataRoot: 'fixture', snapshot: {} }
  let version = 0, time = 0, approved = true, confirmations = 0
  let onConfirm = (_signal: AbortSignal) => {}
  const control = new FinishedActionControl({ capture: () => seat, now: () => time,
    inspect: () => ({ identity: version, version: 'b'.repeat(64), label: 'Refresh and merge', effect: 'Request, not merge', workEnabled: true, prompt: 'Exact native handoff fixture' }),
    confirm: async (_prompt, signal) => { confirmations++; onConfirm(signal); return approved },
  })
  return { control, approve: (yes: boolean) => { approved = yes }, change: () => { version++ }, expire: () => { time += 60_001 }, onConfirm: (fn: typeof onConfirm) => { onConfirm = fn }, count: () => confirmations }
}
async function preview(f: ReturnType<typeof fixture>, intent = request) {
  const result = await f.control.run(intent, 'fixture', 'owner', signal())
  assert.ok(result.ok)
  assert.equal(result.status, 'preview')
  return { ...intent, preview: false, generation: result.generation }
}
test('native finished handoff is explicit, one exact immutable acknowledgment, never a run or merge', async () => {
  const f = fixture()
  const apply = await preview(f)
  assert.equal(f.count(), 0)
  const accepted = await f.control.run(apply, 'fixture', 'owner', signal())
  assert.ok(accepted.ok)
  assert.equal(accepted.status, 'awaiting-user')
  assert.ok('handoff' in accepted)
  assert.equal(accepted.handoff, `hobkin open work --section finished --item web:abc123 --head ${head} --project web --part action --verb refresh-merge --version ${'b'.repeat(64)} --expires 60000 --home 'fixture'`)
  assert.deepEqual(await f.control.run(apply, 'fixture', 'owner', signal()), fail('stale'))
  assert.equal(f.count(), 1)
})
test('rejected, expired, edited, cancelled and stale confirmations consume their ticket', async () => {
  for (const reason of ['rejected', 'expired', 'edited', 'cancelled', 'stale']) {
    const f = fixture(), apply = await preview(f)
    const cancel = new AbortController()
    if (reason === 'rejected') f.approve(false)
    else if (reason === 'expired') f.expire()
    else if (reason === 'cancelled') f.onConfirm(() => cancel.abort())
    else if (reason === 'stale') f.onConfirm(f.change)
    const changed = reason === 'edited' ? { ...apply, head: 'b'.repeat(40) } : apply
    assert.deepEqual(await f.control.run(changed, 'fixture', 'owner', cancel.signal), fail(['rejected', 'cancelled'].includes(reason) ? 'cancelled' : 'stale'))
    assert.deepEqual(await f.control.run(apply, 'fixture', 'owner', signal()), fail('stale'))
  }
})

test('the real mounted Work projection gates each verb, exact note reply, and ambiguous stack', t => {
  const root = mkdtempSync(join(tmpdir(), 'finished-action-')), folder = join(root, 'web')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(folder)
  const { slug } = store.chooseProject(root, folder, 'important')
  const { id } = store.fileItem(root, slug, { key: 'fixture', kind: 'fix', title: 'Fixture', brief: 'Fixture only' })
  const branch = `hobkin/${id}-fixture`
  const modeWrite = (store as unknown as { writeMode(root: string, change: Record<string, unknown>): unknown }).writeMode
  const updated = store.updateItem(root, slug, id, { state: 'branch', branch })
  const at = (updated as unknown as { updatedAt: string }).updatedAt
  const raw = { slug, item: id, title: 'Fixture', branch, head, at, grade: 'P1', behind: 0, conflict: false, proved: true, gap: 'land' }
  const seat: FinishedActionSeat = { home: root, epoch: 'one', dataRoot: root, app: {}, snapshot: { work: { enabled: false }, waiting: { branches: [raw] } } }
  modeWrite(root, { enabled: false })
  const inspect = (action: string, note?: string) => inspectFinishedAction(seat, { ...request, project: slug, item: id, action, ...(note ? { note } : {}) })
  assert.ok(inspect('merge'))
  assert.ok(inspect('review-again'))
  assert.ok(inspect('decline'))
  assert.match(inspect('ask-changes', 'Please adjust this')!.effect, /Work-off/)
  assert.equal(inspect('reply', 'answer'), null)
  assert.equal(inspect('merge-pr'), null)
  assert.equal(inspect('refresh-merge'), null)
  assert.equal(inspect('done'), null)
  assert.equal(inspect('close-without-merge'), null)
  assert.equal(inspect('rebase'), null)
  modeWrite(root, { enabled: true })
  seat.snapshot.work = { enabled: true }
  assert.match(inspect('ask-changes', 'Please adjust this')!.effect, /to Work/)
  seat.snapshot.waiting = { branches: [{ ...raw, behind: 1 }] }
  assert.ok(inspect('refresh-merge'))
  seat.snapshot.waiting = { branches: [{ ...raw, conflict: true }] }
  assert.ok(inspect('rebase'))
  seat.snapshot.waiting = { branches: [{ ...raw, stack: { id, layer: 1, of: 2, name: null, base: null, below: null } }] }
  assert.equal(inspect('merge'), null)
  seat.snapshot.waiting = { yours: [{ ...raw, left: 'A question for you' }] }
  assert.ok(inspect('reply', 'answer'))
  assert.ok(inspect('done'))
  assert.ok(inspect('close-without-merge'))
  assert.equal(inspect('ask-changes', 'not a reply'), null)
  store.updateItem(root, slug, id, { state: 'declined' })
  assert.equal(inspect('done'), null)
  const pr = 'https://github.com/acme/web/pull/1'
  const updatedPr = store.updateItem(root, slug, id, { state: 'pr', pr, closedByUser: false })
  const prRow = { ...raw, at: (updatedPr as unknown as { updatedAt: string }).updatedAt, pr }
  seat.snapshot.waiting = { branches: [prRow] }
  assert.ok(inspect('merge-pr'))
  assert.equal(inspect('merge'), null)
  const prior = inspect('merge-pr')
  seat.snapshot.waiting = { branches: [{ ...prRow, head: 'b'.repeat(40) }] }
  assert.ok(prior)
  assert.equal(inspect('merge-pr'), null, 'no fallback to the new head')
})

test('CLI closed grammar and receipt rejects changed target without retry', async () => {
  assert.throws(() => parseFinishedAction(['merge', 'web', 'abc', 'abcd']))
  assert.throws(() => parseFinishedAction(['review-again', 'web', 'abc', head, '--note', 'not an argument']))
  assert.throws(() => parseFinishedAction(['reply', 'web', 'abc', head]))
  let calls = 0
  await assert.rejects(finishedActionAccess(['merge', 'web', 'abc', head], { home: 'fixture', request: async () => { calls++; return { ok: true, home: 'fixture', head: 'b'.repeat(40) } } }), /receipt/)
  assert.equal(calls, 1)
})

test('finished action HTTP rejects forged approval, foreign origins, and replay; native denial has no effect', async () => {
  const f = fixture()
  f.approve(false)
  const seat: FinishedActionSeat = { home: 'fixture', epoch: 'owner', dataRoot: 'fixture', app: {}, snapshot: {} }
  const handle = finishedActionHttp('disposable-test-token', () => seat, f.control)
  const server = createServer((req, res) => { if (!handle(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/work/finished/action`
    const post = (body: unknown, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { authorization: 'Bearer disposable-test-token', 'x-hobkin-home': 'fixture', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    assert.equal((await post(request, { origin: 'https://example.test' })).status, 403)
    assert.equal((await post(request, { authorization: 'Bearer wrong' })).status, 401)
    assert.equal((await post(request, { 'x-hobkin-home': 'wrong' })).status, 409)
    assert.equal((await post({ ...request, approved: true })).status, 400)
    const response = await post(request)
    assert.equal(response.status, 200)
    const { generation } = await response.json() as { generation: string }
    const apply = { ...request, preview: false, generation }
    assert.equal((await post(apply)).status, 409)
    assert.equal((await post(apply)).status, 409)
    assert.equal(f.count(), 1)
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})

test('CLI accepts the exact confirmed receipt from the controller and pins version, expiry and home', async () => {
  const f = fixture()
  const result = await finishedActionAccess(['refresh-merge', 'web', 'abc123', head], { home: 'fixture', request: async (_path, body) => f.control.run(body, 'fixture','owner',signal()) }) as { status: string; handoff: string }
  assert.equal(result.status, 'awaiting-user')
  assert.match(result.handoff, /--verb refresh-merge --version b{64} --expires 60000 --home 'fixture'$/)
  for (const field of ['version','expires','handoff','workEnabled','label','effect']) {
    const f = fixture()
    await assert.rejects(finishedActionAccess(['refresh-merge','web','abc123',head], {home:'fixture',request:async (_path,body) => {
      const response = await f.control.run(body,'fixture','owner',signal())
      return body.preview ? response : {...response,[field]:'forged'}
    }}), /receipt|handoff/)
  }
})
