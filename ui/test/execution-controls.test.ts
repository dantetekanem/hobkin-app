import assert from 'node:assert/strict'
import { test } from 'node:test'

import { executionKey, executionTargets, latestMainExecutionResult, receiptText } from '../src/features/work/actions.ts'
import { applyHostMessage, initialHostState, type HostState } from '../src/lib/host/state.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { StartupForceArgs, StartupForceReceipt, StopExecutionArgs, StopExecutionReceipt } from '#shared/commands/registry.ts'

const row = { kind: 'main' as const, runId: 'turn:1', parentId: null, rootId: 'turn:1', label: 'hobkin', canStop: true, canForce: true }
const state = (): HostState => ({ ...initialHostState, home: '/isolated', link: 'open' as const, owner: { state: 'live' as const, limits: { images: 4, imageBytes: 1 } }, snapshot: { busy: false, stopControls: { home: '/isolated', epoch: 'host:1', targets: [row] } } })
const receipt = (args: StopExecutionArgs): StopExecutionReceipt => ({
  ...args,
  stop: { status: 'unknown' },
  closure: { status: 'unknown' },
  descendants: {
    status: 'unknown',
    agents: [],
    cleanupScope: 'captured-rpc-children',
    detachedCleanup: 'unknown',
  },
  queueRecovery: { status: 'unknown' },
})

test('retained live controls authorize exact UUID/root rows, not busy or observations', () => {
  const host = state()
  host.snapshot.stopControls!.targets.push(
    ...Array.from({ length: 5 }, (_, n) => ({
      ...row,
      kind: 'agent' as const,
      agentId: `uuid:${n}`,
      parentId: n ? `uuid:${n - 1}` : row.runId,
      label: 'duplicate',
    })),
  )
  assert.equal(executionTargets(host).length, 6)
  assert.equal(executionTargets({ ...host, link: 'lost' }).length, 0)
  assert.equal(executionTargets({ ...host, owner: null }).length, 0)
  assert.equal(executionTargets({ ...host, home: '/replacement' }).length, 0)
})

test('main feedback selects the latest explicit execution order', () => {
  const [base] = executionTargets(state())
  const a = { ...base!, runId: 'turn:A' }
  const b = { ...base!, runId: 'turn:B' }
  const results = { [executionKey(a)]: { target: a, text: 'A', order: 1 }, [executionKey(b)]: { target: b, text: 'B', order: 2 } }
  assert.equal(latestMainExecutionResult(undefined, results)?.target.runId, 'turn:B')
  assert.equal(latestMainExecutionResult(a, results)?.target.runId, 'turn:A')
})

