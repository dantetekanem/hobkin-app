import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { HobkinCreation } from 'hobkin/src/cli/application.mjs'
import type { HobkinConversation, HobkinSummary } from '#shared/protocol/hobkins.ts'
import { createClientTool } from '../src/client-tool.ts'
import { runCommand, Unavailable } from '../src/commands.ts'
import { hobkinHandlers, type HobkinsSeat } from '../src/hobkins.ts'
import { afterTest, Client, fakeCommands, fakeModelAccess, hostFor, temporaryDirectory } from './support.ts'

const summary: HobkinSummary = {
  id: 'a1b2c3d4',
  title: 'Fix the tests',
  cwd: '/tmp',
  engine: { kind: 'claude' },
  state: 'waiting',
  turns: 1,
  run: null,
  last: { status: 'completed', said: 'Done.', at: '2026-11-13T10:00:00.000Z' },
  waiting: { since: '2026-11-13T10:00:00.000Z', seen: false },
  createdAt: '2026-11-13T09:00:00.000Z',
}
const conversation: HobkinConversation = {
  hobkin: summary,
  turns: [{ n: 1, run: 'hobkin:a1b2c3d4:1', asked: 'Fix it.', askedAt: summary.createdAt, status: 'completed', reply: 'Done.', error: null, endedAt: summary.last!.at }],
}

/** A runtime that remembers what it was asked. */
function fixture(t: Parameters<typeof temporaryDirectory>[0], seat: Partial<HobkinsSeat> = {}, hobkins: unknown = undefined) {
  const home = temporaryDirectory(t)
  mkdirSync(join(home, 'work'))
  writeFileSync(join(home, 'a-file'), '')
  const calls: [string, ...unknown[]][] = []
  const runtime = hobkins === undefined
    ? {
        continueInProject: async () => { throw Error('Not expected while opening the chat.') },
        start: async (args: unknown) => {
          calls.push(['start', args])
          return { id: 'a1b2c3d4', run: 'hobkin:a1b2c3d4:1' }
        },
        say: async (id: string, args: unknown) => {
          calls.push(['say', id, args])
          return { started: true, queued: false, run: 'hobkin:a1b2c3d4:2' }
        },
        end: async (id: string) => {
          calls.push(['end', id])
          return { ok: true as const }
        },
        rename: async (id: string, title: string) => {
          calls.push(['rename', id, title])
          return { ...summary, title }
        },
        seen: async (id: string) => {
          calls.push(['seen', id])
          return { ok: true as const }
        },
        read: async (id: string) => {
          calls.push(['read', id])
          return conversation
        },
      }
    : hobkins
  const handlers = hobkinHandlers({
    app: () => ({ hobkins: runtime }) as never,
    claudeMissing: async () => null,
    modelProblem: () => null,
    home,
    ...seat,
  })
  return { handlers, calls, home }
}

const start = (cwd: string, engine: unknown = { kind: 'tier', tier: 'fast' }) => ({ text: 'Fix it.', cwd, engine })

test('the main hobkin reads a hobkin\'s turns and cannot start one or speak as the user', async (t) => {
  const { handlers } = fixture(t)
  const tool = createClientTool({ run: (name, args) => runCommand(handlers, name, args) })

  const read = await tool.execute('1', { action: 'run', name: 'hobkin.read', args: { id: 'a1b2c3d4' } })
  assert.deepEqual(read.details, conversation)
  const listed = (await tool.execute('2', { action: 'list' })).details as { name: string }[]
  assert.ok(listed.some((command) => command.name === 'hobkin.read'))

  const refused: [string, Record<string, unknown>][] = [
    ['hobkin.start', start('/tmp')],
    ['hobkin.say', { id: 'a1b2c3d4', text: 'Hello' }],
  ]
  for (const [name, args] of refused) {
    await assert.rejects(tool.execute('3', { action: 'run', name, args }), /cannot run/, name)
    assert.ok(!listed.some((command) => command.name === name), `${name} is not listed for hobkin`)
  }
})

