import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  actionSelection,
  actionSelectionNotices,
  beginActionSelection,
  finishActionSelection,
  readDismissedActionIds,
  readRestorableDismissedActionIds,
  recordActionRestorations,
} from 'hobkin/src/cli/action-dismissal.mjs'
import type { MemoryEntry } from '#shared/protocol/memory.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { agentInventoryHttp } from '../src/agent-inventory-http.ts'
import { agentTaskRows } from '../src/agent-tasks.ts'
import { runCommand } from '../src/commands.ts'
import { firstWordTable, summarizeFirstWord } from '../src/first-word.ts'
import { integrationInventoryHttp } from '../src/integration-inventory-http.ts'
import { Integrations, type McpSource, type PiMcpCheck, type PiMcpServer } from '../src/integrations.ts'
import { ludicrousOperationsPath } from '../src/ludicrous-operations.ts'
import { projectPublishedPlan } from '../src/ludicrous-plan-http.ts'
import { McpOperator } from '../src/mcp-operator.ts'
import { memoryHandlers, memoryOperationsAt, type MemoryOperations } from '../src/memories.ts'

function tempRoot(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('s06-15/s18-24: memoryHandlers uses targeted readOne and nowVersion instead of full list() when available', async () => {
  const lisbon: MemoryEntry = { name: 'lives-in-lisbon', kind: 'user', description: 'Lives in Lisbon', version: 'v1' }
  const counts = { list: 0, readOne: 0, nowVersion: 0, save: 0, forget: 0, changeNow: 0 }
  let currentMemory: MemoryEntry | null = lisbon
  let currentNowVersion: string | undefined = 'n1'

  const operations: MemoryOperations = {
    list: () => {
      counts.list++
      return { memories: currentMemory ? [currentMemory] : [], now: ['Item A'], nowVersion: currentNowVersion }
    },
    readOne: (name) => {
      counts.readOne++
      return currentMemory && currentMemory.name === name ? currentMemory : null
    },
    nowVersion: () => {
      counts.nowVersion++
      return currentNowVersion
    },
    save: (memory) => {
      counts.save++
      return { saved: true, memory: { ...memory, name: memory.name ?? 'lives-in-lisbon', version: 'v2' }, change: 'chg-1' }
    },
    forget: () => {
      counts.forget++
      return { forgot: true, change: 'chg-2' }
    },
    undo: () => ({ ok: true }),
    changeNow: () => {
      counts.changeNow++
      return { ok: true, now: ['Item A', 'Item B'], nowVersion: 'n2' }
    },
  }
  const handlers = memoryHandlers({ operations: () => operations })

  // Matching save uses readOne once and never calls list().
  const saved = await runCommand(handlers, 'memory.save', { name: 'lives-in-lisbon', description: 'Lives in Porto', kind: 'user', version: 'v1' })
  assert.equal(saved.ok && (saved.value as { saved: boolean }).saved, true)
  assert.equal(counts.list, 0)
  assert.equal(counts.readOne, 1)
  assert.equal(counts.save, 1)

  // Stale save is rejected via readOne without calling list() or save().
  const staleSave = await runCommand(handlers, 'memory.save', { name: 'lives-in-lisbon', description: 'Old', kind: 'user', version: 'v0' })
  assert.equal(staleSave.ok && (staleSave.value as { saved: boolean }).saved, false)
  assert.equal(counts.list, 0)
  assert.equal(counts.readOne, 2)
  assert.equal(counts.save, 1)

  // Missing memory returns gone refusal via readOne without calling list().
  currentMemory = null
  const goneSave = await runCommand(handlers, 'memory.save', { name: 'lives-in-lisbon', description: 'Gone', kind: 'user', version: 'v1' })
  assert.equal(goneSave.ok && (goneSave.value as { saved: boolean }).saved, false)
  assert.match((goneSave.ok && (goneSave.value as { message: string }).message) || '', /forgotten since you opened it/)
  assert.equal(counts.list, 0)
  assert.equal(counts.readOne, 3)

  // Forget checks version via readOne without calling list().
  currentMemory = lisbon
  const staleForget = await runCommand(handlers, 'memory.forget', { name: 'lives-in-lisbon', version: 'v0' })
  assert.equal(staleForget.ok && (staleForget.value as { forgot: boolean }).forgot, false)
  const okForget = await runCommand(handlers, 'memory.forget', { name: 'lives-in-lisbon', version: 'v1' })
  assert.equal(okForget.ok && (okForget.value as { forgot: boolean }).forgot, true)
  assert.equal(counts.list, 0)
  assert.equal(counts.readOne, 5)
  assert.equal(counts.forget, 1)

  // memory.now.change checks nowVersion without calling list().
  const staleNow = await runCommand(handlers, 'memory.now.change', { action: 'add', text: 'Item B', version: 'n0' })
  assert.equal(staleNow.ok && (staleNow.value as { ok: boolean }).ok, false)
  const okNow = await runCommand(handlers, 'memory.now.change', { action: 'add', text: 'Item B', version: 'n1' })
  assert.equal(okNow.ok && (okNow.value as { ok: boolean }).ok, true)
  assert.equal(counts.list, 0)
  assert.equal(counts.nowVersion, 2)
  assert.equal(counts.changeNow, 1)

  // Untrusted readOne returning a different memory name is treated as gone.
  const mismatchHandlers = memoryHandlers({
    operations: () => ({
      ...operations,
      readOne: () => ({ name: 'other-memory', kind: 'user', description: 'Other', version: 'v1' }),
    }),
  })
  const mismatch = await runCommand(mismatchHandlers, 'memory.save', { name: 'lives-in-lisbon', description: 'X', kind: 'user', version: 'v1' })
  assert.equal(mismatch.ok && (mismatch.value as { saved: boolean }).saved, false)
  assert.match((mismatch.ok && (mismatch.value as { message: string }).message) || '', /forgotten since you opened it/)
})

test('s06-15/s18-24: memoryOperationsAt exposes targeted readOne/nowVersion backed by memory-window.mjs', async (t) => {
  const root = tempRoot(t, 'hobkin-s06-mem-')
  const ops = await memoryOperationsAt(root)
  assert.equal(typeof ops.readOne, 'function')
  assert.equal(typeof ops.nowVersion, 'function')

  const handlers = memoryHandlers({ operations: () => memoryOperationsAt(root) })
  const addedPub = await runCommand(handlers, 'memory.save', { name: 'prefers-trains', description: 'Prefers trains under 600 km', kind: 'preference' })
  assert.ok(addedPub.ok && (addedPub.value as { saved: boolean }).saved)
  const pubVersion = (addedPub.value as { memory: MemoryEntry }).memory.version!

  const addedPriv = await runCommand(handlers, 'memory.save', { name: 'private-note', description: 'Private test note', kind: 'user', private: true })
  assert.ok(addedPriv.ok && (addedPriv.value as { saved: boolean }).saved)
  const privVersion = (addedPriv.value as { memory: MemoryEntry }).memory.version!

  // Direct readOne resolves both public and private memories and rejects invalid names.
  assert.equal((ops.readOne!('prefers-trains') as MemoryEntry | null)?.version, pubVersion)
  assert.equal((ops.readOne!('private-note') as MemoryEntry | null)?.version, privVersion)
  assert.equal(ops.readOne!('does-not-exist'), null)
  assert.equal(ops.readOne!('../escape'), null)
  assert.equal(ops.readOne!(''), null)

  // Direct nowVersion matches memory.list's nowVersion and gates memory.now.change.
  const listed = await runCommand(handlers, 'memory.list', {})
  assert.ok(listed.ok)
  const listNowVersion = (listed.value as { nowVersion?: string }).nowVersion
  assert.equal(ops.nowVersion!(), listNowVersion)

  const staleNow = await runCommand(handlers, 'memory.now.change', { action: 'add', text: 'Walk dog', version: '0'.repeat(64) })
  assert.equal(staleNow.ok && (staleNow.value as { ok: boolean }).ok, false)
  const okNow = await runCommand(handlers, 'memory.now.change', { action: 'add', text: 'Walk dog', version: listNowVersion })
  assert.equal(okNow.ok && (okNow.value as { ok: boolean }).ok, true)
  assert.notEqual(ops.nowVersion!(), listNowVersion)
})

test('s06-21/s18-26: operatorMutate verifies with single post-write load, McpOperator reuses operatorRead generation, and checkOne deduplicates terminal progress', async (t) => {
  const root = tempRoot(t, 'hobkin-s06-mcp-')
  const path = join(root, 'mcp.json')
  const writeConfig = (servers: PiMcpServer[]) => {
    const tmp = `${path}.tmp-${Date.now()}-${Math.random()}`
    writeFileSync(tmp, JSON.stringify(servers))
    renameSync(tmp, path)
  }
  writeConfig([
    { name: 'docs', config: { url: 'https://docs.example.invalid' } },
    { name: 'notes', config: { command: 'notes-bin' } },
  ])

  let loadCalls = 0
  let onChanges = 0
  const source: McpSource = {
    path,
    load: () => {
      loadCalls++
      return { servers: JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[], problems: [] }
    },
    check: async (_server, progress) => {
      const connecting: PiMcpCheck = { state: 'connecting', tools: [], error: null }
      progress(connecting)
      const terminal: PiMcpCheck = { state: 'connected', tools: [{ name: 'search', description: 'Search docs.' }], error: null }
      progress(terminal)
      // Return a structurally identical clone to test value deduplication as well as reference equality.
      return { state: 'connected', tools: [{ name: 'search', description: 'Search docs.' }], error: null }
    },
    setEnabled: (name, on) => {
      const current = JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]
      writeConfig(current.map((s) => (s.name === name ? { ...s, config: { ...s.config, enabled: on } } : s)))
    },
    remove: (name) => {
      const current = JSON.parse(readFileSync(path, 'utf8')) as PiMcpServer[]
      const next = current.filter((s) => s.name !== name)
      if (next.length === current.length) return false
      writeConfig(next)
      return true
    },
  }

  const integrations = new Integrations({ source: async () => source, onChange: () => { onChanges++ } })
  t.after(() => integrations.close())

  // 1. refresh + checkOne deduplicates identical terminal PiMcpCheck (no extra onChange for returned duplicate).
  await integrations.refresh()
  const firstServerRef = integrations.state.servers.find((s) => s.name === 'docs')
  assert.equal(firstServerRef?.state, 'connected')
  // For 2 servers: checking=true (1) + read (1) + 2*(connecting + connected) (4) + checking=false (1) = 7 onChange calls.
  // Without deduplication of the returned terminal PiMcpCheck, it would be 9.
  assert.equal(onChanges, 7)

  // Second refresh with unchanged config reuses the exact ConfiguredServer object reference in read() before checkOne runs.
  const observedDuringRefresh: unknown[] = []
  const integrations2 = new Integrations({
    source: async () => ({
      ...source,
      check: async (_server, _progress) => {
        observedDuringRefresh.push(integrations2.state.servers.find((s) => s.name === 'docs'))
        return { state: 'connected', tools: [{ name: 'search', description: 'Search docs.' }], error: null }
      },
    }),
    onChange: () => {},
  })
  t.after(() => integrations2.close())
  await integrations2.refresh()
  const keptBeforeSecondRefresh = integrations2.state.servers.find((s) => s.name === 'docs')
  observedDuringRefresh.length = 0
  await integrations2.refresh()
  assert.equal(observedDuringRefresh[0], keptBeforeSecondRefresh, 'read() reuses seen object when config is unchanged')

  // 2. operatorMutate calls source.load() twice total (1 pre-write CAS check + 1 post-write read/verify), NOT 3 times.
  const gen = await integrations.operatorGeneration('docs')
  assert.ok(gen)
  loadCalls = 0
  const disabled = await integrations.operatorMutate('disable', 'docs', gen)
  assert.equal(disabled.ok, true)
  assert.equal(loadCalls, 2, '1 load before write + 1 single post-write load shared by read() and verification')

  // 3. McpOperator reuses generation attached to integrations.operatorRead() without invoking mutate.generation().
  const seat = { home: root, root, epoch: 'e1' }
  let generationFallbackCalls = 0
  const operator = new McpOperator({
    capture: () => seat,
    read: () => integrations.operatorRead(),
    mutate: {
      generation: async (name) => {
        generationFallbackCalls++
        return integrations.operatorGeneration(name)
      },
      confirm: async () => true,
      apply: (action, name, g) => integrations.operatorMutate(action, name, g),
    },
  })

  loadCalls = 0
  const preview = await operator.run({ action: 'enable', name: 'docs', preview: true }, seat, new AbortController().signal)
  assert.equal(preview.ok, true)
  assert.equal(generationFallbackCalls, 0, 'preview uses generation captured atomically by operatorRead()')
  assert.equal(loadCalls, 1, 'preview calls source.load() once')

  loadCalls = 0
  const enabled = await operator.run({ action: 'enable', name: 'docs', generation: preview.ok ? preview.generation : undefined }, seat, new AbortController().signal)
  assert.equal(enabled.ok, true)
  assert.equal(generationFallbackCalls, 0, 'mutation uses generation captured atomically by operatorRead()')
  // 1 load in operatorRead + 1 pre-write load in operatorMutate + 1 post-write load in operatorMutate = 3 (down from 5).
  assert.equal(loadCalls, 3)

  // 4. Custom test seat whose read() does not come from integrations.operatorRead() still calls mutate.generation().
  let customGenCalls = 0
  const customOperator = new McpOperator({
    capture: () => seat,
    read: async () => ({ servers: [{ name: 'custom', state: 'unknown', freshness: 'not-checked', checkedAt: null }], omitted: false }),
    mutate: {
      generation: async () => {
        customGenCalls++
        return 'a'.repeat(64)
      },
      confirm: async () => true,
      apply: async () => ({ ok: true, server: { name: 'custom', state: 'disabled', freshness: 'not-checked', checkedAt: null }, omitted: false }),
    },
  })
  const customPreview = await customOperator.run({ action: 'disable', name: 'custom', preview: true }, seat, new AbortController().signal)
  assert.equal(customPreview.ok, true)
  assert.equal(customGenCalls, 1, 'custom test seat keeps mutate.generation intact')
})

