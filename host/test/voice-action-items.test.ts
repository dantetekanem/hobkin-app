import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { fileActionItem, fileDecision, latestAnswer, openDecisions } from 'hobkin/src/cli/decisions.mjs'
import { listActionItems } from 'hobkin/src/cli/pending-read.mjs'
import type { ActionItemListResult, ActionItemRequest, PendingReminderItem } from 'hobkin/src/cli/action-item-tool.mjs'
import type { ListedActionItem } from 'hobkin/src/cli/pending-read.mjs'
import { createClientTool } from '../src/client-tool.ts'
import { runCommand } from '../src/commands.ts'
import { markAllReportsReadForVoice, reportHandlers } from '../src/reports.ts'
import { reminderState, resolveReminder } from '../src/reminders.ts'
import { createScriptedModel } from '../src/scripted.ts'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import { GeminiLiveClient, type GeminiLiveSocketLike } from '../src/voice/gemini-live.ts'
import {
  buildVoiceSystemInstruction,
  executeVoiceTool,
  gatherVoiceBrainSnapshot,
  voiceToolDeclarations,
  type VoiceHostSeat,
} from '../src/voice/tools.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

class FakeSocket extends EventEmitter implements GeminiLiveSocketLike {
  readyState = 1
  sent: Array<string | Buffer> = []
  send(data: string | Buffer): void {
    this.sent.push(data)
  }
  close(code?: number, reason?: string): void {
    this.readyState = 3
    this.emit('close', code ?? 1000, Buffer.from(reason ?? ''))
  }
}

const sampleItems: ListedActionItem[] = [
  {
    id: 'act-1',
    group: 'to_do',
    title: 'Pay electric bill',
    from: 'Routine bills',
    question: 'Pay the monthly hydro bill before Friday.',
    choices: [
      { value: 'done', label: 'Done' },
      { value: 'hobkin', label: 'Do it with Hobkin' },
      { value: 'drop', label: 'Not doing it' },
    ],
    recommended: null,
    why: null,
    at: '2026-12-01T10:00:00.000Z',
    answerKind: 'action',
    takesWords: true,
    canAlways: false,
  },
  {
    id: 'act-2',
    group: 'to_do',
    title: 'Pay water bill',
    from: 'Routine bills',
    question: 'Pay quarterly water bill.',
    choices: [
      { value: 'done', label: 'Done' },
      { value: 'hobkin', label: 'Do it with Hobkin' },
      { value: 'drop', label: 'Not doing it' },
    ],
    recommended: null,
    why: null,
    at: '2026-12-01T11:00:00.000Z',
    answerKind: 'action',
    takesWords: true,
    canAlways: false,
  },
  {
    id: 'dec-1',
    group: 'question',
    title: 'Unsubscribe from marketing list?',
    from: 'Routine inbox-sweep',
    question: 'Unsubscribe from marketing list?',
    choices: [
      { value: 'yes', label: 'Unsubscribe' },
      { value: 'no', label: 'Keep it' },
    ],
    recommended: 'yes',
    why: 'Never opened in 6 months.',
    at: '2026-12-01T12:00:00.000Z',
    answerKind: 'routine',
    takesWords: true,
    canAlways: true,
  },
]

const sampleReminder: PendingReminderItem = {
  id: 'dentist:2026-12-01',
  routineId: 'dentist',
  on: '2026-12-01',
  dueAt: '2026-12-01T14:00:00.000Z',
  timezone: 'America/Toronto',
  deliveredAt: '2026-12-01T14:01:00.000Z',
  title: 'Book dentist appointment',
  next: 'Call clinic before 5pm.',
  status: 'pending-confirmation',
  resolvedAt: null,
}

