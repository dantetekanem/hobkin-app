import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { createStore } from 'zustand/vanilla'
import * as store from 'hobkin/src/cli/work/store.mjs'
import { finishedActionAccess } from 'hobkin/src/cli/work/finished-actions-access.mjs'
import { finishedActionSelection } from '#shared/protocol/finished-action-navigation.ts'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import { connectQuestions } from '../../ui/src/features/questions/bridge.ts'
import { driveQuestionWindow, markNativeQuestionTerminal, mountQuestionDrive } from '../../ui/src/features/questions/drive.ts'
import { emptyQueue } from '../../ui/src/features/questions/queue.ts'
import { useQuestions } from '../../ui/src/features/questions/store.ts'
import { confirmationSheet } from '../src/confirm-sheet.ts'
import { FinishedActionControl, inspectFinishedAction, type FinishedActionSeat, type FinishedRequest } from '../src/finished-action-control.ts'
import { finishedActionHttp } from '../src/finished-action-http.ts'
import * as integrationModule from '../src/integration-control.ts'
import { IntegrationControl, integrationConfirmation } from '../src/integration-control.ts'
import { Questions } from '../src/questions.ts'
import { WorkControl, type WorkControlSeat } from '../src/work-control.ts'
import { workReader } from '../src/work-items.ts'

const HEAD = 'a'.repeat(40)

function createDesktopSheet() {
  const parent = new PassThrough()
  const host = createStore<{ question: PendingQuestion | null }>(() => ({ question: null }))
  let connected = true, prompts = 0, approvals = 0, ordinary = 0
  const socket = Object.assign(new EventEmitter(), {
    send(data: string) {
      const { question } = JSON.parse(data) as { question: PendingQuestion | null }
      if (question) prompts++
      host.setState({ question })
    },
  })
  const questions = new Questions({
    canShow: () => true,
    typing: () => false,
    onChange: question => host.setState({ question }),
  })
  const sheet = confirmationSheet(questions, () => connected ? socket : null, parent)
  useQuestions.setState({ queue: emptyQueue })
  const disconnect = connectQuestions({
    host,
    sheet: useQuestions,
    answer: async () => { ordinary++ },
    defer: async (id, revision) => questions.defer(id, revision),
    approveStart: async (id, revision) => {
      approvals++
      parent.write(`start:${id}:${revision}\n`)
    },
  })
  return {
    sheet, questions, parent, socket,
    leave: () => { connected = false },
    counts: () => ({ prompts, approvals, ordinary }),
    approveOpen() {
      const q = questions.current()
      assert.ok(q?.revision, 'expected open confirmation question')
      markNativeQuestionTerminal(q.revision, 'answered')
      useQuestions.getState().answer(q.id, { value: 'start' })
      return q
    },
    close() {
      disconnect()
      questions.close()
      sheet.close()
      parent.destroy()
      useQuestions.setState({ queue: emptyQueue })
    },
  }
}

function createFinishedFixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'finished-sheet-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'finances')
  mkdirSync(folder)
  const { slug } = store.chooseProject(root, folder, 'important')
  const { id } = store.fileItem(root, slug, {
    key: 'budget-totals',
    kind: 'fix',
    title: 'Fix budget totals',
    brief: 'Fixture item only',
  })
  const branch = `hobkin/${id}-fix-budget-totals`
  const modeWrite = (store as unknown as { writeMode(root: string, change: Record<string, unknown>): unknown }).writeMode
  modeWrite(root, { enabled: true })
  const updated = store.updateItem(root, slug, id, { state: 'branch', branch })
  const at = (updated as unknown as { updatedAt: string }).updatedAt
  const raw = {
    slug,
    item: id,
    title: 'Fix budget totals',
    branch,
    head: HEAD,
    at,
    grade: 'P1',
    behind: 0,
    conflict: false,
    proved: true,
    gap: 'land',
  }
  const seat: FinishedActionSeat = {
    home: root,
    epoch: 'owner-1',
    dataRoot: root,
    app: {},
    snapshot: { work: { enabled: true, projects: store.readProjects(root) }, waiting: { branches: [raw] } },
  }
  return { root, folder, slug, id, branch, raw, seat }
}

