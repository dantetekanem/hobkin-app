import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMMANDS } from '#shared/commands/registry.ts'
import type { BackgroundCommand } from '#shared/protocol/background-commands.ts'
import { BackgroundCommandReader, backgroundCommandHandlers, backgroundCommandOperationsOf } from '../src/background-commands.ts'
import { createClientTool } from '../src/client-tool.ts'
import { runCommand, Unavailable, type CommandHooks } from '../src/commands.ts'

const SERVER: BackgroundCommand = { id: '0123456789abcdef', owner: { kind: 'main' }, name: 'Dev server', state: 'running', startedAt: '2027-01-01T18:00:00.000Z' }
const BUILD: BackgroundCommand = { ...SERVER, id: 'fedcba9876543210', owner: { kind: 'run', id: 'session:ship' }, name: 'Build', state: 'succeeded', endedAt: '2027-01-01T18:02:00.000Z', exitCode: 0 }
const UNKNOWN = '00000000000000aa'
const NAMES = ['background.stop', 'background.output'] as const

/** Hobkin's application as far as background commands go, answering as the runtime does. */
class FakeApplication {
  readonly calls: string[][] = []
  stopped: unknown = { ok: true }
  output: unknown = { ok: true, id: SERVER.id, stdout: 'ready\n', stderr: 'warning\n', truncated: false }

  async stopBackgroundCommand(id: string) {
    this.calls.push(['stop', id])
    return this.stopped
  }

  async backgroundCommandOutput(id: string) {
    this.calls.push(['output', id])
    return this.output
  }
}

/** Records what integrations would hear, which for these commands is nothing. */
function windowHooks(from: CommandHooks['from'] = 'window') {
  const heard: unknown[] = []
  const hooks: CommandHooks = { from, before: async (call) => (heard.push(call), null), after: (done) => void heard.push(done) }
  return { heard, hooks }
}

function seat(app: object = new FakeApplication(), commands: readonly BackgroundCommand[] | undefined = [SERVER, BUILD]) {
  const handlers = backgroundCommandHandlers({ operations: () => backgroundCommandOperationsOf(app), commands: () => commands })
  return (name: string, args: unknown, hooks = windowHooks().hooks) => runCommand(handlers, name, args, hooks)
}

const refusal = (message: string) => ({ ok: false, error: { code: 'unavailable', message } })

test('stop and output each reach the runtime once and answer in the shape the window reads', async () => {
  const app = new FakeApplication()
  const run = seat(app)
  assert.deepEqual(await run('background.stop', { id: SERVER.id }), { ok: true, value: {} })
  assert.deepEqual(await run('background.output', { id: SERVER.id }), { ok: true, value: { id: SERVER.id, stdout: 'ready\n', stderr: 'warning\n', truncated: false } })
  assert.deepEqual(app.calls, [['stop', SERVER.id], ['output', SERVER.id]])
})

test('a finished command still shows its output, and has nothing to stop', async () => {
  const app = new FakeApplication()
  app.output = { ok: true, id: BUILD.id, stdout: 'built', stderr: '', truncated: true }
  const run = seat(app)
  assert.deepEqual(await run('background.output', { id: BUILD.id }), { ok: true, value: { id: BUILD.id, stdout: 'built', stderr: '', truncated: true } })
  assert.deepEqual(await run('background.stop', { id: BUILD.id }), refusal('"Build" has already ended, so there is nothing to stop.'))
  assert.deepEqual(app.calls, [['output', BUILD.id]])
})

test('a command the window was not sent is refused, and the runtime is never asked', async () => {
  const app = new FakeApplication()
  for (const run of [seat(app), seat(app, [])]) {
    for (const name of NAMES) assert.deepEqual(await run(name, { id: UNKNOWN }), refusal('Hobkin has no such background command.'))
  }
  assert.deepEqual(app.calls, [])
})