test('a named compute choice can only start via the external-aware runtime, never the local fallback', async t => {
  const machine = { name: 'studio', workerId: '05950f7f-63f2-448a-a677-b51625f257ac', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: 'a'.repeat(64) }
  const calls: unknown[] = []
  const runtime = {
    start: () => { throw Error('must not start locally') },
    startOnCompute: async (args: unknown) => { calls.push(args); return { id: 'a1b2c3d4', run: null } },
  }
  const { handlers, home } = fixture(t, { externalCompute: true }, runtime)
  const args = { ...start(join(home, 'work')), machine }
  assert.deepEqual(await runCommand(handlers, 'hobkin.start', args), { ok: true, value: { id: 'a1b2c3d4', run: null } })
  const { pairedAt: _oldPairing, ...unpinned } = machine
  assert.equal((await runCommand(handlers, 'hobkin.start', { ...args, machine: unpinned })).ok, false)
  const { machine: _, ...local } = args
  assert.equal((await runCommand(handlers, 'hobkin.start', { ...local, subagentMachine: machine })).ok, true)
  assert.deepEqual(calls, [args, { ...local, subagentMachine: machine }])

  await runCommand(handlers, 'hobkin.start', args, {
    from: 'window',
    before: async call => {
      assert.deepEqual(call.args, args)
      assert.notStrictEqual((call.args as typeof args).machine, machine)
      return null
    },
    after: () => {},
  })

  const old = fixture(t, { externalCompute: true })
  const simulation = fixture(t, {}, runtime)
  for (const denied of [old.handlers, simulation.handlers]) {
    const outcome = await runCommand(denied, 'hobkin.start', args)
    assert.equal(!outcome.ok && outcome.error.code, 'unavailable')
  }
  assert.deepEqual(old.calls, [])
  assert.equal(calls.length, 3)
})

test('only a live workspace-aware window can start a named worker folder', async t => {
  const machine = { name: 'studio', workerId: '05950f7f-63f2-448a-a677-b51625f257ac', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: 'a'.repeat(64) }
  const workspace = { name: 'Unit_tests-2', source: 'empty', testing: false }
  const args = { ...start('~', { kind: 'pi', model: 'fixture/test', effort: 'low' }), machine, workspace }
  const calls: unknown[] = []
  const runtime = { startWorkspaceOnCompute: async (spec: unknown) => { calls.push(spec); return { id: summary.id, run: null } } }
  const home = join(temporaryDirectory(t), 'metadata-only-home') // No directory to stat or checkout to discover.
  const { handlers } = fixture(t, { externalCompute: true, home }, runtime)
  assert.equal((await runCommand(handlers, 'hobkin.start', args)).ok, true)
  for (const change of [
    { machine: undefined }, { machine: undefined, subagentMachine: machine }, { subagentMachine: machine },
    { mode: 'autoresearch' }, { engine: { kind: 'claude' } }, { cwd: '/tmp' },
    ...[null, false, { ...workspace, name: '../escape' }, { ...workspace, name: 'x'.repeat(49) },
      { ...workspace, testing: 'true' }, { name: 'scratch', source: 'empty' },
      { ...workspace, source: 'other' }, { ...workspace, cwd: '/' }].map(workspace => ({ workspace })),
  ]) assert.equal((await runCommand(handlers, 'hobkin.start', { ...args, ...change })).ok, false)
  const legacy = { start: runtime.startWorkspaceOnCompute, startOnCompute: runtime.startWorkspaceOnCompute }
  for (const denied of [fixture(t, { externalCompute: true }, legacy), fixture(t, {}, runtime)]) {
    assert.equal((await runCommand(denied.handlers, 'hobkin.start', args)).ok, false)
  }
  assert.deepEqual(calls, [{ ...args, cwd: home }])
})

test('only the live window can submit the next externally authorized turn', async t => {
  const calls: string[] = []
  const response = { started: true, queued: false, run: 'hobkin:a1b2c3d4:2' }
  const runtime = {
    say: async () => { calls.push('ordinary'); return response },
    sayOnCompute: async () => { calls.push('window'); return response },
  }
  const args = { id: 'a1b2c3d4', text: 'Next turn' }
  const expectedWorker = { name: 'studio', workerId: '05950f7f-63f2-448a-a677-b51625f257ac', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: 'a'.repeat(64) }
  const { handlers } = fixture(t, { externalCompute: true }, runtime)
  assert.equal((await runCommand(handlers, 'hobkin.say', { ...args, expectedWorker })).ok, true)
  assert.equal((await runCommand(handlers, 'hobkin.say', args)).ok, true)
  for (const denied of [fixture(t, {}, runtime).handlers, fixture(t, { externalCompute: true }, { say: runtime.say }).handlers])
    assert.equal((await runCommand(denied, 'hobkin.say', { ...args, expectedWorker })).ok, false)
  assert.deepEqual(calls, ['window', 'ordinary'])
})

