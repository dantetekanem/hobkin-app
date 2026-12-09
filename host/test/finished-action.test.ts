import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import * as store from 'hobkin/src/cli/work/store.mjs'
import { parseFinishedAction, finishedActionAccess } from 'hobkin/src/cli/work/finished-actions-access.mjs'
import { FinishedActionControl, inspectFinishedAction, type FinishedRequest, type FinishedActionSeat } from '../src/finished-action-control.ts'
import { finishedActionHttp } from '../src/finished-action-http.ts'
import { workReader } from '../src/work-items.ts'
import { homeEvidence, workHandlers, type WorkApp } from '../src/work.ts'
import { finishedActionSelection } from '#shared/protocol/finished-action-navigation.ts'
import { runCommand } from '../src/commands.ts'
import * as controls from 'hobkin/src/cli/work/controls.mjs'
import { readWaiting } from 'hobkin/src/cli/pending-read.mjs'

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

test('official PR preview matches the native wire and exact action guard without borrowing Home eligibility', async t => {
  const root = mkdtempSync(join(tmpdir(), 'finished-pr-action-')), folder = join(root, 'web')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(folder)
  const { slug } = store.chooseProject(root, folder, 'important')
  const { id } = store.fileItem(root, slug, { key: 'fixture', kind: 'fix', title: 'Fixture', brief: 'Fixture only' })
  const branch = `hobkin/${id}-fixture`, pr = 'https://github.com/acme/web/pull/17'
  store.updateItem(root, slug, id, { state: 'pr', branch, pr, proof: 'Fixture proof' } as never)
  const modeWrite = (store as unknown as { writeMode(root: string, change: Record<string, unknown>): unknown }).writeMode
  modeWrite(root, { enabled: true })
  writeFileSync(join(root, 'work', 'unmerged.json'), JSON.stringify({ at: new Date().toISOString(), projects: { [slug]: { open: [{ kind: 'pr', branch, url: pr, sha: head, diffBase: '0'.repeat(40), homeActionable: true, behind: 0, conflict: false, heldBy: [], size: { additions: 12, deletions: 2, files: 2 } }] } } }))
  const { actOnExactFinished } = controls as unknown as { actOnExactFinished(root: string, action: unknown, slug: unknown, id: unknown, pin: unknown, options: { compare: () => Promise<{ head: string; status: string }> }): Promise<unknown> }
  let open = false, confirms = 0, compared = 0, epoch = 'owner'
  let changeDuringRead = () => ({ head, status: 'pending' })
  const app: WorkApp = {
    refresh: async () => {},
    workAction: async (action, slug, id, pin) => actOnExactFinished(root, action, slug, id, pin, { compare: async () => {
      compared++
      return changeDuringRead()
    } }),
  }
  const seat: FinishedActionSeat = { home: root, epoch, dataRoot: root, app, snapshot: { work: { enabled: true, projects: store.readProjects(root) }, waiting: readWaiting(root) } }
  const reader = workReader(() => root, () => 'https://github.com/acme/web.git')
  const wire = () => JSON.parse(JSON.stringify(homeEvidence(reader(seat.snapshot), (url, revision) => open && url === pr && revision === head))) as NonNullable<ReturnType<typeof reader>>
  const card = () => wire().finished.flatMap(group => group.changes).find(change => change.item === id)!
  const control = new FinishedActionControl({ capture: () => ({ ...seat, epoch }), confirm: async () => { confirms++; return true } })
  const intent: FinishedRequest = { ...request, project: slug, item: id, action: 'decline' }
  const preview = await control.run(intent, root, epoch, signal())
  assert.ok(preview.ok)
  const handoff = await control.run({ ...intent, generation: preview.generation, preview: false }, root, epoch, signal())
  assert.ok(handoff.ok && 'handoff' in handoff)
  assert.equal(confirms, 1)
  assert.equal(card().homeActionable, false)
  assert.equal(finishedActionSelection(wire(), slug, card().key, head, 'decline'), handoff.version, 'native wire must accept the official version even without fresh Home evidence')
  open = true
  assert.equal(card().homeActionable, true)
  assert.equal(finishedActionSelection(wire(), slug, card().key, head, 'decline'), handoff.version)
  const row = card()
  const pin = { slug, item: id, action: 'decline', head, at: row.at, branch, pr, nativeIdentity: row.nativeIdentity, version: handoff.version, ownerEpoch: epoch, home: root }
  const handlers = workHandlers({ app: () => app, root: () => root, capture: () => ({ app, home: root, epoch, work: wire() }) })
  // Relevant projection changes still fail native selection and host dispatch before VCS reads.
  const original = seat.snapshot
  for (const edit of [{ head: 'b'.repeat(40) }, { branch: 'different' }, { pr: 'https://github.com/acme/web/pull/18' }, { conflict: true }, { proof: 'replacement' }]) {
    const waiting = original.waiting as { branches: Record<string, unknown>[] }
    seat.snapshot = { ...original, waiting: { ...waiting, branches: waiting.branches.map(row => ({ ...row, ...edit })) } }
    assert.notEqual(finishedActionSelection(wire(), slug, row.key, head, 'decline'), handoff.version)
    assert.equal((await runCommand(handlers, 'work.change', pin)).ok, false)
  }
  seat.snapshot = { ...original, work: { enabled: false, projects: store.readProjects(root) } }
  assert.equal((await runCommand(handlers, 'work.change', pin)).ok, false)
  assert.equal(compared, 0)
  // Owner, readiness, or head changes during the actual final guard's fake VCS comparison must refuse the write too.
  seat.snapshot = original
  for (const change of [() => { epoch = 'replacement'; return { head, status: 'pending' } }, () => ({ head: 'c'.repeat(40), status: 'pending' }), () => ({ head, status: 'unknown' }), () => { seat.snapshot = { ...original, work: { enabled: false, projects: store.readProjects(root) } }; return { head, status: 'pending' } }]) {
    changeDuringRead = change
    assert.equal((await runCommand(handlers, 'work.change', pin)).ok, false)
    assert.equal(store.readItems(root, slug)[0]!.state, 'pr')
    epoch = 'owner'; seat.snapshot = original
  }
  assert.equal(compared, 4)
  changeDuringRead = () => ({ head, status: 'pending' }); open = false
  assert.equal((await runCommand(handlers, 'work.change', pin)).ok, true)
  assert.equal(compared, 5)
  assert.equal(store.readItems(root, slug)[0]!.state, 'declined')

  // The host reader may retain the same snapshot during an async VCS read, so also exercise
  // changes to real stored identity that the runtime independently checks before writing.
  for (const mutate of [() => store.updateItem(root, slug, id, { title: 'Changed by another owner' } as never), () => store.setProjectPriority(root, slug, 'low')]) {
    store.updateItem(root, slug, id, { state: 'pr', closedByUser: false })
    seat.snapshot = { ...original, work: { enabled: true, projects: store.readProjects(root) }, waiting: readWaiting(root) }
    const before = await control.run(intent, root, epoch, signal())
    assert.ok(before.ok)
    const approved = await control.run({ ...intent, generation: before.generation, preview: false }, root, epoch, signal())
    assert.ok(approved.ok && 'handoff' in approved)
    const currentRow = card()
    assert.equal(finishedActionSelection(wire(), slug, currentRow.key, head, 'decline'), approved.version)
    changeDuringRead = () => { mutate(); return { head, status: 'pending' } }
    assert.equal((await runCommand(handlers, 'work.change', { ...pin, at: currentRow.at, nativeIdentity: currentRow.nativeIdentity, version: approved.version })).ok, false)
    assert.equal(store.readItems(root, slug)[0]!.state, 'pr')
  }
  assert.equal(compared, 7)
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