function makeSeat(
  overrides: Partial<VoiceHostSeat> = {},
): { seat: VoiceHostSeat; calls: ActionItemRequest[] } {
  const calls: ActionItemRequest[] = []
  const dismissedItems: ListedActionItem[] = [
    {
      ...sampleItems[0]!,
      id: 'act-dismissed',
      title: 'Old tax receipt',
    },
  ]
  const seat: VoiceHostSeat = {
    dataRoot: () => '/tmp/nonexistent-hobkin-voice-actions',
    listHobkins: async () => [],
    readHobkin: async () => ({
      hobkin: { id: 'a1b2c3d4', title: 'Test', state: 'waiting', cwd: '/tmp', turns: 0, run: null },
      turns: [],
    }),
    startHobkin: async ({ cwd, title }) => ({ id: 'deadbeef', title: title ?? cwd, run: 'run-1' }),
    sayHobkin: async () => ({ ok: true }),
    endHobkin: async () => ({ ok: true }),
    listRuns: () => [],
    stopRun: async () => ({ ok: true }),
    sayRun: async () => ({ ok: true }),
    openScreen: () => {},
    listActionItems: async ({ includeDismissed } = {}): Promise<ActionItemListResult> => ({
      items: sampleItems,
      total: sampleItems.length,
      ...(includeDismissed ? { dismissed: dismissedItems } : {}),
      reminders: [sampleReminder],
    }),
    actOnActionItem: async (request) => {
      calls.push(request)
      if (request.action === 'dismiss') return { dismissed: request.ids?.length ?? 1, remaining: 2 }
      if (request.action === 'dismiss_all') return { dismissed: 3, remaining: 0, ...(request.includeReminders ? { remindersDismissed: 1 } : {}) }
      if (request.action === 'restore') return { restored: request.all ? 1 : (request.ids?.length ?? 1), remaining: 4 }
      if (request.action === 'done') return { ok: true, done: request.ids?.length ?? 1, remaining: 2, message: 'Answered: Done.' }
      if (request.action === 'drop') return { ok: true, dropped: request.ids?.length ?? 1, remaining: 2, message: 'Answered: Not doing it.' }
      if (request.action === 'answer') return { ok: true, id: request.id, label: request.value ?? 'in own words', remaining: 2 }
      return { ok: true }
    },
    ...overrides,
  }
  return { seat, calls }
}

test('Voice marks the entire unread inbox in one native batch, even beyond the ten-report brief', async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  initialize(root, { cwd: root })
  const model = await createScriptedModel(root, { reply: () => ({ text: 'ok' }) })
  const app = await HobkinApplication.open(root, { createMain: model.createMain, runHarness: model.runHarness, intervalMs: 3_600_000 })
  afterTest(t, () => app.close())
  const unread = Array.from({ length: 12 }, (_, i) => ({ id: `unread-${i}` }))
  const reports = [...unread, { id: 'read', readState: 'read' }, { id: 'covered', readState: 'caught-up' }, { id: 'legacy', read: true }]
  app.snapshot = { ...app.snapshot, reports }
  const handlers = reportHandlers({ app: () => app })
  const commands: unknown[] = []
  const client = createClientTool({ run: (name, args) => {
    commands.push({ name, args })
    // A report published during command admission was not part of the request.
    app.snapshot = { ...app.snapshot, reports: [...reports, { id: 'arrived-later' }] }
    return runCommand(handlers, name, args)
  } })
  const { seat, calls } = makeSeat({ markAllReportsRead: () => markAllReportsReadForVoice(app, client) })
  assert.ok(voiceToolDeclarations(false).some(({ name }) => name === 'mark_all_reports_read'))
  const mark = () => executeVoiceTool(seat, 'mark_all_reports_read', {})
  assert.deepEqual((await mark()).output, { ok: false, marked: 12, remaining: 1 })
  // Repeat before the desktop has seen its refresh.
  app.snapshot = { ...app.snapshot, reports }
  assert.deepEqual((await mark()).output, { ok: true, marked: 0, remaining: 0 })
  assert.deepEqual(commands, [{ name: 'reports.readAll', args: { ids: unread.map(row => row.id) } }])
  assert.deepEqual(calls, [])
})

test('Voice never broadens a subset, bypasses refusal, or claims unpersisted reads', async (t) => {
  const current = { runtime: { directory: temporaryDirectory(t) }, snapshot: { reports: [{ id: 'a' }] }, recordReportRead() {} }
  let attempted = 0
  const client = createClientTool({ run: async () => ++attempted === 1
    ? { ok: false, error: { code: 'unavailable', message: 'Denied by host' } }
    : { ok: true, value: { marked: 1 } } })
  const { seat } = makeSeat({ markAllReportsRead: () => markAllReportsReadForVoice(current, client) })
  await assert.rejects(executeVoiceTool(makeSeat().seat, 'mark_all_reports_read', {}), /not available/)
  await assert.rejects(executeVoiceTool(seat, 'mark_all_reports_read', { ids: ['a'] }), /all reports/i)
  await assert.rejects(executeVoiceTool(seat, 'mark_all_reports_read', {}, undefined, { signal: AbortSignal.abort() }), /abort/i)
  await assert.rejects(executeVoiceTool(seat, 'mark_all_reports_read', {}), /Denied by host/)
  const result = await executeVoiceTool(seat, 'mark_all_reports_read', {})
  assert.deepEqual(result.output, { ok: false, marked: 0, remaining: 1 })
  assert.match(result.summary, /1 still unread/)
  assert.equal(attempted, 2)
})