test('s06-25: action-dismissal caches folded state per file version and invalidates cleanly on append', (t) => {
  const root = tempRoot(t, 'hobkin-s06-dismiss-')
  const now = Date.parse('2026-12-18T12:00:00Z')

  assert.deepEqual(readDismissedActionIds(root), [])
  assert.deepEqual(readRestorableDismissedActionIds(root), [])
  assert.equal(actionSelection(root, 'a1'), undefined)
  assert.deepEqual(actionSelectionNotices(root), [])

  beginActionSelection(root, { id: 'sel-incomplete', title: 'Ship release', choice: 'Ship' }, now)
  beginActionSelection(root, { id: 'sel-done', title: 'Restart check', choice: 'Yes' }, now + 1)
  finishActionSelection(root, 'sel-done', 'completed', { recipient: 'main', message: 'msg-1', status: 'queued' })

  const dismissed1 = readDismissedActionIds(root)
  assert.deepEqual(dismissed1, ['sel-incomplete', 'sel-done'])
  // Mutating returned arrays or objects must not corrupt cached folded state.
  dismissed1.push('mutated')
  assert.deepEqual(readDismissedActionIds(root), ['sel-incomplete', 'sel-done'])

  const doneSel = actionSelection(root, 'sel-done')
  assert.equal(doneSel?.outcome, 'completed')
  assert.equal(Object.isFrozen(doneSel?.delivery), true, 'nested delivery in cached selection remains frozen')

  const notices = actionSelectionNotices(root)
  assert.equal(notices.length, 1)
  assert.equal(notices[0]!.id, 'notice:action-answer:sel-incomplete')
  const noticesWithActive = actionSelectionNotices as (root: string, active?: Set<string>) => { id: string }[]
  assert.deepEqual(noticesWithActive(root, new Set(['sel-incomplete'])), [])

  // Appending a new receipt invalidates the versioned cache immediately.
  finishActionSelection(root, 'sel-incomplete', 'completed')
  assert.deepEqual(actionSelectionNotices(root), [])
  assert.equal(actionSelection(root, 'sel-incomplete')?.outcome, 'completed')

  // Restorations cannot restore selected items.
  recordActionRestorations(root, ['sel-incomplete'], now + 2)
  assert.deepEqual(readDismissedActionIds(root), ['sel-incomplete', 'sel-done'])
})