test('the main hobkin lists and messages hobkins through the client tool', async (t) => {
  const calls: unknown[][] = []
  const reached = { hobkins: [{ id: 'a1b2c3d4', title: 'Fix the tests', state: 'waiting' as const }] }
  const runtime = {
    reach: async () => (calls.push(['reach']), reached),
    tell: async (id: string, args: unknown) => (calls.push(['tell', id, args]), { started: true, queued: false, run: 'hobkin:a1b2c3d4:2' }),
  }
  const { handlers } = fixture(t, {}, runtime)
  const tool = createClientTool({ run: (name, args) => runCommand(handlers, name, args) })

  const listed = (await tool.execute('1', { action: 'list' })).details as { name: string }[]
  assert.ok(listed.some((command) => command.name === 'hobkin.list') && listed.some((command) => command.name === 'hobkin.tell'))
  assert.deepEqual((await tool.execute('2', { action: 'run', name: 'hobkin.list', args: {} })).details, reached)
  const told = await tool.execute('3', { action: 'run', name: 'hobkin.tell', args: { id: 'a1b2c3d4', text: 'The user wants the tests fixed first.' } })
  assert.deepEqual(told.details, { started: true, queued: false, run: 'hobkin:a1b2c3d4:2' })
  assert.deepEqual(calls, [['reach'], ['tell', 'a1b2c3d4', { text: 'The user wants the tests fixed first.' }]])

  // A message is a note: a longer one is refused before it reaches the runtime, and so is one with no hobkin.
  await assert.rejects(tool.execute('4', { action: 'run', name: 'hobkin.tell', args: { id: 'a1b2c3d4', text: 'x'.repeat(4097) } }))
  await assert.rejects(tool.execute('5', { action: 'run', name: 'hobkin.tell', args: { text: 'Hello' } }))
  assert.equal(calls.length, 2)

  // A runtime with durable hobkins but from before messages says to restart.
  const { handlers: older } = fixture(t, {}, { read: async () => conversation })
  const sentence = 'This hobkin cannot pass messages between hobkins yet. Restart the app to load them.'
  for (const [name, args] of [['hobkin.list', {}], ['hobkin.tell', { id: 'a1b2c3d4', text: 'Hi' }]] as const) {
    assert.deepEqual(await runCommand(older, name, args), { ok: false, error: { code: 'unavailable', message: sentence } }, name)
  }
})

test('the folder is expanded against the home, and must be an absolute folder that exists', async (t) => {
  const { handlers, calls, home } = fixture(t)
  await handlers['hobkin.start']!(start('~/work') as never)
  await handlers['hobkin.start']!(start('~') as never)
  assert.deepEqual(calls.map(([, args]) => (args as { cwd: string }).cwd), [join(home, 'work'), home])

  for (const cwd of ['work', './work', join(home, 'missing'), join(home, 'a-file')]) {
    await assert.rejects(Promise.resolve(handlers['hobkin.start']!(start(cwd) as never)), (error: Error) => error instanceof Unavailable && /folder/.test(error.message), cwd)
  }
  assert.equal(calls.length, 2, 'a refused folder starts nothing')
})