test('Voice declarations, brain snapshot, and system instruction expose Action Items and reminders directly', async () => {
  const names = voiceToolDeclarations(true).map((t) => t.name)
  assert.ok(names.includes('list_action_items'))
  assert.ok(names.includes('manage_action_item'))

  const { seat } = makeSeat({
    listActionItems: async (): Promise<ActionItemListResult> => ({
      items: [
        ...sampleItems,
        {
          ...sampleItems[0]!,
          id: 'act-private',
          title: 'Private medical bill',
          private: true,
        } as ListedActionItem,
      ],
      total: sampleItems.length + 1,
      reminders: [
        sampleReminder,
        { ...sampleReminder, id: 'priv-rem:2026-12-01', title: 'Private therapy session', private: true } as PendingReminderItem,
      ],
    }),
  })
  const brain = await gatherVoiceBrainSnapshot(seat, { screen: 'actions', openAgent: null, openAction: 'act-1' })
  assert.equal(brain.actionItems?.length, 3, 'private action items must be excluded from Gemini Live snapshot')
  assert.equal(brain.reminders?.length, 1, 'private reminders must be excluded from Gemini Live snapshot')

  const prompt = buildVoiceSystemInstruction(
    { screen: 'actions', openAgent: null, openAction: 'act-1' },
    brain,
    'tars',
  )
  assert.match(prompt, /ACTION ITEMS & REMINDERS CONTROL/)
  assert.match(prompt, /Action Item "Pay electric bill" \(id: act-1/)
  assert.match(prompt, /\[dec-1\].*Unsubscribe from marketing list\?/)
  assert.match(prompt, /\[dentist:2026-12-01\].*Book dentist appointment/)
  assert.doesNotMatch(prompt, /Private medical bill/)
  assert.doesNotMatch(prompt, /Private therapy session/)
})

test('Voice tools support full Action Items & reminders control: list, open, done, drop, answer, dismiss, dismiss_all, restore, and disambiguation', async () => {
  const { seat, calls } = makeSeat()

  // list_action_items (with dismissed)
  const listed = await executeVoiceTool(seat, 'list_action_items', { include_dismissed: 'true' })
  assert.equal(listed.output.total, 3)
  assert.equal((listed.output.dismissed as unknown[]).length, 1)
  assert.equal((listed.output.reminders as unknown[]).length, 1)

  // list_reports_and_actions also surfaces rich pendingActions & pendingReminders
  const combined = await executeVoiceTool(seat, 'list_reports_and_actions', {})
  assert.equal((combined.output.pendingActions as ListedActionItem[]).length, 3)
  assert.equal((combined.output.pendingActions as ListedActionItem[])[0]?.title, 'Pay electric bill')
  assert.equal((combined.output.pendingReminders as PendingReminderItem[]).length, 1)

  // open navigates to the Action Item card on screen
  const opened = await executeVoiceTool(seat, 'manage_action_item', { action: 'open', id: 'electric bill' })
  assert.deepEqual(opened.navigate, { type: 'navigate', screen: 'actions', actionId: 'act-1' })

  // done defaults to openAction on screen when id is omitted
  const doneOpen = await executeVoiceTool(
    seat,
    'manage_action_item',
    { action: 'done' },
    { screen: 'actions', openAgent: null, openAction: 'act-1' },
  )
  assert.equal(doneOpen.output.ok, true)
  assert.deepEqual(calls.at(-1), { action: 'done', id: 'act-1' })

  // ambiguous title match refuses instead of guessing
  await assert.rejects(
    executeVoiceTool(seat, 'manage_action_item', { action: 'done', id: 'bill' }),
    /Multiple items match "bill"/,
  )

  // unique title match resolves reminder cleanly
  const remDone = await executeVoiceTool(seat, 'manage_action_item', { action: 'done', id: 'dentist' })
  assert.equal(remDone.output.ok, true)
  assert.deepEqual(calls.at(-1), { action: 'done', id: 'dentist:2026-12-01' })

  // batch done accepts comma-separated IDs and JSON array string
  await executeVoiceTool(seat, 'manage_action_item', { action: 'done', ids: 'act-1, act-2' })
  assert.deepEqual(calls.at(-1), { action: 'done', ids: ['act-1', 'act-2'] })

  await executeVoiceTool(seat, 'manage_action_item', { action: 'drop', ids: '["act-1","act-2"]' })
  assert.deepEqual(calls.at(-1), { action: 'drop', ids: ['act-1', 'act-2'] })

  // answer with choice + always="true", and with typed words
  await executeVoiceTool(seat, 'manage_action_item', { action: 'answer', id: 'marketing list', value: 'yes', always: 'true' })
  assert.deepEqual(calls.at(-1), { action: 'answer', id: 'dec-1', value: 'yes', always: true })

  await executeVoiceTool(seat, 'manage_action_item', { action: 'answer', id: 'dec-1', typed: 'Keep weekly digest only' })
  assert.deepEqual(calls.at(-1), { action: 'answer', id: 'dec-1', typed: 'Keep weekly digest only' })

  // dismiss single, dismiss_all with reminders, restore by title and all
  await executeVoiceTool(seat, 'manage_action_item', { action: 'dismiss', id: 'act-2' })
  assert.deepEqual(calls.at(-1), { action: 'dismiss', id: 'act-2' })

  await executeVoiceTool(seat, 'manage_action_item', { action: 'dismiss_all', include_reminders: 'true' })
  assert.deepEqual(calls.at(-1), { action: 'dismiss_all', includeReminders: true })

  await executeVoiceTool(seat, 'manage_action_item', { action: 'restore', id: 'tax receipt' })
  assert.deepEqual(calls.at(-1), { action: 'restore', id: 'act-dismissed' })

  await executeVoiceTool(seat, 'manage_action_item', { action: 'restore', all: 'true' })
  assert.deepEqual(calls.at(-1), { action: 'restore', all: true })

  // navigate_hobkin supports action_id directly
  const nav = await executeVoiceTool(seat, 'navigate_hobkin', { action_id: 'dec-1' })
  assert.deepEqual(nav.navigate, { type: 'navigate', screen: 'actions', actionId: 'dec-1' })
})

test('VoiceBridge executes live Action Items and Home reminder controls through HobkinApplication end-to-end', { timeout: 60000 }, async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  initialize(root, { cwd: root })
  mkdirSync(join(root, 'client'), { recursive: true })
  writeFileSync(
    join(root, 'client', 'reminder-occurrences.json'),
    JSON.stringify({ version: 1, entries: [sampleReminder] }),
  )

  const todoDone = fileActionItem(root, {
    title: 'Send tax receipt',
    from: 'Routine paperwork',
    key: 'action:paperwork:tax',
    answerTo: { kind: 'action', id: 'paperwork' },
  })
  const todoDrop = fileActionItem(root, {
    title: 'Review old flyer',
    from: 'Routine mail',
    key: 'action:mail:flyer',
    answerTo: { kind: 'action', id: 'mail' },
  })
  const decision = fileDecision(root, {
    from: 'Routine inbox-sweep',
    question: 'Archive promos?',
    choices: [
      { value: 'yes', label: 'Archive' },
      { value: 'no', label: 'Leave' },
    ],
    answerTo: { kind: 'routine', id: 'inbox-sweep' },
  })

  const model = await createScriptedModel(root, { reply: () => ({ text: 'ok' }) })
  const app = await HobkinApplication.open(root, {
    createMain: model.createMain,
    runHarness: model.runHarness,
    intervalMs: 3_600_000,
    reminders: {
      list: () => reminderState(root).entries.filter((entry) => entry.status === 'pending-confirmation'),
      resolve: (id, status) => resolveReminder(root, id, status),
    },
  })
  afterTest(t, () => app.close())

  const clientSocket = new FakeSocket()
  const providerSocket = new FakeSocket()
  const bridge = new VoiceBridge({
    seat: makeSeat({
      dataRoot: () => root,
      listActionItems: async (opts) =>
        (await app.handleActionItems!({
          action: 'list',
          ...(opts?.includeDismissed ? { includeDismissed: true } : {}),
        })) as unknown as ActionItemListResult,
      actOnActionItem: async (req) => app.handleActionItems!(req),
    }).seat,
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaBridgeKey1234567890123' }, fileExists: () => false }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
  })
  afterTest(t, () => bridge.close())

  bridge.handleConnection(clientSocket as unknown as WebSocket)
  clientSocket.emit('message', Buffer.from(JSON.stringify({ type: 'start', context: { screen: 'actions', openAgent: null, openAction: todoDone.id } })))
  await new Promise((resolve) => setTimeout(resolve, 25))
  providerSocket.emit('open')
  providerSocket.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))

  const sendToolCall = async (id: string, name: string, args: Record<string, unknown>) => {
    const before = providerSocket.sent.length
    providerSocket.emit('message', Buffer.from(JSON.stringify({ toolCall: { functionCalls: [{ id, name, args }] } })))
    for (let i = 0; i < 100; i++) {
      const sent = providerSocket.sent.slice(before).map((raw) => JSON.parse(String(raw)) as { toolResponse?: { functionResponses?: Array<{ id: string; response: { output?: Record<string, unknown>; error?: string } }> } })
      const reply = sent.find((m) => m.toolResponse?.functionResponses?.some((r) => r.id === id))
      if (reply) {
        const res = reply.toolResponse!.functionResponses!.find((r) => r.id === id)!.response
        assert.equal(res.error, undefined, `Unexpected voice tool error for ${id}: ${res.error}`)
        return res.output ?? {}
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`Timed out waiting for voice tool response ${id}`)
  }

  // Dismiss then restore decision through live VoiceBridge
  const dismissResp = await sendToolCall('c1', 'manage_action_item', { action: 'dismiss', id: 'Archive promos' })
  assert.equal(dismissResp.dismissed, 1)
  assert.equal((app.snapshot.decisions as Array<{ id: string }>).some((d) => d.id === decision.id), false)

  const restoreResp = await sendToolCall('c2', 'manage_action_item', { action: 'restore', id: 'Archive promos' })
  assert.equal(restoreResp.restored, 1)
  assert.equal((app.snapshot.decisions as Array<{ id: string }>).some((d) => d.id === decision.id), true)

  // Mark openAction done without passing id, drop second to-do, answer decision, and mark Home reminder done
  const doneResp = await sendToolCall('c3', 'manage_action_item', { action: 'done' })
  assert.equal(doneResp.ok, true)

  const dropResp = await sendToolCall('c4', 'manage_action_item', { action: 'drop', id: 'Review old flyer' })
  assert.equal(dropResp.ok, true)

  const ansResp = await sendToolCall('c5', 'manage_action_item', { action: 'answer', id: 'Archive promos', value: 'Archive' })
  assert.equal(ansResp.ok, true)

  const remResp = await sendToolCall('c6', 'manage_action_item', { action: 'done', id: 'dentist' })
  assert.equal(remResp.ok, true)

  assert.equal(listActionItems(root).total, 0)
  assert.deepEqual(openDecisions(root), [])
  assert.equal((app.snapshot.decisions as unknown[]).length, 0)
  assert.equal(latestAnswer(root, 'action:paperwork:tax')?.answer, 'done')
  assert.equal(latestAnswer(root, 'action:mail:flyer')?.answer, 'drop')
  assert.equal(reminderState(root).entries[0]?.status, 'done')
  assert.equal(todoDrop.id !== todoDone.id, true)
})

test('live host reflects external decision answers in the desktop snapshot via decisionsWatcher', { timeout: 60000 }, async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  initialize(root, { cwd: root })
  const item = fileActionItem(root, {
    title: 'Check external settlement',
    from: 'Routine paperwork',
    key: 'action:paperwork:ext',
    answerTo: { kind: 'action', id: 'paperwork' },
  })
  const host = await hostFor(t, { root })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const listedIds = (view: { snapshot: { decisions?: unknown[] } }) =>
    ((view.snapshot.decisions ?? []) as Array<{ id: string }>).map((d) => d.id)
  await client.until((view) => listedIds(view).includes(item.id), 'action item appears in live snapshot')

  const { runActionItemRequest } = await import('hobkin/src/cli/action-item-tool.mjs')
  await runActionItemRequest(root, { action: 'done', id: item.id })
  await client.until((view) => !listedIds(view).includes(item.id), 'settled item clears from live snapshot via decisionsWatcher')
})
