import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createStore } from 'zustand/vanilla'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import { useView } from '../../ui/src/app/view-store.ts'
import { connectQuestions } from '../../ui/src/features/questions/bridge.ts'
import { markNativeQuestionTerminal } from '../../ui/src/features/questions/drive.ts'
import { emptyQueue } from '../../ui/src/features/questions/queue.ts'
import { useQuestions } from '../../ui/src/features/questions/store.ts'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { agentOperatorSeat } from '../src/agent-operator-seat.ts'
import { confirmationSheet } from '../src/confirm-sheet.ts'
import { startHost } from '../src/host.ts'
import { integrationConfirmation } from '../src/integration-control.ts'
import { OperatorHome } from '../src/operator-home.ts'
import { Questions } from '../src/questions.ts'
import { afterTest, temporaryDirectory } from './support.ts'

const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)))

function walkProductionSources(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'target', 'test', 'tests', '.git'].includes(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkProductionSources(full, out)
    else if (/\.(ts|tsx|js|mjs|rs)$/.test(entry.name)) out.push(full)
  }
  return out
}

test('zero Hobkin-initiated native confirmation dialogs exist anywhere in production source', () => {
  assert.equal(existsSync(join(REPO, 'host/src/native-confirmation.ts')), false, 'native-confirmation.ts must be removed')
  const roots = [
    join(REPO, 'host/src'),
    join(REPO, 'ui/src'),
    join(REPO, 'shared'),
    join(REPO, 'packages/hobkin/src'),
    join(REPO, 'integrations'),
    join(REPO, 'src-tauri/src'),
  ]
  const files = roots.flatMap(dir => walkProductionSources(dir))
  assert.ok(files.length > 100, 'expected to scan production source tree')

  const forbidden = [
    /\bdisplay dialog\b/i,
    /\bdisplay alert\b/i,
    /Hobkin — Confirm change/,
    /Hobkin — Integration change/,
    /\bconfirmNativeChange\b/,
    /\bconfirmIntegrationChange\b/,
    /native-confirmation\.ts/,
    /\bCFUserNotification\b/,
    /\bwindow\.(?:confirm|alert|prompt)\s*\(/,
  ]
  // Each was read and asks the user to confirm nothing. The patterns above are still looked for in all of them.
  const allowedOsascript = new Set([
    'host/src/folder-pick.ts', // the Mac's own folder chooser
    'host/src/open.ts', // asks AppKit which app opens web pages, and shows nothing
    'host/src/remote/access.ts', // draws a QR code into the output, on this Mac
    'host/src/remote/identity.ts', // keeps a key in the Keychain, and marks its folder as left out of Time Machine
    'packages/hobkin/src/cli/outward.mjs', // runs none: a pattern that spots one in a command
  ])
  // A web page's own alert(), confirm() and prompt() in the Canvas browser, which every browser shows. Hobkin asks nothing with it.
  const pageDialogs = 'src-tauri/src/browser/ui_delegate.rs'

  for (const file of files) {
    const rel = relative(REPO, file)
    const content = readFileSync(file, 'utf8')
    for (const pattern of forbidden) {
      assert.doesNotMatch(content, pattern, `Forbidden native confirmation pattern ${pattern} found in ${rel}`)
    }
    if (/\bosascript\b/.test(content)) {
      assert.ok(allowedOsascript.has(rel), `Unexpected osascript reference in ${rel}`)
    }
    if (/\bNSAlert\b/.test(content)) assert.equal(rel, pageDialogs, `Unexpected NSAlert reference in ${rel}`)
  }
})

test('every host confirmation domain renders in Fincol-style QuestionSheet without duplicate prompts or stealing navigation', async t => {
  const parent = new PassThrough()
  const host = createStore<{ question: PendingQuestion | null }>(() => ({ question: null }))
  const socket = Object.assign(new EventEmitter(), {
    send(data: string) {
      const { question } = JSON.parse(data) as { question: PendingQuestion | null }
      host.setState({ question })
    },
  })
  const questions = new Questions({
    canShow: () => true,
    typing: () => false,
    onChange: question => host.setState({ question }),
  })
  const sheet = confirmationSheet(questions, () => socket, parent)
  useQuestions.setState({ queue: emptyQueue })
  const disconnect = connectQuestions({
    host,
    sheet: useQuestions,
    answer: async () => assert.fail('ordinary WS answer must never fire for trusted confirmation'),
    defer: async (id, revision) => questions.defer(id, revision),
    approveStart: async (id, revision) => { parent.write(`start:${id}:${revision}\n`) },
  })
  t.after(() => {
    disconnect()
    questions.close()
    sheet.close()
    parent.destroy()
    useQuestions.setState({ queue: emptyQueue })
  })

  // Pin navigation to Work screen and confirm no confirmation prompt steals it.
  useView.getState().openScreen('work')
  const beforeScreen = useView.getState().screen

  const cases: { name: string; run: (signal: AbortSignal) => Promise<boolean>; expectedFrom: string; expectedApprove: string }[] = [
    { name: 'work-start', expectedFrom: 'Work', expectedApprove: 'Start', run: s => sheet.confirmWorkStart({ title: 'Fix billing', project: 'Finances' }, s) },
    { name: 'work-setup', expectedFrom: 'Work', expectedApprove: 'Approve', run: s => sheet.promptFor('Work', { approveLabel: 'Approve' })('Register "/tmp/finances" in Work as code? Do not change the repository.', s) },
    { name: 'work-yolo-settings', expectedFrom: 'Work', expectedApprove: 'Save', run: s => sheet.promptFor('Work', { approveLabel: 'Save' })('Confirm this exact YOLO change in /tmp:\nreviewPulls\nFinances: none → mine\nNo Work tick, merge, or deploy is requested now.', s) },
    { name: 'work-yolo-readiness', expectedFrom: 'Work', expectedApprove: 'Run', run: s => sheet.promptFor('Work', { approveLabel: 'Run' })('Run readiness for Finances (finances) at /tmp/finances, main deadbeef? Queue the exact readiness work.', s) },
    { name: 'work-goals', expectedFrom: 'Work', expectedApprove: 'Approve', run: s => sheet.promptFor('Work', { approveLabel: 'Approve' })('Start a planner for finances and save this goal?\n\nTrack monthly cashflow.', s) },
    { name: 'finished-action', expectedFrom: 'Work', expectedApprove: 'Continue', run: s => sheet.confirm({ from: 'Work', question: 'Review again in Change Review?', detail: '“Fix budget totals” in Finances.\nOpens Review again in Work for Change Review. Nothing runs until you confirm it there.', approveLabel: 'Continue' }, s) },
    { name: 'integration-control', expectedFrom: 'Integrations', expectedApprove: 'Enable', run: s => sheet.confirm(integrationConfirmation({ id: 'github', previous: false, running: true }), s) },
    { name: 'routine-timing', expectedFrom: 'Routines', expectedApprove: 'Save', run: s => sheet.promptFor('Routines', { approveLabel: 'Save' })('Save timing for exact routine morning-fincol (America/Toronto) only?\nNew timing: {"hour":9,"minute":0}\nThis edits the routine definition.', s) },
    { name: 'reminder-operator', expectedFrom: 'Reminders', expectedApprove: 'Confirm', run: s => sheet.promptFor('Reminders', { approveLabel: 'Confirm' })('Record this reminder as Done?\n\nDue: 2026-12-14\nTitle: "Renew passport"\n\nApprove only if this is your own choice.', s) },
    { name: 'directions-control', expectedFrom: 'Settings', expectedApprove: 'Approve', run: s => sheet.promptFor('Settings', { approveLabel: 'Approve' })('Share the current private directions with the requesting command? Approve only if you personally started directions get in a trusted terminal.', s) },
    { name: 'provider-defaults', expectedFrom: 'Settings', expectedApprove: 'Approve', run: s => sheet.promptFor('Settings', { approveLabel: 'Approve' })('Change Claude Code provider defaults?\nPrevious: {"mode":"default"}\nNew: {"mode":"strict"}\nFuture jobs only.', s) },
    { name: 'model-controls', expectedFrom: 'Settings', expectedApprove: 'Approve', run: s => sheet.promptFor('Settings', { approveLabel: 'Approve' })('Apply Hobkin model control?\n{"kind":"models.select","model":"openai/gpt-5.4","effort":"high"}\nTier and slot choices affect future jobs.', s) },
    { name: 'report-settings', expectedFrom: 'Settings', expectedApprove: 'Save', run: s => sheet.promptFor('Settings', { approveLabel: 'Save' })('Change Short reports settings?\n{"enabled":true}\nThis changes future model use.', s) },
    { name: 'dream-config', expectedFrom: 'Dreaming', expectedApprove: 'Save', run: s => sheet.promptFor('Dreaming', { approveLabel: 'Save' })('Allow Dreaming to use the selected sources?\nChanges: {"routines":true}\nThis does not start a dream.', s) },
    { name: 'github-operator', expectedFrom: 'GitHub', expectedApprove: 'Confirm', run: s => sheet.promptFor('GitHub', { approveLabel: 'Confirm' })('Queue GitHub issue acme/finances#42 in Work?', s) },
    { name: 'decision-operator', expectedFrom: 'Action Items', expectedApprove: 'Confirm', run: s => sheet.promptFor('Action Items', { approveLabel: 'Confirm' })('Exact ID: dec-1\nSelection: Yes (value: yes)\nAction Item question:\nMerge now?\nThis may hand off work or start an action.', s) },
    { name: 'agent-reply', expectedFrom: 'Agents', expectedApprove: 'Send', run: s => sheet.promptFor('Agents', { approveLabel: 'Send' })('Send Yes, go ahead to durable:12345678 for completed turn 2? This starts a new agent turn.', s) },
    { name: 'agent-child', expectedFrom: 'Agents', expectedApprove: 'Confirm', run: s => sheet.promptFor('Agents', { approveLabel: 'Confirm' })('stop Teams child helper-1 of durable:12345678, lifecycle active?', s) },
    { name: 'agent-schedule', expectedFrom: 'Agents', expectedApprove: 'Confirm', run: s => sheet.promptFor('Agents', { approveLabel: 'Confirm' })('Cancel timed agent schedule sched-1 owned by main:main?\nThis stops this schedule, not the agent’s whole run.', s) },
    { name: 'mcp-operator', expectedFrom: 'Integrations', expectedApprove: 'Confirm', run: s => sheet.promptFor('Integrations', { approveLabel: 'Confirm' })('Enable Pi MCP server "linear" (generation 1234567890ab)? Sibling servers will be preserved.', s) },
    { name: 'ludicrous-operations', expectedFrom: 'Ludicrous mode', expectedApprove: 'Approve', run: s => sheet.promptFor('Ludicrous mode', { approveLabel: 'Approve' })('Start Ludicrous mode plan for finances?\nEstimated spend within daily budget.', s) },
    { name: 'backup-control', expectedFrom: 'Backup', expectedApprove: 'Confirm', run: s => sheet.promptFor('Backup', { approveLabel: 'Confirm' })('Create a backup now? Retention may delete older backups.', s) },
    { name: 'agent-launch', expectedFrom: 'Agents', expectedApprove: 'Approve', run: s => sheet.promptFor('Agents', { approveLabel: 'Approve' })('Create this exact ordinary agent?\n\n{"cwd":"/tmp/work","engine":{"kind":"pi","model":"openai/gpt-5.4"}}\n\nCreate and wait.\n\nApprove only if you intend this exact action.', s) },
    { name: 'agent-lifecycle', expectedFrom: 'Agents', expectedApprove: 'Approve', run: s => sheet.promptFor('Agents', { approveLabel: 'Approve' })('end durable durable:12345678 (“Helper”)?\nState: waiting. Scope: session.\nChoose Approve only if you intend this exact change.', s) },
    { name: 'chat-send', expectedFrom: 'Chat', expectedApprove: 'Send', run: s => sheet.promptFor('Chat', { approveLabel: 'Send' })('Send as the human user?\nRecipient: main\n\nMessage (12 bytes):\nHello world!\n\n— End of message —', s) },
    { name: 'review-prepare', expectedFrom: 'Change Review', expectedApprove: 'Confirm', run: s => sheet.promptFor('Change Review', { approveLabel: 'Confirm' })('Review now\nReview: local:finances:37f192\nCommit: aaaa', s) },
    { name: 'review-verdict', expectedFrom: 'Change Review', expectedApprove: 'Confirm', run: s => sheet.promptFor('Change Review', { approveLabel: 'Confirm' })(JSON.stringify({ id: 'local:finances:37f192', verdict: 'remove-review', comments: ['done'] }, null, 2), s) },
  ]

  for (const item of cases) {
    const pending = item.run(new AbortController().signal)
    const q = questions.current()
    assert.ok(q && q.revision && q.workStart === true, `${item.name}: expected trusted confirmation`)
    const [shown] = useQuestions.getState().queue.waiting
    assert.ok(shown, `${item.name}: expected visible QuestionSheet entry`)
    assert.equal(shown.from, item.expectedFrom, `${item.name}: source`)
    assert.ok(shown.question.length > 0 && shown.question.length <= 120 && !shown.question.includes('\n'), `${item.name}: clean 1-line heading (${shown.question})`)
    assert.equal(shown.other, false, `${item.name}: no freeform typing`)
    assert.deepEqual(shown.choices.map(c => c.label), ['Cancel', item.expectedApprove], `${item.name}: choices`)
    assert.ok(!(shown.tldr ?? '').includes('Choose Approve only'), `${item.name}: no OS boilerplate`)
    assert.ok(!(shown.tldr ?? '').includes('Approve only if you intend'), `${item.name}: no OS boilerplate`)
    assert.ok(!(shown.tldr ?? '').includes('{"'), `${item.name}: no raw JSON dump`)
    assert.equal(useView.getState().screen, beforeScreen, `${item.name}: must not steal navigation`)

    // While one confirmation is open, a competing caller cannot open a duplicate prompt.
    await assert.rejects(
      sheet.confirm({ from: 'Backup', question: 'Create a backup now?', detail: 'Duplicate probe.' }, new AbortController().signal),
      /No single Hobkin window available/,
    )
    assert.equal(questions.current(), q, `${item.name}: active confirmation preserved`)

    // Approve via trusted gesture + private pipe.
    markNativeQuestionTerminal(q.revision, 'answered')
    useQuestions.getState().answer(q.id, { value: 'start' })
    assert.equal(await pending, true, `${item.name}: trusted approval succeeds`)
    assert.equal(questions.current(), null)
    assert.deepEqual(useQuestions.getState().queue.deferred, [], `${item.name}: never creates Action Item copy`)
  }
})

test('agentOperatorSeat fails closed even when native: true is passed without a trusted desktop sheet', () => {
  const root = '/tmp/fixture-home'
  const operatorHome = new OperatorHome()
  const seat = agentOperatorSeat({
    owner: { captureExecution: () => null, state: { state: 'starting' } as never, snapshot: null },
    operatorHome,
    root,
    dataRoot: root,
    home: () => null,
    native: true,
    modelProblem: () => null,
    claudeMissing: async () => 'missing',
    antigravityMissing: async () => 'missing',
    onEnd: async () => {},
  })
  assert.equal(seat.launch.confirm, undefined)
  assert.equal(seat.launch.canPinRemote, false)
})

test('isolated real startHost without desktop pipe fails closed across operator confirmation routes without any OS dialog', async t => {
  const root = temporaryDirectory(t)
  const host = await startHost({
    root,
    live: false,
    real: false,
    dev: false,
    keychain: false,
    integrationFolder: [],
    origins: [DEV_UI_ORIGIN],
  })
  afterTest(t, () => host.close())
  const homeHeader = encodeURIComponent(realpathSync(root))
  const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${host.port}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${host.token}`,
      'content-type': 'application/json',
      'x-hobkin-home': homeHeader,
      'x-hobkin-data-root': homeHeader,
    },
    body: JSON.stringify(body),
  })

  // Every route must reject cleanly (4xx/5xx) and never spawn an OS dialog or block.
  const probes: [string, unknown][] = [
    ['/work/finished/action', { v: 1, project: 'finances', item: '37f192', head: 'a'.repeat(40), action: 'review-again', preview: false, generation: '00000000-0000-4000-8000-000000000001' }],
    ['/work/control', { v: 1, action: 'start-now', row: 'item:finances:37f192', preview: false, generation: 'gen-1' }],
    ['/integrations/control', { v: 1, id: 'github', running: true, preview: false }],
    ['/directions', { op: 'get' }],
    ['/backup/control', { kind: 'now' }],
    ['/dream/config', { patch: {}, revision: 'a'.repeat(64) }],
    ['/reports/settings', { kind: 'short', version: 'a'.repeat(64), enabled: true }],
    ['/agents/launch', { v: 1, preview: false }],
    ['/agents/lifecycle', { v: 1, id: 'durable:12345678', action: 'end', preview: false }],
    ['/chat/send', { v: 1, target: 'main', text: 'hello' }],
    ['/reviews/prepare', { id: 'local:finances:37f192', head: 'a'.repeat(40), op: 'prepare', preview: false }],
    ['/reviews/verdict', { id: 'local:finances:37f192', head: 'a'.repeat(40), op: 'submit', verdict: 'remove-review' }],
  ]
  for (const [path, body] of probes) {
    const response = await post(path, body)
    assert.ok(response.status >= 400 && response.status < 600, `${path} must fail closed, got ${response.status}`)
  }
})
