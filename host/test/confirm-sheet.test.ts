import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { createStore } from 'zustand/vanilla'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import { connectQuestions } from '../../ui/src/features/questions/bridge.ts'
import { driveQuestionWindow, markNativeQuestionTerminal, mountQuestionDrive } from '../../ui/src/features/questions/drive.ts'
import { emptyQueue } from '../../ui/src/features/questions/queue.ts'
import { useQuestions } from '../../ui/src/features/questions/store.ts'
import { APP_ORIGIN } from '../src/access.ts'
import { confirmationSheet, formatConfirmationPrompt, type SheetConfirmation } from '../src/confirm-sheet.ts'
import { Questions } from '../src/questions.ts'
import { listen } from '../src/server.ts'
import { UiDrive } from '../src/ui-drive.ts'

function sheetFixture(shellAvailable = true) {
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
      if (!shellAvailable) throw Error('No native handoff')
      approvals++
      parent.write(`start:${id}:${revision}\n`)
    },
  })
  return {
    sheet, questions, socket, parent, host,
    leave: () => { connected = false },
    counts: () => ({ prompts, approvals, ordinary }),
    close() {
      disconnect()
      questions.close()
      sheet.close()
      parent.destroy()
      useQuestions.setState({ queue: emptyQueue })
    },
  }
}

test('confirmationSheet renders plain Fincol-style question with custom source and approve verb, and requires trusted pipe approval', async t => {
  const f = sheetFixture()
  t.after(f.close)
  const spec: SheetConfirmation = {
    from: 'Work',
    question: 'Review again in Change Review?',
    detail: '“Fix budget totals” in Finances.\nOpens Review again in Work for Change Review. Nothing runs until you confirm it there.',
    approveLabel: 'Continue',
  }
  const pending = f.sheet.confirm(spec, new AbortController().signal)
  const q = f.questions.current()!
  assert.ok(q.revision && q.workStart === true)
  const [shown] = useQuestions.getState().queue.waiting
  assert.ok(shown?.workStart)
  assert.equal(shown.from, 'Work')
  assert.equal(shown.question, 'Review again in Change Review?')
  assert.equal(shown.tldr, spec.detail)
  assert.equal(shown.other, false)
  assert.deepEqual(shown.choices, [
    { value: 'cancel', label: 'Cancel' },
    { value: 'start', label: 'Continue' },
  ])
  // Ordinary WebSocket/CLI answer cannot approve.
  assert.throws(() => f.questions.answer(q.id, { value: 'start' }, q.revision))
  assert.throws(() => f.questions.answer(q.id, { value: 'start' }))
  // CLI UI-drive staging/open/submit cannot touch a confirmation sheet.
  const stopDrive = mountQuestionDrive({ revision: q.revision, current: () => q, apply: () => assert.fail('no CLI staging') })
  t.after(stopDrive)
  assert.equal(
    driveQuestionWindow({ kind: 'question-window', op: 'answer', id: q.id, revision: q.revision, answers: [{ value: 'start' }] }, new AbortController().signal),
    undefined,
  )
  // Malformed or mismatched pipe frames are ignored.
  f.parent.write(`approve:${q.id}:${q.revision}\nstart:wrong:${q.revision}\nstart:${q.id}:wrong\nstart:${q.id}:${q.revision}:extra\n`)
  assert.equal(f.questions.current(), q)
  // Concurrent confirmation request fails closed without creating a duplicate prompt.
  await assert.rejects(
    f.sheet.confirm({ from: 'Integrations', question: 'Enable “github”?', detail: 'Starts it.' }, new AbortController().signal),
    /No single Hobkin window available/,
  )
  assert.equal(f.questions.current(), q)
  // Trusted human approval completes once.
  markNativeQuestionTerminal(q.revision, 'answered')
  useQuestions.getState().answer(q.id, { value: 'start' })
  assert.equal(await pending, true)
  assert.deepEqual(f.counts(), { prompts: 1, approvals: 1, ordinary: 0 })
  assert.equal(f.questions.current(), null)
})