test("the runtime's refusal comes back in its own words, cut short, and an answer it does not know is a refusal too", async () => {
  const app = new FakeApplication()
  const run = seat(app)
  app.stopped = app.output = { ok: false, reason: 'It is gone.' }
  for (const name of NAMES) assert.deepEqual(await run(name, { id: SERVER.id }), refusal('It is gone.'))

  app.stopped = app.output = { ok: false, reason: 'x'.repeat(2000) }
  for (const name of NAMES) assert.deepEqual(await run(name, { id: SERVER.id }), refusal('x'.repeat(300)))

  for (const odd of [undefined, null, 'ok', {}, { ok: 'yes' }, { ok: false }, { ok: false, reason: ' ' }]) {
    app.stopped = app.output = odd
    assert.deepEqual(await run('background.stop', { id: SERVER.id }), refusal('Hobkin did not say it was stopped, so the command may still be running.'))
    assert.deepEqual(await run('background.output', { id: SERVER.id }), refusal("Hobkin did not give this command's output in a form the window can read."))
  }
  for (const odd of [{ ok: true }, { ok: true, id: BUILD.id, stdout: '', stderr: '', truncated: false }]) {
    app.output = odd
    assert.deepEqual(await run('background.output', { id: SERVER.id }), refusal("Hobkin did not give this command's output in a form the window can read."))
  }
})

test('a runtime without the methods says so, and Hobkin still starting says that', async () => {
  for (const older of [{}, { stopBackgroundCommand: async () => ({ ok: true }) }, { stopBackgroundCommand: 1, backgroundCommandOutput: 2 }]) {
    assert.equal(backgroundCommandOperationsOf(older), null)
    for (const name of NAMES) {
      assert.deepEqual(await seat(older)(name, { id: SERVER.id }), refusal('Background commands are not available in this Hobkin yet. Restart the app to load them.'))
    }
  }
  const starting = backgroundCommandHandlers({ operations: () => { throw new Unavailable('Hobkin is still starting.') }, commands: () => [SERVER] })
  for (const name of NAMES) assert.deepEqual(await runCommand(starting, name, { id: SERVER.id }, windowHooks().hooks), refusal('Hobkin is still starting.'))
})

test("only the window runs them: no agent's tool, no other source, and integrations never hear the output", async () => {
  const app = new FakeApplication()
  const run = seat(app)
  const window = windowHooks()
  for (const name of NAMES) {
    assert.equal('hobkin' in COMMANDS[name], false, name)
    assert.equal((await run(name, { id: SERVER.id }, window.hooks)).ok, true, name)
  }
  assert.deepEqual(window.heard, [])
  assert.equal(app.calls.length, 2)

  const agent = windowHooks('hobkin')
  const tool = createClientTool({ run: (name, args) => run(name, args, agent.hooks) })
  const listed = (await tool.execute('1', { action: 'list' })).details as { name: string }[]
  for (const name of NAMES) {
    assert.equal(listed.some((command) => command.name === name), false, name)
    await assert.rejects(tool.execute('2', { action: 'run', name, args: { id: SERVER.id } }), /needs the user's yes in the window|cannot run/)
    assert.deepEqual(await run(name, { id: SERVER.id }, agent.hooks), refusal('Only the window may request this operation.'))
  }
  assert.equal(app.calls.length, 2, 'the runtime was asked for the window alone')
})

test("the snapshot's commands are read without trust, and the same list is not read or sent again", () => {
  const reader = new BackgroundCommandReader()
  const backgroundCommands = [{ ...SERVER, command: 'TOKEN=abc bun dev' }, { ...BUILD, state: 'odd' }, BUILD]
  const runs = [{ id: 'session:ship' }]
  const wired = reader.wire({ busy: false, runs, backgroundCommands })
  assert.deepEqual(wired, { busy: false, runs, backgroundCommands: [SERVER, BUILD] })
  assert.equal(wired.runs, runs)
  assert.equal(reader.wire({ busy: true, backgroundCommands }).backgroundCommands, wired.backgroundCommands)
  assert.equal(reader.read({ backgroundCommands }), wired.backgroundCommands)
  assert.deepEqual(reader.read({ backgroundCommands: [BUILD] }), [BUILD])
})

test('a snapshot from a runtime without them passes as it came, and a list that cannot be read is left out', () => {
  const reader = new BackgroundCommandReader()
  const older = { busy: true }
  assert.equal(reader.wire(older), older)
  assert.equal(reader.read(older), undefined)
  assert.equal(reader.read(null), undefined)
  for (const odd of [null, 'busy', { [SERVER.id]: SERVER }]) assert.deepEqual(reader.wire({ busy: true, backgroundCommands: odd }), { busy: true })

  const throwing = { busy: true }
  Object.defineProperty(throwing, 'backgroundCommands', { enumerable: true, get: () => assert.fail('a getter the runtime broke') })
  assert.deepEqual(reader.wire(throwing), { busy: true })
})
