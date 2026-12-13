import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { WebSocket } from 'ws'
import { APP_ORIGIN } from '../src/access.ts'
import { listen } from '../src/server.ts'
import { UiDrive } from '../src/ui-drive.ts'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { createStore } from 'zustand/vanilla'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import { connectQuestions } from '../../ui/src/features/questions/bridge.ts'
import { driveQuestionWindow, markNativeQuestionTerminal, mountQuestionDrive } from '../../ui/src/features/questions/drive.ts'
import { emptyQueue } from '../../ui/src/features/questions/queue.ts'
import { useQuestions } from '../../ui/src/features/questions/store.ts'
import { Questions } from '../src/questions.ts'
import { WorkControl, type WorkControlSeat } from '../src/work-control.ts'
import { workStartSheet } from '../src/work-start-sheet.ts'

const row = 'item:experiments-todo:ed682b'
const target = { title: 'Fix the login redirect', project: 'Experiments' }

function fixture(shellAvailable = true) {
  const parent = new PassThrough()
  const host = createStore<{ question: PendingQuestion | null }>(() => ({ question: null }))
  const socket = Object.assign(new EventEmitter(), {
    send(data: string) {
      const { question } = JSON.parse(data)
      if (question) prompts++
      host.setState({ question })
    },
  })
  let connected = true, prompts = 0, approvals = 0, native = 0, ordinary = 0
  let current = target
  const starts: string[] = []
  const questions = new Questions({ canShow: () => true, typing: () => false, onChange: question => host.setState({ question }) })
  const sheet = workStartSheet(questions, () => connected ? socket : null, parent)
  const director: WorkControlSeat['director'] = {
    outlook: () => ({}),
    startExactNow(key, guard) { guard(); starts.push(key); return { status: 'started' } },
  }
  const control = new WorkControl({
    capture: () => ({ home: 'fixture', epoch: 'owner', root: '/fixture', director }),
    inspect: () => ({ identity: 1, start: current }),
    confirm: async () => { native++; return true },
    confirmStart: sheet.confirm,
  })
  useQuestions.setState({ queue: emptyQueue })
  const disconnect = connectQuestions({
    host, sheet: useQuestions,
    answer: async () => { ordinary++ },
    defer: async (id, revision) => questions.defer(id, revision),
    approveStart: async (id, revision) => {
      if (!shellAvailable) throw Error('No native handoff')
      approvals++
      parent.write(`start:${id}:${revision}\n`)
    },
  })
  const request = { v: 1, action: 'start-now', row, preview: true } as const
  const run = (generation?: string, signal = new AbortController().signal) => control.run(
    generation ? { ...request, preview: false, generation } : request, 'fixture', 'owner', signal)
  return {
    async preview() { const result = await run(); assert.ok(result.ok); return result.generation },
    run, questions, socket, parent, starts,
    change: () => { current = { ...target, title: 'A different task' } },
    leave: () => { connected = false },
    counts: () => ({ prompts, approvals, native, ordinary }),
    close() { disconnect(); questions.close(); sheet.close(); parent.destroy(); useQuestions.setState({ queue: emptyQueue }) },
  }
}

test('one exact Work question, no command approval or staging, only a trusted Start can dispatch once', async t => {
  const f = fixture()
  t.after(f.close)
  const ticket = await f.preview()
  assert.equal(f.questions.current(), null)
  const result = f.run(ticket)
  const q = f.questions.current()!
  const [shown] = useQuestions.getState().queue.waiting
  assert.ok(q.revision && shown?.workStart)
  assert.equal(shown.other, false)
  assert.deepEqual(shown.choices.map(c => c.label), ['Cancel', 'Start'])
  const text = [shown.from, shown.question, shown.tldr].join(' ')
  assert.ok(text.includes(target.project) && text.includes(target.title) && !text.includes(row))
  assert.match(text, /may start an extra worker/i)
  assert.throws(() => f.questions.answer(q.id, { value: 'start' }, q.revision))
  assert.throws(() => f.questions.answer(q.id, { value: 'start' }))
  const stop = mountQuestionDrive({ revision: q.revision, current: () => q, apply: () => assert.fail('no CLI staging') })
  t.after(stop)
  driveQuestionWindow({ kind: 'question-window', op: 'answer', id: q.id, revision: q.revision, answers: [{ value: 'start' }] }, new AbortController().signal)
  assert.equal((await f.run(ticket)).ok, false)
  assert.equal((await f.run(await f.preview())).ok, false)
  f.parent.write(`start:wrong:${q.revision}\nstart:${q.id}:wrong\n`)
  assert.equal(f.questions.current(), q)
  markNativeQuestionTerminal(q.revision, 'answered')
  useQuestions.getState().answer(q.id, { value: 'start' })
  useQuestions.getState().answer(q.id, { value: 'start' })
  f.parent.write(`start:${q.id}:${q.revision}\n`)
  assert.equal((await result).ok, true)
  assert.deepEqual(f.starts, [row])
  assert.deepEqual(f.counts(), { prompts: 1, approvals: 1, native: 0, ordinary: 0 })
  assert.equal(f.questions.current(), null)
})