test('s06-20/s06-26: HTTP endpoints serialize once, accept default effort, group reviewedScreens, and agentTaskRows short-circuits missing durable', async (t) => {
  const token = 's06-test-token-999'
  const home = '/tmp/s06-home'
  const snapshot = {
    connection: 'connected',
    busy: false,
    main: { model: 'claude-sonnet-4-6', effort: 'default', requestedEffort: 'default', effectiveEffort: 'high' },
    hobkins: [{ id: 'a1b2c3d4', title: 'Worker', state: 'working', run: 'hobkin:a1b2c3d4:1', engine: { kind: 'tier', tier: 'mid', effort: 'default' } }],
    runs: [
      { id: 'hobkin:a1b2c3d4:1', scheduleId: 'hobkin.a1b2c3d4', title: 'Worker', kind: 'hobkin', state: 'running', model: 'openai/gpt-5', effort: 'high', requestedEffort: 'default', effectiveEffort: 'high' },
      { id: 'job-1', title: 'Job', kind: 'work', state: 'running', idle: true, model: 'openai/gpt-5', effort: 'medium', work: { slug: 'proj' } },
    ],
  } as unknown as WireSnapshot

  const agentHandler = agentInventoryHttp(token, () => home, () => snapshot)
  const integrationHandler = integrationInventoryHttp(token, () => home, () => ({
    epoch: 'e1',
    catalog: [{ id: 'alpha', name: 'Alpha', running: true }, { id: 'beta', name: 'Beta', running: false }],
    reviewedScreens: [{ id: 'home', integration: 'alpha' }, { id: 'detail', integration: 'alpha' }, { id: 'ignored', integration: 'beta' }],
    details: [
      { id: 'alpha', paused: false, external: false, declaredScreens: ['home', 'detail'], commands: [{ id: 'alpha.ping', runs: 'host', available: true }], workflowFolder: false },
      { id: 'beta', paused: true, external: false, declaredScreens: ['ignored'], commands: [], workflowFolder: false },
    ],
  }))

  const server = createServer((req, res) => {
    if (!agentHandler(req, res) && !integrationHandler(req, res)) res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const headers = { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home) }

  const listRes = await fetch(`http://127.0.0.1:${port}/agents/list`, { headers })
  assert.equal(listRes.status, 200)
  const listBody = (await listRes.json()) as { ok: boolean; agents: { id: string; effort: string; requestedEffort?: string }[] }
  assert.equal(listBody.ok, true)
  assert.equal(listBody.agents[0]!.effort, 'default')
  assert.equal(listBody.agents[0]!.requestedEffort, 'default')
  assert.equal(listBody.agents[1]!.id, 'durable:a1b2c3d4')
  assert.equal(listBody.agents[1]!.effort, 'high')
  assert.equal(listBody.agents[1]!.requestedEffort, 'default')

  const showRes = await fetch(`http://127.0.0.1:${port}/integrations/show/alpha`, { headers })
  assert.equal(showRes.status, 200)
  const showBody = (await showRes.json()) as { ok: boolean; integration: { screens: string[]; declaredScreens: string[] } }
  assert.deepEqual(showBody.integration.screens, ['home', 'detail'])
  assert.deepEqual(showBody.integration.declaredScreens, ['home', 'detail'])

  // agentTaskRows short-circuits before scanning jobActivity when durable is absent.
  let jobActivityEnumerated = false
  const trapJobs = new Proxy({}, {
    ownKeys() {
      jobActivityEnumerated = true
      return []
    },
  })
  assert.equal(agentTaskRows({ hobkins: [], jobActivity: trapJobs as WireSnapshot['jobActivity'] }, 'durable:deadbeef'), null)
  assert.equal(jobActivityEnumerated, false, 'missing durable returns null before Object.entries(jobs)')

  // ludicrousOperationsPath and projectPublishedPlan characterization.
  assert.equal(ludicrousOperationsPath('/ludicrous/preflight'), true)
  assert.equal(ludicrousOperationsPath('/ludicrous/unknown'), false)
  assert.equal(ludicrousOperationsPath(undefined), false)
  const validPlan = {
    areas: [
      { id: 'core', name: 'Core', depends: [], summary: 'Base' },
      { id: 'api', name: 'API', depends: ['core'], summary: null },
    ],
    questions: [
      { id: 'q1', question: 'Mode?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], pick: 'a', why: null },
    ],
  }
  assert.deepEqual(projectPublishedPlan(validPlan), validPlan)
  assert.equal(projectPublishedPlan({ ...validPlan, areas: [{ id: 'api', name: 'API', depends: ['missing'], summary: null }] }), null)
})

test('s06-27: summarizeFirstWord and firstWordTable preserve exact single-pass metrics, spreads, and ordering', () => {
  const events = [
    { type: 'turn_shown', id: 'm1', arrivedMs: 2100, shownMs: 2500 },
    { type: 'turn_prompt', id: 'm1', parts: { directions: 'd1', memory: 'm1' } },
    {
      type: 'run_performance',
      at: '2026-12-18T10:00:00.000Z',
      runId: 'm1',
      kind: 'main',
      engine: 'pi',
      model: 'openai/gpt-5',
      stages: { spawned: 100, ready: 500, prompted: 520, requested: 720, text: 2020 },
      steps: [{ input: 500, cacheRead: 30000 }],
    },
    { type: 'turn_prompt', id: 'm2', parts: { directions: 'd1', memory: 'm2' } },
    {
      type: 'run_performance',
      at: '2026-12-18T10:05:00.000Z',
      runId: 'm2',
      kind: 'main',
      engine: 'pi',
      model: 'openai/gpt-5',
      stages: { prompted: 100, requested: 250, text: 1250 },
      steps: [{ input: 40000, cacheRead: 1000 }],
    },
    {
      type: 'run_performance',
      at: '2026-12-18T09:55:00.000Z',
      runId: 'x1',
      kind: 'custom-kind',
      engine: 'custom-engine',
      model: 'z-model',
      stages: { prompted: 50, requested: 150, text: 650 },
    },
    { type: 'run_performance', runId: 'old1', firstObservedOutputMs: 1500 },
  ]

  const summary = summarizeFirstWord(events)
  assert.equal(summary.from, '2026-12-18T09:55:00.000Z')
  assert.equal(summary.to, '2026-12-18T10:05:00.000Z')
  assert.equal(summary.timed, 3)
  assert.equal(summary.untimed, 1)
  assert.deepEqual(summary.untimedFirstOutput, { median: 1500, p90: 1500, count: 1 })
  assert.deepEqual(summary.uncachedAfter, { turns: 1, parts: { memory: 1 }, nothing: 0 })
  assert.deepEqual(summary.rows.map((r) => `${r.kind}/${r.engine}/${r.model}`), [
    'main/pi/openai/gpt-5',
    'custom-kind/custom-engine/z-model',
  ])

  const mainRow = summary.rows[0]!
  assert.deepEqual(mainRow.wait, { median: 100, p90: 520, count: 2 })
  assert.deepEqual(mainRow.boot, { median: 400, p90: 400, count: 1 })
  assert.deepEqual(mainRow.request, { median: 150, p90: 200, count: 2 })
  assert.deepEqual(mainRow.think, { median: 1000, p90: 1300, count: 2 })
  assert.deepEqual(mainRow.text, { median: 1250, p90: 2020, count: 2 })
  assert.deepEqual(mainRow.arrived, { median: 2100, p90: 2100, count: 1 })
  assert.deepEqual(mainRow.shown, { median: 2500, p90: 2500, count: 1 })
  assert.deepEqual(mainRow.afterText, { median: 480, p90: 480, count: 1 })
  assert.deepEqual(mainRow.uncached, { turns: 1, of: 2 })

  const table = firstWordTable(summary)
  assert.match(table, /3 turns, 2026-12-18T09:55:00\.000Z to 2026-12-18T10:05:00\.000Z/)
  assert.match(table, /1 uncached main turns came after a change in the system prompt's parts: memory 1/)
})