test('Force runs independently of pending Stop; echoes and old epochs cannot publish', { timeout: 2000 }, async t => {
  globalThis.requestAnimationFrame = () => 0
  const { runExecution, useExecution } = await import('../src/features/work/store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  hostStore.setState(state(), true)
  const target = executionTargets(hostStore.getState())[0]!
  const calls: StopExecutionArgs[] = []
  let finish!: (r: StopExecutionReceipt) => void
  t.mock.method(HostConnection.prototype, 'command', (_name: string, args: StopExecutionArgs) => {
    calls.push(args)
    return args.mode === 'stop' ? new Promise(resolve => { finish = resolve }) : Promise.resolve(receipt(args))
  })
  const stop = runExecution(target, 'stop')
  await runExecution(target, 'stop')
  await runExecution(target, 'force')
  assert.deepEqual(calls.map(c => c.mode), ['stop', 'force'])
  assert.equal(useExecution.getState().pending[executionKey(target, 'stop')], true)
  assert.match(useExecution.getState().results[executionKey(target)]!.text, /closure unknown.*detached.*unknown/i)
  assert.ok(useExecution.getState().results[executionKey(target)]!.order > 0)
  finish(receipt(calls[0]!))
  await stop
  assert.equal(useExecution.getState().results[executionKey(target)]!.receipt?.mode, 'force', 'late Stop cannot downgrade the newer Force feedback')
  const old = runExecution(target, 'stop')
  hostStore.setState({ epoch: 2 })
  finish(receipt(calls[2]!)); await old
  assert.deepEqual(useExecution.getState().results, {})
  hostStore.setState(state(), true)
  t.mock.method(HostConnection.prototype, 'command', async (_name: string, args: StopExecutionArgs) =>
    receipt({ ...args, attemptId: 'wrong' }),
  )
  await assert.rejects(runExecution(target, 'force'), /receipt.*match/i)
  hostStore.setState({
    snapshot: {
      ...hostStore.getState().snapshot,
      stopControls: {
        ...hostStore.getState().snapshot.stopControls!,
        targets: [],
      },
    },
  })
  assert.equal(useExecution.getState().results[executionKey(target)]?.target.runId, target.runId, 'an error remains tied to its closed target')
  const nestedHost = state()
  nestedHost.snapshot.stopControls!.targets.push({
    ...row,
    kind: 'agent',
    agentId: 'owned:uuid:5',
    parentId: 'owned:uuid:4',
    label: 'duplicate',
  })
  hostStore.setState(nestedHost, true)
  const nested = executionTargets(hostStore.getState())[1]!
  let sent: StopExecutionArgs | undefined
  t.mock.method(HostConnection.prototype, 'command', async (_name: string, args: StopExecutionArgs) => {
    sent = args
    return receipt(args)
  })
  await runExecution(nested, 'force', 'not-approved')
  hostStore.setState({ snapshot: { ...hostStore.getState().snapshot, stopControls: { ...nestedHost.snapshot.stopControls!, targets: [nestedHost.snapshot.stopControls!.targets[0]!] } } })
  assert.equal(useExecution.getState().results[executionKey(nested)]?.target.agentId, nested.agentId)
  assert.deepEqual(sent!.target, { home: '/isolated', epoch: 'host:1', kind: 'agent', runId: 'turn:1', agentId: 'owned:uuid:5' })
  assert.equal(sent!.how, undefined)
  hostStore.setState(initialHostState, true)
})

test('Stop restores unread steering to the captured agent even after its turn disappears', async t => {
  globalThis.requestAnimationFrame = () => 0
  const { runExecution } = await import('../src/features/work/store.ts')
  const { agentDraftOf, changeAgentDraft } = await import('../src/features/work/use-agent-draft.ts')
  const { useAgentThreads } = await import('../src/features/work/agent-threads.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const runId = 'run:1'
  const host = state()
  host.snapshot.stopControls!.targets = [{ ...row, kind: 'run', runId, generation: 'generation:1' }]
  let finish!: () => void
  t.mock.method(HostConnection.prototype, 'command', (_name: string, args: StopExecutionArgs) =>
    new Promise(resolve => {
      finish = () => resolve({ ...receipt(args), queueRecovery: { status: 'confirmed', unsent: ['first', 'second'], noteIds: ['a', 'b'] } })
    }),
  )
  for (const durable of [true, false]) {
    const agent = durable ? 'hobkin:abc' : runId
    hostStore.setState({ ...host, snapshot: { ...host.snapshot, hobkins: durable ? [{ id: 'abc', run: runId } as HobkinSummary] : [] } }, true)
    if (!durable) useAgentThreads.setState({ notes: { [runId]: ['a', 'b', 'c'].map(id => ({ id, text: 'first', at: 1 })) } })
    const target = executionTargets(hostStore.getState())[0]!
    const stop = runExecution(target, 'stop')
    changeAgentDraft(agent, 'still typing')
    hostStore.setState({ snapshot: { stopControls: { ...host.snapshot.stopControls!, targets: [] } } })
    finish()
    await stop
    assert.equal(agentDraftOf(agent), 'first\n\nsecond\n\nstill typing')
    if (!durable) assert.deepEqual(useAgentThreads.getState().notes[runId]?.map(note => note.id), ['c'])
    changeAgentDraft(agent, '')
  }
  hostStore.setState(host, true)
  const old = runExecution(executionTargets(host)[0]!, 'stop')
  hostStore.setState({ epoch: 2 })
  finish()
  await old
  assert.equal(agentDraftOf(runId), '')
  useAgentThreads.setState({ notes: {} })
  hostStore.setState(initialHostState, true)
})

test('main recovery applies once after closure, preserving later draft and newly sent entries', { timeout: 2000 }, async t => {
  globalThis.requestAnimationFrame = () => 0
  const { useChat } = await import('../src/features/chat/chat-store.ts')
  const { useExecution } = await import('../src/features/work/store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  hostStore.setState(state(), true)
  const entry = { id: 1, text: 'queued', images: 0, at: 1, accepted: false }
  useChat.setState({ draft: { ...useChat.getState().draft, text: 'later draft' }, outbox: { ...useChat.getState().outbox, entries: [entry] } })
  let finish!: () => void
  t.mock.method(HostConnection.prototype, 'command', (_name: string, args: StopExecutionArgs) =>
    new Promise(resolve => {
      finish = () => resolve({
        ...receipt(args),
        queueRecovery: { status: 'confirmed', unsent: ['queued'] },
      })
    }),
  )
  useChat.getState().stop()
  useChat.setState({ outbox: { ...useChat.getState().outbox, entries: [entry, { ...entry, id: 2 }] } })
  hostStore.setState({ snapshot: { stopControls: { ...state().snapshot.stopControls!, targets: [] } } })
  finish(); await new Promise<void>(done => setImmediate(done))
  assert.equal(latestMainExecutionResult(undefined, useExecution.getState().results)?.target.runId, row.runId, 'feedback remains after the main target closes before its receipt')
  assert.match(useChat.getState().draft.text, /queued/)
  assert.match(useChat.getState().draft.text, /later draft/)
  assert.deepEqual(useChat.getState().outbox.entries.map(e => e.id), [2])
  hostStore.setState({ snapshot: state().snapshot })
  useChat.getState().stop()
  finish()
  await new Promise<void>(done => setImmediate(done))
  assert.equal(useChat.getState().draft.text.match(/queued/g)?.length, 1)
  t.mock.method(HostConnection.prototype, 'command', async (_name: string, args: StopExecutionArgs) => ({
    ...receipt(args),
    queueRecovery: { status: 'confirmed', unsent: ['duplicate'], alreadyReturned: true },
  }))
  useChat.getState().stop()
  await new Promise<void>(done => setImmediate(done))
  assert.doesNotMatch(useChat.getState().draft.text, /duplicate/)
  hostStore.setState(initialHostState, true)
})

test('unknown or rejected main recovery permits explicit Force without restoring twice or after disconnect', { timeout: 2000 }, async t => {
  const { useChat } = await import('../src/features/chat/chat-store.ts')
  const { useExecution } = await import('../src/features/work/store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const host = state(); host.snapshot.stopControls!.targets[0] = { ...row, runId: 'turn:2', rootId: 'turn:2' }
  hostStore.setState(host, true)
  const target = executionTargets(host)[0]!
  const settle = () => new Promise<void>(done => setImmediate(done))
  useChat.setState({ draft: { ...useChat.getState().draft, text: 'keep me' }, problem: null })
  let reject!: (error: Error) => void
  t.mock.method(HostConnection.prototype, 'command', (_name: string, args: StopExecutionArgs) => args.mode === 'stop' ? new Promise((_yes, no) => { reject = no }) : Promise.resolve({ ...receipt(args), queueRecovery: { status: 'unknown' } }))
  useChat.getState().stop()
  useChat.getState().stop('force', target); await settle()
  assert.equal(useChat.getState().draft.text, 'keep me')
  assert.equal(useExecution.getState().pending[executionKey(target, 'stop')], true)
  reject(Error('Superseded Stop rejection')); await settle()
  assert.equal(useChat.getState().problem, null, 'an older Stop error cannot replace the newer Force receipt')
  useChat.getState().stop()
  hostStore.setState({ link: 'lost' })
  reject(Error('Old rejected stop')); await settle()
  assert.equal(useChat.getState().problem, null)
  hostStore.setState({ link: 'open' })
  assert.deepEqual(executionTargets(hostStore.getState()), [], 'hello/open alone cannot resurrect old authority')
  hostStore.setState({ epoch: host.epoch + 1 })
  assert.equal(executionTargets(hostStore.getState()).length, 1)
  t.mock.method(HostConnection.prototype, 'command', async (_name: string, args: StopExecutionArgs) => ({ ...receipt(args), queueRecovery: { status: 'confirmed', unsent: ['already returned'], alreadyReturned: true } }))
  useChat.getState().stop('force', target); await settle()
  assert.equal(useChat.getState().draft.text, 'keep me')
  t.mock.method(HostConnection.prototype, 'command', async (_name: string, args: StopExecutionArgs) => ({ ...receipt(args), queueRecovery: { status: 'confirmed', unsent: ['once'] } }))
  useChat.getState().stop('force', target); await settle()
  assert.match(useChat.getState().draft.text, /once/)
  hostStore.setState(initialHostState, true)
})

test('receipt publication cannot restore a draft after a same-counter home replacement', { timeout: 2000 }, async t => {
  const { useChat } = await import('../src/features/chat/chat-store.ts')
  const { useExecution } = await import('../src/features/work/store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const host = state(); host.snapshot.stopControls!.targets[0] = { ...row, runId: 'turn:3', rootId: 'turn:3' }
  hostStore.setState(host, true)
  useChat.setState({ draft: { ...useChat.getState().draft, text: 'new home draft' } })
  t.mock.method(HostConnection.prototype, 'command', async (_name: string, args: StopExecutionArgs) => ({ ...receipt(args), queueRecovery: { status: 'confirmed', unsent: ['old home queue'] } }))
  const unsubscribe = useExecution.subscribe(current => { if (Object.keys(current.results).length) hostStore.setState({ home: '/replacement' }) })
  try {
    useChat.getState().stop(); await new Promise<void>(done => setImmediate(done))
    assert.equal(useChat.getState().draft.text, 'new home draft')
    assert.deepEqual(useExecution.getState().results, {})
  } finally { unsubscribe(); hostStore.setState(initialHostState, true) }
})

test('startup Force uses published custody without a model, and rejects stale confirmations', async () => {
  const actions = await import('../src/features/work/actions.ts')
  assert.equal(typeof actions.startupTarget, 'function')
  const host: HostState = { ...state(), snapshot: {}, owner: { state: 'opening', startup: { target: { home: '/isolated', epoch: 'owner:1', token: 'opening', sessionId: null }, receipt: null } } }
  const target = actions.startupTarget(host)!
  let sent = 0
  const answer = actions.confirmStartup(target, () => actions.startupTarget(host), () => { sent++ })
  answer(true); answer(true)
  assert.equal(sent, 1)
  const stale = actions.confirmStartup(target, () => actions.startupTarget(host), () => { sent++ })
  host.owner!.startup!.target = { ...target, sessionId: 'candidate' }
  stale(true)
  assert.equal(sent, 1)
  assert.equal(actions.startupTarget({ ...host, link: 'lost' }), null)
})

test('startup retry, independent Stop, owner settlement and stale replies keep separate custody', { timeout: 2000 }, async t => {
  const controls = await import('../src/features/work/store.ts')
  assert.equal(typeof controls.runStartupForce, 'function')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const target = { home: '/isolated', epoch: 'owner:1', token: 'reset', sessionId: null }
  const startup = { target, receipt: null }
  hostStore.setState({ ...state(), owner: { ...state().owner!, startup } }, true)
  const calls: StartupForceArgs[] = []
  const finishes: ((r: StartupForceReceipt) => void)[] = []
  const result = (args: StartupForceArgs): StartupForceReceipt => ({ ...args, fence: { status: 'confirmed' }, closure: { status: 'unknown' }, opening: { status: 'unknown' }, cleanup: { status: 'unknown' }, persistence: { status: 'committed', sessionId: 'saved' }, detachedCleanup: 'unknown', queueRecovery: 'not-applicable' })
  t.mock.method(HostConnection.prototype, 'command', (name: string, args: StartupForceArgs & StopExecutionArgs) => name === 'startup.force' ? new Promise(resolve => { calls.push(args); finishes.push(resolve) }) : Promise.resolve(receipt(args)))
  try {
    const first = controls.runStartupForce(target)
    await controls.runStartupForce(target)
    await controls.runExecution(executionTargets(hostStore.getState())[0]!, 'stop')
    assert.equal(calls.length, 1)
    finishes[0]!(result(calls[0]!)); await first
    assert.match(controls.useStartup.getState().text!, /fence confirmed.*closure unknown.*opening unknown.*cleanup unknown.*persistence committed.*detached cleanup unknown.*queue recovery not-applicable/i)
    const published = { ...result(calls[0]!), opening: { status: 'settled' as const } }
    hostStore.setState({ owner: { ...state().owner!, startup: { target, receipt: published } } })
    assert.match(controls.useStartup.getState().text!, /opening settled/)
    assert.equal(calls.length, 1, 'later owner settlement never replays Force')
    const retry = controls.runStartupForce(target)
    assert.notEqual(calls[0]!.attemptId, calls[1]!.attemptId)
    const settled = { ...result(calls[1]!), closure: { status: 'confirmed' as const }, cleanup: { status: 'settled' as const } }
    hostStore.setState({ owner: { ...state().owner!, startup: { target: null, receipt: settled } } })
    finishes[1]!(result(calls[1]!)); await retry
    assert.match(controls.useStartup.getState().text!, /closure confirmed.*cleanup settled/)
    hostStore.setState({ owner: { ...state().owner!, startup } })
    const old = controls.runStartupForce(target)
    hostStore.setState({ owner: { ...state().owner!, startup: { target: { ...target, sessionId: 'new' }, receipt: result(calls[2]!) } } })
    assert.equal(controls.useStartup.getState().text, null, 'a replacement drops the old attempt feedback immediately')
    const newer = controls.runStartupForce({ ...target, sessionId: 'new' })
    finishes[3]!(result(calls[3]!)); await newer
    finishes[2]!(result(calls[2]!)); await old
    assert.equal(controls.useStartup.getState().receipt?.target.sessionId, 'new')
    const disconnected = controls.runStartupForce({ ...target, sessionId: 'new' })
    hostStore.setState({ link: 'lost' }); hostStore.setState({ link: 'open' })
    finishes[4]!(result(calls[4]!)); await disconnected
    assert.equal(controls.useStartup.getState().text, null)
    await assert.rejects(controls.runStartupForce({ ...target, sessionId: 'new' }), /changed|disconnected/i)
    for (const boundary of [{ home: '/replacement' }, { epoch: 99 }]) {
      hostStore.setState({ ...state(), epoch: hostStore.getState().epoch + 1, owner: { state: 'opening', startup }, snapshot: {} }, true)
      const opening = controls.runStartupForce(target)
      assert.deepEqual(calls.at(-1)!.target, target, 'initial opening sends nullable identity without model or snapshot')
      const pending = calls.length - 1
      hostStore.setState(boundary)
      finishes[pending]!(result(calls[pending]!)); await opening
      assert.equal(controls.useStartup.getState().text, null)
      if ('home' in boundary) await assert.rejects(controls.runStartupForce(target), /changed|disconnected/i)
    }
  } finally { hostStore.setState(initialHostState, true) }
})

test('startup Force keeps a fresh failed-reset receipt and rejects inherited receipts', { timeout: 2000 }, async t => {
  const controls = await import('../src/features/work/store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const target = { home: '/isolated', epoch: 'owner:1', token: 'reset', sessionId: null }
  const startup = { target, receipt: null }
  hostStore.setState({ ...state(), owner: { state: 'opening', startup } }, true)
  let issued!: StartupForceArgs
  let finish!: (value: StartupForceReceipt) => void
  const result = (args: StartupForceArgs): StartupForceReceipt => ({ ...args, fence: { status: 'confirmed' }, closure: { status: 'unknown' }, opening: { status: 'unknown' }, cleanup: { status: 'unknown' }, persistence: { status: 'committed', sessionId: 'saved' }, detachedCleanup: 'unknown', queueRecovery: 'not-applicable' })
  t.mock.method(HostConnection.prototype, 'command', (_name: string, args: StartupForceArgs & StopExecutionArgs) => new Promise(resolve => { issued = args; finish = resolve }))
  try {
    const forcing = controls.runStartupForce(target)
    const observed = result(issued)
    hostStore.setState(applyHostMessage(hostStore.getState(), { type: 'state', rev: 1, owner: { state: 'opening', startup: { target, receipt: observed } } }), true)
    hostStore.setState(applyHostMessage(hostStore.getState(), { type: 'state', rev: 2, reset: true }), true)
    assert.equal(controls.useStartup.getState().receipt, null, 'a reset without an owner must not inherit an in-flight receipt')
    const final = { ...result(issued), closure: { status: 'confirmed' as const }, cleanup: { status: 'settled' as const } }
    const failed = applyHostMessage(hostStore.getState(), { type: 'state', rev: 3, reset: true, owner: { state: 'failed', message: 'opening fenced', startup: { target: null, receipt: final } } })
    hostStore.setState(failed, true)
    assert.equal(controls.useStartup.getState().receipt, final)
    assert.match(controls.useStartup.getState().text!, /closure confirmed.*cleanup settled/)
    finish(result(issued)); await forcing
    assert.equal(controls.useStartup.getState().receipt, final, 'the older Force reply cannot overwrite the final owner receipt')
    const inherited = applyHostMessage(hostStore.getState(), { type: 'state', rev: 4, reset: true, owner: { state: 'failed', message: 'still failed', startup: { target: null, receipt: final } } })
    hostStore.setState(inherited, true)
    assert.equal(controls.useStartup.getState().receipt, null, 'an epoch-only reset does not re-adopt the inherited receipt')
  } finally { hostStore.setState(initialHostState, true) }
})

test('receipt feedback keeps cancellation, closure and detached cleanup separate', () => {
  const args = { target: { home: '/isolated', epoch: 'host:1', kind: 'main' as const, runId: 'turn:1' }, mode: 'force' as const, attemptId: 'attempt' }
  assert.match(receiptText({ ...receipt(args), closure: { status: 'unsupported' } }), /unsupported/)
  assert.match(receiptText({ ...receipt(args), stop: { status: 'confirmed' }, closure: { status: 'confirmed' } }), /detached.*unknown/i)
})