test('confirmationSheet never clobbers an open ordinary question and fails closed when unavailable or cancelled', async t => {
  const f = sheetFixture()
  t.after(f.close)
  const fincol = f.questions.ask({
    from: 'Morning Fincol',
    question: 'Collect balances now?',
    tldr: 'Ready. Complete Touch ID after confirming.',
    choices: [{ label: 'Not today', value: 'no' }, { label: 'Yes', value: 'yes' }],
    whenQuiet: true,
  })
  const open = f.questions.current()!
  await assert.rejects(
    f.sheet.confirm({ from: 'Work', question: 'Review again in Change Review?', detail: '“Fix” in Finances.' }, new AbortController().signal),
    /unavailable/i,
  )
  assert.equal(f.questions.current(), open)
  f.questions.answer(open.id, { value: 'yes' }, open.revision)
  assert.equal(await fincol, 'yes')

  // Already-aborted signal returns false without prompting.
  const aborted = new AbortController()
  aborted.abort()
  assert.equal(await f.sheet.confirm({ from: 'Work', question: 'Start?', detail: 'Task' }, aborted.signal), false)

  // Missing desktop window throws without prompting.
  f.leave()
  await assert.rejects(
    f.sheet.confirm({ from: 'Work', question: 'Start?', detail: 'Task' }, new AbortController().signal),
    /No single Hobkin window available/,
  )
  assert.deepEqual(f.counts(), { prompts: 0, approvals: 0, ordinary: 0 })
})

test('bridge never sends an ordinary WS answer for a stale trusted confirmation after host clears it', async t => {
  const f = sheetFixture()
  t.after(f.close)
  const pending = f.sheet.confirm(
    { from: 'Integrations', question: 'Enable “github”?', detail: 'Starts it.', approveLabel: 'Enable' },
    new AbortController().signal,
  )
  const q = f.questions.current()!
  // Simulate host clearing before UI processes a stale answer attempt on the same revision.
  f.host.setState({ question: null })
  markNativeQuestionTerminal(q.revision!, 'answered')
  useQuestions.getState().answer(q.id, { value: 'start' })
  f.questions.defer(q.id, q.revision)
  assert.equal(await pending, false)
  assert.equal(f.counts().ordinary, 0)
  assert.equal(f.counts().approvals, 0)
  assert.deepEqual(useQuestions.getState().queue.deferred, [])
})

