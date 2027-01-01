import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BackgroundCommand } from '#shared/protocol/background-commands.ts'
import { createCommandActions, type CommandSend } from '../src/features/background-commands/actions.ts'
import { commandsCount, commandsIn, courseWords, listCounts, orderCommands } from '../src/features/background-commands/commands.ts'
import { CANCEL_CONFIRM_MS } from '../src/features/schedules/actions.ts'
import { placeOfAgent } from '../src/features/schedules/schedules.ts'

const NOW = Date.parse('2027-01-01T15:00:00.000Z')
const MINUTE = 60_000
const at = (ms: number) => new Date(NOW + ms).toISOString()

const copy: BackgroundCommand = { id: 'copy', owner: { kind: 'main' }, name: 'Copy photos', state: 'running', startedAt: at(-28 * MINUTE) }
const build: BackgroundCommand = { ...copy, id: 'build', name: 'Build', state: 'failed', startedAt: at(-7 * MINUTE), endedAt: at(-3 * MINUTE), exitCode: 2 }

test('ended commands are never counted as live, and with none live the line says they ended', () => {
  assert.equal(commandsCount([]), null)
  assert.equal(commandsCount([copy, build]), '1 command')
  assert.equal(commandsCount([copy, { ...copy, id: 'b', state: 'stopping' }, build]), '2 commands', 'one that is stopping still runs')
  assert.equal(commandsCount([build]), '1 command ended')
  assert.equal(listCounts([copy, { ...copy, state: 'stopping' }, build]), '1 running · 1 stopping · 1 ended')
  assert.equal(listCounts([build]), '1 ended')
})

test('live commands come first, and one keeps its place while it stops', () => {
  const newer: BackgroundCommand = { ...copy, id: 'newer', startedAt: at(-MINUTE) }
  const justEnded: BackgroundCommand = { ...build, id: 'just', startedAt: at(-60 * MINUTE), endedAt: at(-MINUTE) }
  const order = (list: BackgroundCommand[]) => orderCommands(list).map(({ id }) => id)
  assert.deepEqual(order([build, copy, justEnded, newer]), ['newer', 'copy', 'just', 'build'])
  assert.deepEqual(order([build, copy, justEnded, { ...newer, state: 'stopping' }]), ['newer', 'copy', 'just', 'build'])
})

test('a row says how long a command has run, and once it ended its exit, its length and how long ago', () => {
  assert.equal(courseWords(copy, NOW), 'for 28 min')
  assert.equal(courseWords(build, NOW), 'exit 2 · ran 4 min · 3 min ago')
  assert.equal(courseWords({ ...build, state: 'stopped', exitCode: undefined, signal: 'SIGTERM' }, NOW), 'SIGTERM · ran 4 min · 3 min ago')
  assert.equal(courseWords({ ...build, exitCode: undefined, endedAt: undefined }, NOW), '', 'a host that says nothing more')
})

test('each place has only its own agent’s commands', () => {
  const all: BackgroundCommand[] = [
    copy,
    { ...copy, id: 'run', owner: { kind: 'run', id: 'abcd1234' } },
    { ...copy, id: 'hobkin', owner: { kind: 'hobkin', id: 'abcd1234' } },
  ]
  for (const [agent, id] of [['#main', 'copy'], ['abcd1234', 'run'], ['hobkin:abcd1234', 'hobkin']] as const) {
    assert.deepEqual(commandsIn(all, placeOfAgent(agent)).map((command) => command.id), [id])
  }
})

test('all dock faces share a single scan of each command list, and a changed list replaces the result', () => {
  let reads = 0
  const rows = [{ ...copy, get owner() { reads++; return copy.owner } }]
  const held = commandsIn(rows, placeOfAgent('#main'))
  for (let i = 0; i < 40; i++) assert.equal(commandsIn(rows, placeOfAgent(String(i))).length, 0)
  assert.equal(commandsIn(rows, placeOfAgent('#main')), held)
  assert.equal(reads, 1)
  assert.deepEqual(commandsIn([build], placeOfAgent('#main')), [build])
})

const answer = { id: 'copy', stdout: 'one\n', stderr: '', truncated: false }
function recorder(over: Partial<CommandSend> = {}) {
  const sent: string[] = []
  const send: CommandSend = {
    stop: (id) => (sent.push(`stop ${id}`), over.stop?.(id) ?? Promise.resolve({})),
    output: (id) => (sent.push(`output ${id}`), over.output?.(id) ?? Promise.resolve(answer)),
  }
  return { sent, send }
}

test('Stop asks first, forgets the question after ten seconds, and a press while it is on its way sends nothing more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const going = Promise.withResolvers<unknown>()
  const { sent, send } = recorder({ stop: () => going.promise })
  const actions = createCommandActions({ id: 'copy', send })
  await actions.stop()
  assert.deepEqual([actions.getState().armed, sent], [true, []])
  t.mock.timers.tick(CANCEL_CONFIRM_MS)
  assert.equal(actions.getState().armed, false)

  await actions.stop()
  const stopped = actions.stop()
  await actions.stop()
  assert.deepEqual(sent, ['stop copy'])
  going.reject(new Error('The helper is not answering.'))
  await stopped
  assert.deepEqual([actions.getState().sending, actions.getState().refused], [false, 'The helper is not answering.'])
  await actions.stop()
  assert.equal(actions.getState().refused, null, 'the next press takes the refusal away')
  actions.dispose()
})

test('output is read only when asked for, one read at a time, and a failed read keeps the last one', async () => {
  let reply = Promise.resolve(answer)
  const { sent, send } = recorder({ output: () => reply })
  const actions = createCommandActions({ id: 'copy', send })
  assert.deepEqual(sent, [])
  await Promise.all([actions.toggle(), actions.refresh()])
  assert.deepEqual(sent, ['output copy'], 'a second press joins the read on its way')
  assert.equal(actions.getState().read?.output, answer)

  reply = Promise.reject(new Error('Hobkin is restarting.'))
  await actions.refresh()
  assert.deepEqual([actions.getState().unread, actions.getState().read?.output], ['Hobkin is restarting.', answer])
  await actions.toggle()
  assert.equal(sent.length, 2, 'closing it reads nothing')
  reply = Promise.resolve({ ...answer, stdout: 'two\n' })
  await actions.toggle()
  assert.deepEqual([actions.getState().unread, actions.getState().read?.output.stdout], [null, 'two\n'])
})