for (const action of ['cancel', 'dismiss', 'idle', 'synthetic', 'stale gesture', 'abort', 'disconnect', 'pipe closed', 'host closed', 'changed target', 'window replaced']) {
  test(`Work sheet fails closed: ${action}`, async t => {
    const f = fixture()
    t.after(f.close)
    const abort = new AbortController()
    const result = f.run(await f.preview(), abort.signal)
    const q = f.questions.current()!
    assert.ok(q.revision)
    const ui = useQuestions.getState()
    if (action === 'cancel') {
      markNativeQuestionTerminal(q.revision, 'answered')
      ui.answer(q.id, { value: 'cancel' })
    } else if (action === 'dismiss') ui.defer(q.id)
    else if (action === 'idle') ui.tick(30_000, false)
    else if (action === 'synthetic' || action === 'stale gesture') {
      if (action === 'stale gesture') markNativeQuestionTerminal('old', 'answered')
      ui.answer(q.id, { value: 'start' })
    } else if (action === 'abort') abort.abort()
    else if (action === 'disconnect') f.socket.emit('close')
    else if (action === 'pipe closed') f.parent.end()
    else if (action === 'host closed') f.questions.close()
    else if (action === 'changed target') f.change()
    else f.leave()
    if (action !== 'pipe closed') f.parent.write(`start:${q.id}:${q.revision}\n`)
    assert.equal((await result).ok, false)
    assert.deepEqual(f.starts, [])
    assert.deepEqual(f.counts(), { prompts: 1, approvals: 0, native: 0, ordinary: 0 })
    assert.equal(f.questions.current(), null)
    assert.deepEqual(useQuestions.getState().queue.deferred, [], 'a Start never waits in Action Items')
  })
}

test('a missing native handoff cancels the sheet instead of retrying through a command', async t => {
  const f = fixture(false)
  t.after(f.close)
  const result = f.run(await f.preview())
  const q = f.questions.current()!
  markNativeQuestionTerminal(q.revision!, 'answered')
  useQuestions.getState().answer(q.id, { value: 'start' })
  assert.equal((await result).ok, false)
  assert.deepEqual(f.starts, [])
  assert.deepEqual(f.counts(), { prompts: 1, approvals: 0, native: 0, ordinary: 0 })
  assert.equal(f.questions.current(), null)
})

test('only the current desktop receives a Work question; a second seat cancels it without replay', async t => {
  const drive = new UiDrive({ root: process.cwd(), captureEpoch: () => 'epoch' })
  const questions = new Questions({ canShow: () => true, typing: () => false, onChange: () => assert.fail('private question broadcast') })
  const parent = new PassThrough()
  const sheet = workStartSheet(questions, () => drive.questionWindow(), parent)
  const server = await listen({ port: 0, dev: false, token: 'fixture', origins: [APP_ORIGIN], onConnection(socket, request) {
    drive.open(socket, request.url)
    sheet.windowChanged()
  } })
  const connect = async (suffix: string) => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/?token=fixture${suffix}`, { origin: APP_ORIGIN })
    await once(socket, 'open')
    return socket
  }
  t.after(async () => { sheet.close(); drive.close(); parent.destroy(); await server.close() })
  const other = await connect('')
  const heard: unknown[] = []
  other.on('message', data => heard.push(data))
  assert.equal(drive.questionWindow(), null)
  const desktop = await connect('&ui=1')
  const ask = once(desktop, 'message')
  const result = sheet.confirm(target, AbortSignal.timeout(2000))
  const q = JSON.parse(String((await ask)[0])).question
  assert.equal(q.workStart, true)
  const closed = once(desktop, 'message')
  await connect('&ui=1')
  assert.equal(JSON.parse(String((await closed)[0])).question, null)
  assert.equal(await result, false)
  assert.deepEqual(heard, [])
  assert.equal(drive.questionWindow(), null)
})

test('a busy sheet keeps its question and a cancelled revision cannot approve a later ask', async t => {
  const f = fixture()
  t.after(f.close)
  const other = f.questions.ask({ question: 'Continue?', choices: [{ label: 'Yes', value: 'yes' }], whenQuiet: true })
  const before = f.questions.current()!
  assert.equal((await f.run(await f.preview())).ok, false)
  assert.equal(f.questions.current(), before)
  f.questions.answer(before.id, { value: 'yes' }, before.revision)
  assert.equal(await other, 'yes')
  const first = f.run(await f.preview())
  const old = f.questions.current()!
  useQuestions.getState().defer(old.id)
  assert.equal((await first).ok, false)
  const second = f.run(await f.preview())
  const current = f.questions.current()!
  f.parent.write(`start:${old.id}:${old.revision}\nstart:${current.id}:${current.revision}:extra\n`)
  assert.equal(f.questions.current(), current)
  useQuestions.getState().defer(current.id)
  assert.equal((await second).ok, false)
  assert.deepEqual(f.starts, [])
})

test('no main window means no Work sheet, no native fallback and no dispatch', async t => {
  const f = fixture()
  t.after(f.close)
  f.leave()
  assert.equal((await f.run(await f.preview())).ok, false)
  assert.deepEqual(f.starts, [])
  assert.deepEqual(f.counts(), { prompts: 0, approvals: 0, native: 0, ordinary: 0 })
})