test('real WebSocket desktop window receives private confirmation; non-UI sockets hear nothing; second UI seat cancels it', async t => {
  const drive = new UiDrive({ root: process.cwd(), captureEpoch: () => 'epoch-1' })
  const questions = new Questions({
    canShow: () => true,
    typing: () => false,
    onChange: () => assert.fail('private confirmation must never broadcast'),
  })
  const parent = new PassThrough()
  const sheet = confirmationSheet(questions, () => drive.questionWindow(), parent)
  const server = await listen({
    port: 0,
    dev: false,
    token: 'fixture-token',
    origins: [APP_ORIGIN],
    onConnection(socket, request) {
      drive.open(socket, request.url)
      sheet.windowChanged()
      socket.on('close', () => sheet.windowChanged())
    },
  })
  const connect = async (suffix: string) => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/?token=fixture-token${suffix}`, { origin: APP_ORIGIN })
    await once(socket, 'open')
    return socket
  }
  t.after(async () => {
    sheet.close()
    drive.close()
    parent.destroy()
    await server.close()
  })
  const bystander = await connect('')
  const heard: unknown[] = []
  bystander.on('message', data => heard.push(data))
  const desktop = await connect('&ui=1')
  const received = once(desktop, 'message')
  const result = sheet.confirm(
    { from: 'Integrations', question: 'Disable “github”?', detail: 'Stops this integration inside Hobkin.', approveLabel: 'Disable' },
    AbortSignal.timeout(2000),
  )
  const payload = JSON.parse(String((await received)[0])) as { type: string; question: PendingQuestion }
  assert.equal(payload.type, 'ask')
  assert.equal(payload.question.workStart, true)
  assert.equal(payload.question.from, 'Integrations')
  assert.equal(payload.question.choices[1]?.label, 'Disable')
  // Second UI window opens -> cancels cleanly without replay.
  const closed = once(desktop, 'message')
  await connect('&ui=1')
  assert.equal((JSON.parse(String((await closed)[0])) as { question: unknown }).question, null)
  assert.equal(await result, false)
  assert.deepEqual(heard, [])
})

test('formatConfirmationPrompt turns legacy prompts and JSON payloads into clean Fincol-style single-line headings and readable details', () => {
  // Pure JSON receipt (review/verdict-operator.ts remove-review)
  const removeReview = formatConfirmationPrompt('Change Review', JSON.stringify({
    id: 'local:finances:37f192',
    verdict: 'remove-review',
    head: 'a'.repeat(40),
    comments: ['rename it'],
  }, null, 2), { approveLabel: 'Confirm' })
  assert.equal(removeReview.from, 'Change Review')
  assert.equal(removeReview.question, 'Remove this review from Hobkin?')
  assert.ok(!removeReview.detail.includes('{') && !removeReview.detail.includes('}'))
  assert.ok(removeReview.detail.includes('rename it'))

  // Embedded JSON (agent-launch-http.ts) + AppleScript boilerplate stripped
  const launch = formatConfirmationPrompt('Agents', `Create this exact ordinary agent?\n\n${JSON.stringify({ folder: '/Users/leo/Poetry/app', engine: { kind: 'pi', model: 'openai/gpt-5.4' } }, null, 2)}\n\nCreate and wait.\n\nApprove only if you intend this exact action.`, { approveLabel: 'Approve' })
  assert.equal(launch.question, 'Create this exact ordinary agent?')
  assert.ok(!launch.detail.includes('Approve only if you intend'))
  assert.ok(!launch.detail.includes('{\n'))
  assert.ok(launch.detail.includes('openai/gpt-5.4'))
  assert.ok(launch.detail.includes('Create and wait.'))

  // Lowercase verb + boilerplate stripped (agent-lifecycle.ts)
  const lifecycle = formatConfirmationPrompt('Agents', 'rename durable durable:abc12345 (“Fixer”) to “Renamed”?\nState: waiting. Scope: identity.\nChoose Approve only if you intend this exact change.')
  assert.equal(lifecycle.question, 'Rename durable durable:abc12345 (“Fixer”) to “Renamed”?')
  assert.ok(!lifecycle.detail.includes('Choose Approve only'))
  assert.ok(lifecycle.detail.includes('State: waiting'))

  // Long single-line multi-sentence prompt splits at first '?' so heading <= 120 chars
  const setup = formatConfirmationPrompt('Work', 'Register "/Users/leo/Poetry/finances" in Work as code? Do not change the repository. No Work start, push, or worker launch is requested.')
  assert.ok(setup.question.length <= 120 && !setup.question.includes('\n'))
  assert.ok(setup.question.endsWith('?'))
  assert.ok(setup.detail.includes('Do not change the repository.'))

  // Preserves security-critical content (chat message, directions SHA-256) and strips bidi/control chars
  const chat = formatConfirmationPrompt('Chat', 'Send as the human user?\nRecipient: main\n\nMessage (18 bytes):\nFirst waiting \u202eword\n\n— End of message —', { approveLabel: 'Send' })
  assert.equal(chat.question, 'Send as the human user?')
  assert.ok(chat.detail.includes('First waiting word'))
  assert.ok(!chat.detail.includes('\u202e'))
  assert.equal(chat.approveLabel, 'Send')
})