test('a Home Autoresearch conversation keeps its mode without checking the extension until a project is selected', async (t) => {
  const asked: string[] = []
  const missing = 'pi-autoresearch is not installed, so Autoresearch cannot run. Settings › Check this Mac installs it.'
  const { handlers, calls, home } = fixture(t, { autoresearchMissing: async (cwd) => (asked.push(cwd), cwd.endsWith('work') ? missing : null) })
  const autoresearch = (cwd: string) => ({ ...start(cwd), text: '/autoresearch optimize the sort', mode: 'autoresearch' })

  await handlers['hobkin.start']!({ ...autoresearch('~'), text: 'Where should I optimize the sort?' } as never)
  assert.deepEqual(calls, [['start', { cwd: home, engine: { kind: 'tier', tier: 'fast' }, text: 'Where should I optimize the sort?', mode: 'autoresearch' }]])
  await assert.rejects(Promise.resolve(handlers['hobkin.start']!(autoresearch('~/work') as never)), (error: Error) => error instanceof Unavailable && error.message === missing)
  assert.equal(calls.length, 1, 'a refused folder starts nothing')

  const old = fixture(t, {}, { start: async () => { throw Error('must not start an experiment in Home') } })
  const legacy = await runCommand(old.handlers, 'hobkin.start', { ...autoresearch('~'), discussGoal: true })
  assert.ok(!legacy.ok && legacy.error.code === 'unavailable', JSON.stringify(legacy))

  // Only Autoresearch asks.
  await handlers['hobkin.start']!(start('~/work') as never)
  assert.deepEqual(asked, [join(home, 'work')])
  assert.equal('mode' in (calls[1]![1] as object), false)
})

test('a Claude hobkin is refused with the reason while Claude Code cannot run', async (t) => {
  const { handlers, calls, home } = fixture(t, { claudeMissing: async () => 'Claude Code is not installed on this Mac.' })
  await assert.rejects(Promise.resolve(handlers['hobkin.start']!(start(home, { kind: 'claude' }) as never)), (error: Error) => error instanceof Unavailable && error.message === 'Claude Code is not installed on this Mac.')
  await handlers['hobkin.start']!(start(home) as never)
  assert.equal(calls.length, 1, 'a tier is not held back by it')
})

test('launch provenance requires a compatible engine and a runtime that can save it before starting', async (t) => {
  const { handlers, calls, home } = fixture(t)
  for (const [engine, selectedTier] of [
    [{ kind: 'claude' }, 'mid'],
    [{ kind: 'pi', model: 'anthropic/x', effort: 'high' }, null],
  ]) {
    const outcome = await runCommand(handlers, 'hobkin.start', { cwd: home, engine, selectedTier })
    assert.equal(!outcome.ok && outcome.error.code, 'unavailable')
  }
  for (const [engine, selectedTier] of [
    [{ kind: 'claude' }, null],
    [{ kind: 'pi', model: 'anthropic/x', effort: 'high' }, 'mid'],
    [{ kind: 'tier', tier: 'mid' }, 'mid'],
    [{ kind: 'claude' }, 'unknown'],
  ]) {
    const outcome = await runCommand(handlers, 'hobkin.start', { cwd: home, engine, selectedTier })
    assert.equal(outcome.ok, false)
  }
  assert.deepEqual(calls, [])
})