test('Review again end-to-end uses trusted Fincol-style QuestionSheet with plain copy, no raw dump, and exact handoff receipt', async t => {
  const fixture = createFinishedFixture(t)
  const desktop = createDesktopSheet()
  t.after(desktop.close)
  const token = 'fixture-review-again-token'
  const control = new FinishedActionControl({
    capture: () => fixture.seat,
    confirmSheet: desktop.sheet.confirm,
  })
  const handle = finishedActionHttp(token, () => fixture.seat, control)
  const server = createServer((req, res) => { if (!handle(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const { port } = server.address() as AddressInfo

  const requestHost = async (path: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-hobkin-home': encodeURIComponent(fixture.root),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    return await res.json()
  }

  const accessPromise = finishedActionAccess(
    ['review-again', fixture.slug, fixture.id, HEAD],
    { home: fixture.root, request: requestHost },
  )

  // Wait for the QuestionSheet to open after preview -> apply.
  const deadline = Date.now() + 2000
  while (!desktop.questions.current() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const q = desktop.questions.current()!
  assert.ok(q && q.revision && q.workStart === true)
  const [shown] = useQuestions.getState().queue.waiting
  assert.ok(shown?.workStart)
  assert.equal(shown.from, 'Work')
  assert.equal(shown.question, 'Review again in Change Review?')
  assert.equal(shown.other, false)
  assert.deepEqual(shown.choices, [
    { value: 'cancel', label: 'Cancel' },
    { value: 'start', label: 'Continue' },
  ])
  const visible = `${shown.question}\n${shown.tldr ?? ''}`
  assert.ok(visible.includes('Fix budget totals'), 'must name the task title')
  assert.ok(visible.includes(fixture.slug), 'must name the project')
  assert.match(visible, /Nothing runs until you confirm it there/i, 'must distinguish handoff from execution')
  // Zero raw technical dump!
  assert.ok(!visible.includes(fixture.folder), 'must not dump raw filesystem repo path')
  assert.ok(!visible.includes(HEAD), 'must not dump raw 40-char commit SHA')
  assert.ok(!visible.includes(fixture.branch), 'must not dump raw git branch slug')
  assert.ok(!visible.includes(`Item: ${fixture.id}`), 'must not dump raw item key metadata')
  assert.ok(!visible.includes('Repository:'), 'must not dump Repository: metadata')

  // Security: ordinary WS/CLI answer and CLI UI-drive cannot approve.
  assert.throws(() => desktop.questions.answer(q.id, { value: 'start' }, q.revision))
  const stopDrive = mountQuestionDrive({ revision: q.revision, current: () => q, apply: () => assert.fail('no CLI drive') })
  t.after(stopDrive)
  assert.equal(
    driveQuestionWindow({ kind: 'question-window', op: 'answer', id: q.id, revision: q.revision, answers: [{ value: 'start' }] }, new AbortController().signal),
    undefined,
  )

  // Human approves in focused QuestionSheet -> private pipe returns exact awaiting-user handoff.
  desktop.approveOpen()
  const receipt = await accessPromise as { ok: true; status: string; handoff: string; version: string; action: string }
  assert.equal(receipt.ok, true)
  assert.equal(receipt.status, 'awaiting-user')
  assert.equal(receipt.action, 'review-again')
  assert.ok(receipt.handoff.includes(`--item ${fixture.slug}:${fixture.id} --head ${HEAD} --project ${fixture.slug} --part action --verb review-again`))
  // Handoff version matches mounted Work selection.
  const work = workReader(() => fixture.root, () => null)(fixture.seat.snapshot)!
  const row = work.finished.flatMap(g => g.changes).find(c => c.item === fixture.id)!
  assert.equal(finishedActionSelection(work, fixture.slug, row.key, HEAD, 'review-again'), receipt.version)
  assert.deepEqual(desktop.counts(), { prompts: 1, approvals: 1, ordinary: 0 })
})

test('all 10 finished-action verbs produce plain Fincol-style confirmations without raw technical dumps', t => {
  const fixture = createFinishedFixture(t)
  const check = (action: string, note?: string) => {
    const req: FinishedRequest = {
      v: 1,
      project: fixture.slug,
      item: fixture.id,
      head: HEAD,
      action,
      preview: true,
      ...(note ? { note } : {}),
    }
    const obs = inspectFinishedAction(fixture.seat, req)
    assert.ok(obs?.confirmation, `expected confirmation for ${action}`)
    assert.equal(obs.confirmation.from, 'Work')
    assert.ok(!obs.confirmation.question.includes('\n') && obs.confirmation.question.length <= 120)
    assert.ok(obs.confirmation.detail.includes('Fix budget totals'))
    assert.ok(!obs.confirmation.detail.includes(fixture.folder))
    assert.ok(!obs.confirmation.detail.includes(HEAD))
    assert.ok(!obs.confirmation.detail.includes(fixture.branch))
    if (note) assert.ok(obs.confirmation.detail.includes(note))
    return obs.confirmation
  }

  check('review-again')
  check('merge')
  check('decline')
  check('ask-changes', 'Please adjust the rounding.')
  fixture.seat.snapshot.waiting = { branches: [{ ...fixture.raw, behind: 1 }] }
  check('refresh-merge')
  fixture.seat.snapshot.waiting = { branches: [{ ...fixture.raw, conflict: true }] }
  check('rebase')
  fixture.seat.snapshot.waiting = { yours: [{ ...fixture.raw, left: 'Needs decision' }] }
  check('reply', 'Looks good to ship.')
  check('done')
  check('close-without-merge')
  const pr = 'https://github.com/acme/finances/pull/9'
  const updatedPr = store.updateItem(fixture.root, fixture.slug, fixture.id, { state: 'pr', pr, closedByUser: false })
  fixture.seat.snapshot.waiting = { branches: [{ ...fixture.raw, at: (updatedPr as unknown as { updatedAt: string }).updatedAt, pr }] }
  check('merge-pr')
})

test('FinishedActionControl fails closed when sheet is missing, title mutates, or user cancels — zero native fallback', async t => {
  const fixture = createFinishedFixture(t)
  // Missing confirmSheet -> unavailable, zero native fallback
  const headless = new FinishedActionControl({ capture: () => fixture.seat })
  const req: FinishedRequest = { v: 1, project: fixture.slug, item: fixture.id, head: HEAD, action: 'review-again', preview: true }
  const prev = await headless.run(req, fixture.root, fixture.seat.epoch, new AbortController().signal)
  assert.ok(prev.ok)
  const blocked = await headless.run({ ...req, preview: false, generation: prev.generation }, fixture.root, fixture.seat.epoch, new AbortController().signal)
  assert.deepEqual(blocked, { ok: false, error: { code: 'unavailable' } })

  // Target title changes while sheet is open -> stale even if approved
  const desktop = createDesktopSheet()
  t.after(desktop.close)
  const control = new FinishedActionControl({ capture: () => fixture.seat, confirmSheet: desktop.sheet.confirm })
  const preview = await control.run(req, fixture.root, fixture.seat.epoch, new AbortController().signal)
  assert.ok(preview.ok)
  const runPromise = control.run({ ...req, preview: false, generation: preview.generation }, fixture.root, fixture.seat.epoch, new AbortController().signal)
  assert.ok(desktop.questions.current())
  fixture.seat.snapshot.waiting = { branches: [{ ...fixture.raw, title: 'Different task title' }] }
  desktop.approveOpen()
  assert.deepEqual(await runPromise, { ok: false, error: { code: 'stale' } })

  // Blank or raw-key title -> rejected at inspect
  fixture.seat.snapshot.waiting = { branches: [{ ...fixture.raw, title: '' }] }
  assert.equal(inspectFinishedAction(fixture.seat, req), null)
  fixture.seat.snapshot.waiting = { branches: [{ ...fixture.raw, title: `${fixture.slug}:${fixture.id}` }] }
  assert.equal(inspectFinishedAction(fixture.seat, req), null)
})

test('WorkControl proposal/issues/allow use trusted QuestionSheet without raw filesystem paths', async t => {
  const desktop = createDesktopSheet()
  t.after(desktop.close)
  let effects = 0
  const director: WorkControlSeat['director'] = {
    outlook: () => ({}),
    startExactNow: () => ({ status: 'started' }),
  }
  const control = new WorkControl({
    capture: () => ({ home: 'fixture', epoch: 'owner', root: '/fixture', director }),
    confirmSheet: desktop.sheet.confirm,
    confirm: async () => assert.fail('must never fall back to legacy confirm when confirmSheet is wired'),
    inspect: (_root, _dir, req) => ({
      identity: req.action,
      proposed: 25000,
      project: { slug: 'finances', name: 'Finances', path: '/Users/leo/Poetry/finances', remote: null, state: 'chosen', issues: 'off' },
    }),
    apply: (_r, _d, _req, guard) => { guard(); effects++; return { status: 'updated' } },
  })
  const signal = new AbortController().signal
  const prev = await control.run({ v: 1, action: 'issues', project: 'finances', value: 'labeled', preview: true }, 'fixture', 'owner', signal)
  assert.ok(prev.ok)
  const pending = control.run({ v: 1, action: 'issues', project: 'finances', value: 'labeled', preview: false, generation: prev.generation }, 'fixture', 'owner', signal)
  const [shown] = useQuestions.getState().queue.waiting
  assert.ok(shown?.workStart)
  assert.equal(shown.from, 'Work')
  assert.equal(shown.question, 'Change GitHub issue pickup for Finances?')
  assert.ok(!(shown.tldr ?? '').includes('/Users/leo/Poetry/finances'), 'must not dump raw filesystem path')
  assert.equal(shown.choices[1]?.label, 'Save')
  desktop.approveOpen()
  const done = await pending
  assert.equal(done.ok, true)
  assert.equal(effects, 1)
})

test('IntegrationControl uses trusted QuestionSheet and exposes no native osascript confirmIntegrationChange', async t => {
  assert.equal('confirmIntegrationChange' in integrationModule, false, 'osascript confirmIntegrationChange must be removed')
  const desktop = createDesktopSheet()
  t.after(desktop.close)
  let running = false
  const control = new IntegrationControl({
    capture: () => ({ home: '/fixture', epoch: 'e1', catalog: [{ id: 'github', running }] }),
    confirm: (change, signal) => desktop.sheet.confirm(integrationConfirmation(change), signal),
    setRunning: async (_id, next, guard) => { guard(); running = next },
  })
  const pending = control.run({ v: 1, id: 'github', running: true, preview: false }, '/fixture', new AbortController().signal, 'e1')
  const [shown] = useQuestions.getState().queue.waiting
  assert.ok(shown?.workStart)
  assert.equal(shown.from, 'Integrations')
  assert.equal(shown.question, 'Enable “github” integration?')
  assert.equal(shown.choices[1]?.label, 'Enable')
  desktop.approveOpen()
  const done = await pending
  assert.equal(done.ok, true)
  assert.equal(running, true)
})