test('a displayed tier launch must still match the current CLI override before it starts', async (t) => {
  const current: ReturnType<NonNullable<HobkinsSeat['tierOverrides']>> = { claude: {}, antigravity: {} }
  const starts: unknown[] = []
  const runtime = {
    start: async (args: unknown) => (starts.push(args), { id: 'a1b2c3d4', run: null }),
    change: async () => {},
  }
  const { handlers, home } = fixture(t, { tierOverrides: () => current, autoresearchMissing: async () => null }, runtime)
  const startCliTier = (engine: unknown, selectedTier: string) => runCommand(handlers, 'hobkin.start', { cwd: home, engine, selectedTier })
  const refused = await startCliTier({ kind: 'claude', model: 'opus', effort: 'high' }, 'mid')
  assert.equal(refused.ok, false, 'a cached Claude choice with no current override must not fall through to a CLI launch')
  assert.match(!refused.ok ? refused.error.message : '', /refresh.*tier.*try again/i)
  assert.deepEqual(starts, [])

  current.claude.mid = { model: 'opus', effort: 'high' }
  const matchingClaude = await startCliTier({ kind: 'claude', model: 'opus', effort: 'high' }, 'mid')
  assert.equal(matchingClaude.ok, true)

  const changedModel = await startCliTier({ kind: 'claude', model: 'sonnet', effort: 'high' }, 'mid')
  assert.equal(changedModel.ok, false, 'the displayed model must still match')
  const changedEffort = await startCliTier({ kind: 'claude', model: 'opus', effort: 'medium' }, 'mid')
  assert.equal(changedEffort.ok, false, 'the displayed effort must still match')

  current.antigravity.mid = { model: 'gemini-4-neon-high', effort: 'high' }
  const lowerPriority = await startCliTier({ kind: 'antigravity', model: 'gemini-4-neon-high', effort: 'high' }, 'mid')
  assert.equal(lowerPriority.ok, false, 'Claude routing takes precedence over Antigravity')
  const implicitTier = await runCommand(handlers, 'hobkin.start', { cwd: home, engine: { kind: 'tier', tier: 'mid' } })
  assert.equal(implicitTier.ok, false, 'a generic Pi tier must not be silently rerouted to Claude')

  delete current.claude.mid
  const changedAntigravity = await startCliTier({ kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' }, 'mid')
  assert.equal(changedAntigravity.ok, false, 'the displayed Antigravity slug must still match the saved override')
  const matchingAntigravity = await startCliTier({ kind: 'antigravity', model: 'gemini-4-neon-high', effort: 'high' }, 'mid')
  assert.equal(matchingAntigravity.ok, true)
  const autoresearch = await runCommand(handlers, 'hobkin.start', {
    cwd: join(home, 'work'), engine: { kind: 'tier', tier: 'mid' }, mode: 'autoresearch',
  })
  assert.equal(autoresearch.ok, true, 'Autoresearch always runs on Pi despite CLI tier overrides')
  const custom = await runCommand(handlers, 'hobkin.start', {
    cwd: home, engine: { kind: 'pi', model: 'openai/gpt-test', effort: 'high' }, selectedTier: null,
  })
  assert.equal(custom.ok, true, 'custom choices are not checked as tier launches')
  assert.equal(starts.length, 4, 'only matching tier choices and explicitly exempt launches may start')
})

test('a failed provenance write reports the created hobkin instead of requesting another launch', async (t) => {
  const calls: string[] = []
  const receipt = { id: summary.id, run: null }
  const { handlers, home } = fixture(t, {}, {
    start: async () => (calls.push('start'), receipt),
    change: async () => { calls.push('change'); throw new Error('Save failed') },
  })
  const outcome = await runCommand(handlers, 'hobkin.start', { cwd: home, engine: { kind: 'claude', model: 'sonnet', effort: 'high' }, selectedTier: 'mid' })
  assert.equal(outcome.ok, true)
  if (outcome.ok) {
    const created = outcome.value as typeof receipt & { warning: string }
    assert.deepEqual({ id: created.id, run: created.run }, receipt)
    assert.match(created.warning, /Save failed/)
  }
  assert.deepEqual(calls, ['start', 'change'])
})

test('a Pi model that cannot run is refused with the reason', async (t) => {
  const seen: unknown[] = []
  const { handlers, calls, home } = fixture(t, { modelProblem: (model, effort) => (seen.push([model, effort]), 'Anthropic is not connected.') })
  await assert.rejects(Promise.resolve(handlers['hobkin.start']!(start(home, { kind: 'pi', model: 'anthropic/x', effort: 'high' }) as never)), (error: Error) => error instanceof Unavailable && error.message === 'Anthropic is not connected.')
  assert.deepEqual(seen, [['anthropic/x', 'high']])
  assert.equal(calls.length, 0)
})

test('a runtime from before durable hobkins says to restart the app', async (t) => {
  const { home } = fixture(t)
  const old = hobkinHandlers({ app: () => ({}) as never, claudeMissing: async () => null, modelProblem: () => null, home })
  const sentence = 'This hobkin does not have durable hobkins yet. Restart the app to load them.'
  const commands = [
    ['hobkin.start', start(home)],
    ['hobkin.say', { id: 'a1b2c3d4', text: 'x' }],
    ['hobkin.end', { id: 'a1b2c3d4' }],
    ['hobkin.rename', { id: 'a1b2c3d4', title: 'x' }],
    ['hobkin.seen', { id: 'a1b2c3d4' }],
    ['hobkin.read', { id: 'a1b2c3d4' }],
  ] as const
  for (const [name, args] of commands) {
    const outcome = await runCommand(old, name, args)
    assert.deepEqual(outcome, { ok: false, error: { code: 'unavailable', message: sentence } }, name)
  }
})

test("a runtime refusal becomes the command's reason", async (t) => {
  const refusing = new Proxy({}, { get: () => async () => { throw new Error('Twelve hobkins are kept. End one first.') } })
  const { handlers, home } = fixture(t, {}, refusing)
  const outcome = await runCommand(handlers, 'hobkin.start', start(home))
  assert.deepEqual(outcome, { ok: false, error: { code: 'unavailable', message: 'Twelve hobkins are kept. End one first.' } })
  assert.deepEqual(await runCommand(handlers, 'hobkin.end', { id: 'a1b2c3d4' }), { ok: false, error: { code: 'unavailable', message: 'Twelve hobkins are kept. End one first.' } })
})

test('the other commands pass straight through', async (t) => {
  const { handlers, calls } = fixture(t)
  assert.deepEqual(await handlers['hobkin.say']!({ id: 'a1b2c3d4', text: 'Go on.', noteId: '0b7e4f2a-3c5d-4e6f-8a9b-1c2d3e4f5a6b' }), { started: true, queued: false, run: 'hobkin:a1b2c3d4:2' })
  await handlers['hobkin.rename']!({ id: 'a1b2c3d4', title: 'New' })
  await handlers['hobkin.seen']!({ id: 'a1b2c3d4' })
  await handlers['hobkin.end']!({ id: 'a1b2c3d4' })
  assert.deepEqual(calls, [
    ['say', 'a1b2c3d4', { text: 'Go on.', noteId: '0b7e4f2a-3c5d-4e6f-8a9b-1c2d3e4f5a6b' }],
    ['rename', 'a1b2c3d4', 'New'],
    ['seen', 'a1b2c3d4'],
    ['end', 'a1b2c3d4'],
  ])
})

test('a message to a hobkin passes the time the user sent it on unchanged, and leaves it out when none came', async (t) => {
  const { handlers, calls } = fixture(t)
  await runCommand(handlers, 'hobkin.say', { id: 'a1b2c3d4', text: 'Go on.', sentAt: 1763114400000 })
  await runCommand(handlers, 'hobkin.say', { id: 'a1b2c3d4', text: 'And then?' })
  assert.deepEqual(calls, [
    ['say', 'a1b2c3d4', { text: 'Go on.', sentAt: 1763114400000 }],
    ['say', 'a1b2c3d4', { text: 'And then?' }],
  ])
})

test('launch provenance is native record data, read in snapshots and after reopening', async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  // This scripted host starts no models; the fake executable only satisfies the installed Claude check.
  const { bin } = fakeCommands(t, ['claude'])
  const claudeSettings = join(root, 'client', 'claude-code.json')
  mkdirSync(join(root, 'client'), { recursive: true })
  writeFileSync(claudeSettings, JSON.stringify({ tiers: { mid: { model: 'sonnet', effort: 'high' } } }))
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path ?? ''}`
  afterTest(t, () => { if (path === undefined) delete process.env.PATH; else process.env.PATH = path })
  const host = await hostFor(t, { root, access: async () => fakeModelAccess({ stored: ['openai'] }).access })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const cwd = temporaryDirectory(t)
  const claude = { kind: 'claude', model: 'sonnet', effort: 'high' }
  const pi = { kind: 'pi', model: 'openai/gpt-test', effort: 'high' }
  const choices = [
    { engine: claude, selectedTier: 'mid' },
    { engine: pi, selectedTier: null },
    { engine: pi },
    { engine: claude },
    { engine: { kind: 'tier', tier: 'mid' } },
  ]
  const kept: { id: string; engine: unknown }[] = []
  for (const choice of choices) {
    if (choice.engine.kind === 'tier') writeFileSync(claudeSettings, JSON.stringify({ tiers: {} }))
    const started = await client.run<{ id: string; run: null; warning?: string }>('hobkin.start', { cwd, ...choice })
    assert.equal(started.run, null)
    assert.equal(started.warning, undefined)
    const engine = choice.selectedTier === undefined ? choice.engine : { ...choice.engine, tier: choice.selectedTier }
    kept.push({ id: started.id, engine })
    const read = await client.run<HobkinConversation>('hobkin.read', { id: started.id })
    assert.deepEqual(read.hobkin.engine, engine)
    await client.until((view) => JSON.stringify(view.snapshot.hobkins?.find((item) => item.id === started.id)?.engine) === JSON.stringify(engine), 'snapshot to preserve provenance')
  }
  client.close()
  await host.close()

  const reopened = await Client.connect(await hostFor(t, { root }))
  afterTest(t, () => reopened.close())
  await reopened.live()
  for (const { id, engine } of kept) {
    assert.deepEqual(reopened.view.snapshot.hobkins?.find((item) => item.id === id)?.engine, engine)
    assert.deepEqual((await reopened.run<HobkinConversation>('hobkin.read', { id })).hobkin.engine, engine)
  }
})

test('a hobkin started from the window runs its turn, waits, takes another message and ends', async (t) => {
  // The real host over hobkin's real runtime, with the scripted job runner, which answers at once and runs no model.
  const host = await hostFor(t)
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const folder = temporaryDirectory(t)
  const hobkins = () => client.view.snapshot.hobkins ?? []

  const started = await client.run<{ id: string; run: string }>('hobkin.start', { text: 'Look at the tests.\nThen say what you saw.', cwd: folder, engine: { kind: 'tier', tier: 'fast' } })
  assert.match(started.id, /^[0-9a-f]{8}$/)
  assert.equal(started.run, `hobkin:${started.id}:1`)
  await client.until(() => hobkins()[0]?.state === 'waiting', 'the first turn to end')
  const waiting = hobkins()[0]!
  assert.deepEqual(
    [waiting.id, waiting.title, waiting.cwd, waiting.engine, waiting.turns, waiting.run, waiting.last?.status, waiting.waiting?.seen],
    [started.id, 'Look at the tests.', folder, { kind: 'tier', tier: 'fast' }, 1, null, 'completed', false],
  )
  // Its turn is the hobkin's own: no report of it waits in Reports.
  assert.equal((client.view.snapshot as { reports?: { id: string }[] }).reports?.some((report) => report.id === started.run) ?? false, false)

  const said = await client.run<{ started: boolean; queued: boolean; run: string }>('hobkin.say', { id: started.id, text: 'And the build?' })
  assert.deepEqual(said, { started: true, queued: false, run: `hobkin:${started.id}:2` })
  await client.until(() => hobkins()[0]?.turns === 2 && hobkins()[0]?.state === 'waiting', 'the second turn to end')

  const read = await client.run<HobkinConversation>('hobkin.read', { id: started.id })
  assert.deepEqual(read.turns.map(({ n, asked, status }) => [n, asked, status]), [
    [1, 'Look at the tests.\nThen say what you saw.', 'completed'],
    [2, 'And the build?', 'completed'],
  ])
  assert.ok(read.turns.every((turn) => typeof turn.reply === 'string' && turn.reply.length > 0))

  await client.run('hobkin.seen', { id: started.id })
  await client.until(() => hobkins()[0]?.waiting?.seen === true, 'the wait to read as seen')

  const refused = await client.command('hobkin.start', { text: 'Hello', cwd: join(folder, 'missing'), engine: { kind: 'tier', tier: 'fast' } })
  assert.equal(!refused.ok && refused.error.code, 'unavailable')

  await client.run('hobkin.end', { id: started.id })
  await client.until(() => hobkins().length === 0, 'the hobkin to leave the list')

  // Started with nothing to do, it waits with no turn, and its first message is its first turn and its name.
  const empty = await client.run<{ id: string; run: string | null }>('hobkin.start', { cwd: folder, engine: { kind: 'tier', tier: 'fast' } })
  assert.equal(empty.run, null)
  await client.until(() => hobkins()[0]?.id === empty.id, 'the new hobkin to be listed')
  assert.deepEqual([hobkins()[0]!.title, hobkins()[0]!.state, hobkins()[0]!.turns, hobkins()[0]!.run], ['New hobkin', 'waiting', 0, null])
  assert.deepEqual(await client.run('hobkin.say', { id: empty.id, text: 'Count the tests.' }), { started: true, queued: false, run: `hobkin:${empty.id}:1` })
  await client.until(() => hobkins()[0]?.turns === 1 && hobkins()[0]?.state === 'waiting', 'its first turn to end')
  assert.equal(hobkins()[0]!.title, 'Count the tests.')
})

test('local start forwards only private creation proof and keeps the public receipt unchanged', async t => {
  const birth = { id: summary.id, run: conversation.turns[0]!.run, createdAt: summary.createdAt }
  const receipt = { id: birth.id, run: birth.run }
  const calls: unknown[][] = []
  const { handlers, home } = fixture(t, {}, {
    async start(...args: [unknown, ((proof: HobkinCreation) => void)?]) {
      calls.push(args)
      args[1]?.(birth)
      return receipt
    },
  })
  const input = { text: 'Update', cwd: home, engine: { kind: 'tier', tier: 'mid' } } as const
  const births: HobkinCreation[] = []
  assert.deepEqual(await handlers['hobkin.start'](input, proof => births.push(proof)), receipt)
  assert.deepEqual(births, [birth])
  assert.equal(calls[0]!.length, 2)
  assert.deepEqual(await runCommand(handlers, 'hobkin.start', input), { ok: true, value: receipt })
  assert.equal(calls[1]!.length, 1)
  assert.deepEqual(calls[1]![0], calls[0]![0])
})

test('Persistent reaches the runtime only for a supported local Pi chat', async (t) => {
  const model = 'openai/gpt-6.3-astra'
  const engine = { kind: 'pi', model, effort: 'persistent' } as const
  const choice = { id: 'gpt-6.3-astra', provider: 'openai', name: 'Astra', thinking: ['high'], contextWindow: null, persistent: true as const }
  const calls: [string, unknown][] = []
  let current: HobkinSummary = { ...summary, engine: { ...engine, effort: 'high' } }
  const lowModel = { ...choice, id: 'other', thinking: ['low'], persistent: undefined }
  let available = [choice, lowModel]
  let tierModel = 'openai/other'
  const machine = { name: 'studio', workerId: '05950f7f-63f2-448a-a677-b51625f257ac', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: 'a'.repeat(64) }
  const { handlers, home } = fixture(t, { models: async () => ({ providers: [], models: available }) }, {
    start: async (args: { engine: unknown }) => (calls.push(['start', args.engine]), { id: summary.id, run: null }),
    read: async () => ({ ...conversation, hobkin: current }),
    binding: () => ({ model: tierModel }),
    changeEngine: async (_id: string, change: unknown) => (calls.push(['change', change]), { engine, turn: null }),
  })
  const start = { cwd: home, engine }
  const change = { id: summary.id, effort: 'persistent' }
  assert.equal((await runCommand(handlers, 'hobkin.start', start)).ok, true)
  assert.equal((await runCommand(handlers, 'hobkin.change', change)).ok, true)
  assert.deepEqual(calls, [['start', engine], ['change', { effort: 'persistent' }]])
  current = { ...current, mode: 'autoresearch' }
  assert.equal((await runCommand(handlers, 'hobkin.change', change)).ok, false)
  current = { ...summary, engine: { kind: 'tier', tier: 'mid' } }
  assert.equal((await runCommand(handlers, 'hobkin.change', change)).ok, false)
  tierModel = model
  assert.equal((await runCommand(handlers, 'hobkin.change', change)).ok, true)
  assert.deepEqual(calls.at(-1), ['change', { effort: 'persistent' }])
  for (const destination of [{ machine }, { subagentMachine: machine }]) {
    current = { ...summary, ...destination, engine }
    assert.equal((await runCommand(handlers, 'hobkin.change', change)).ok, false)
    assert.equal((await runCommand(handlers, 'hobkin.start', { ...start, ...destination })).ok, false)
  }
  current = { ...summary, engine }
  assert.equal((await runCommand(handlers, 'hobkin.start', { ...start, mode: 'autoresearch' })).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.change', { id: summary.id, model: 'other' })).ok, true)
  assert.deepEqual(calls.at(-1), ['change', { model: 'openai/other', effort: 'low' }])
  available = []
  assert.equal((await runCommand(handlers, 'hobkin.start', start)).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.change', change)).ok, false)
  assert.equal(calls.length, 4)
})
