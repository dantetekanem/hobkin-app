import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkArguments } from '#shared/commands/registry.ts'
import {
  BACKGROUND_COMMANDS_MAX,
  BACKGROUND_OUTPUT_MAX_BYTES,
  readBackgroundCommandOutput,
  readBackgroundCommands,
  type BackgroundCommand,
} from '#shared/protocol/background-commands.ts'

const ID = '0123456789abcdef'
const SERVER: BackgroundCommand = { id: ID, owner: { kind: 'hobkin', id: 'a1b2c3d4' }, name: 'Dev server', state: 'running', startedAt: '2027-01-01T18:00:00.000Z' }
const BUILD: BackgroundCommand = {
  id: 'fedcba9876543210',
  owner: { kind: 'main' },
  name: 'Build',
  state: 'failed',
  startedAt: '2027-01-01T18:00:00.000Z',
  endedAt: '2027-01-01T18:02:00.000Z',
  exitCode: 1,
  error: 'It ended with code 1.',
}
const KILLED: BackgroundCommand = { ...BUILD, id: '00000000000000aa', owner: { kind: 'run', id: 'session:ship' }, state: 'stopped', signal: 'SIGTERM' }
const bytes = (text: string) => new TextEncoder().encode(text).length

test('a background command in the shape of the contract reads as it came', () => {
  assert.deepEqual(readBackgroundCommands([SERVER, BUILD, KILLED]), [SERVER, BUILD, KILLED])
  for (const state of ['running', 'stopping', 'succeeded', 'failed', 'stopped'] as const) {
    assert.equal(readBackgroundCommands([{ ...SERVER, state }])![0]!.state, state)
  }
})

test('a runtime that has none reads as none, and an empty list as an empty one', () => {
  for (const none of [undefined, null, 'busy', 3, { [ID]: SERVER }]) assert.equal(readBackgroundCommands(none), undefined, JSON.stringify(none))
  assert.deepEqual(readBackgroundCommands([]), [])
})

test('a row missing what the window must know is dropped, and so is a second row with the same id', () => {
  const without = (key: keyof BackgroundCommand) => Object.fromEntries(Object.entries(SERVER).filter(([field]) => field !== key))
  const rows = [
    null,
    ID,
    [SERVER],
    ...(['id', 'owner', 'name', 'state', 'startedAt'] as const).map(without),
    { ...SERVER, id: ID.toUpperCase() },
    { ...SERVER, id: `${ID}0` },
    { ...SERVER, id: `${ID}\n` },
    { ...SERVER, name: '  ' },
    { ...SERVER, state: 'sleeping' },
    { ...SERVER, startedAt: 'soon' },
    { ...SERVER, owner: { kind: 'teams', id: 'a' } },
    { ...SERVER, owner: { kind: 'run' } },
    { ...SERVER, owner: { kind: 'hobkin', id: 'x'.repeat(129) } },
    SERVER,
    { ...SERVER, name: 'A second copy' },
  ]
  assert.deepEqual(readBackgroundCommands(rows), [SERVER])
})

test('the command line and its output never travel in a row, and a field of the wrong kind is left out', () => {
  const given = { ...SERVER, command: 'TOKEN=abc bun dev', cwd: '/work', pid: 42, stdout: 'secret', stderr: 'secret', endedAt: 1764000000000, exitCode: 1.5, signal: 'rm -rf', error: 7 }
  assert.deepEqual(readBackgroundCommands([given]), [SERVER])
})

test('words are cut without splitting a character, and a long list keeps its first rows', () => {
  const [read] = readBackgroundCommands([{ ...BUILD, name: `${'n'.repeat(79)}😀`, error: 'e'.repeat(5000) }])!
  assert.equal(read!.name, 'n'.repeat(79))
  assert.equal(read!.error!.length, 300)

  const rows = Array.from({ length: BACKGROUND_COMMANDS_MAX + 5 }, (_, index) => ({ ...SERVER, id: index.toString(16).padStart(16, '0') }))
  assert.deepEqual(readBackgroundCommands(rows), rows.slice(0, 100))
})

test("a command's output reads as it came within its limit", () => {
  const output = { id: ID, stdout: 'ready\n', stderr: '', truncated: false }
  assert.deepEqual(readBackgroundCommandOutput({ ok: true, ...output, command: 'bun dev' }, ID), output)
  const full = { id: ID, stdout: 'x'.repeat(BACKGROUND_OUTPUT_MAX_BYTES), stderr: '', truncated: false }
  assert.deepEqual(readBackgroundCommandOutput(full, ID), full)
  assert.equal(readBackgroundCommandOutput({ ...output, truncated: true }, ID)!.truncated, true)
})

test('output over 16 KiB keeps its end, in bytes and on a whole character, and says it was cut', () => {
  for (const [letter, tail] of [['x', 'done'], ['é', 'a'], ['😀', 'ab'], ['😀', 'abc'], ['\ud800', 'a']] as const) {
    const read = readBackgroundCommandOutput({ id: ID, stdout: `${letter.repeat(30_000)}${tail}`, stderr: 'fine', truncated: false }, ID)!
    assert.ok(bytes(read.stdout) <= BACKGROUND_OUTPUT_MAX_BYTES, letter)
    assert.ok(bytes(read.stdout) > BACKGROUND_OUTPUT_MAX_BYTES - 4, letter)
    assert.ok(read.stdout.endsWith(tail), letter)
    if (letter !== '\ud800') assert.equal(read.stdout.includes('\ufffd'), false, letter)
    assert.equal(read.stderr, 'fine')
    assert.equal(read.truncated, true)
  }
})

test("an output that is not this command's, or not in the contract's shape, does not read", () => {
  const output = { id: ID, stdout: '', stderr: '', truncated: false }
  for (const odd of [null, 'text', [], {}, { ...output, id: BUILD.id }, { ...output, stdout: 3 }, { ...output, stderr: undefined }, { ...output, truncated: 'no' }]) {
    assert.equal(readBackgroundCommandOutput(odd, ID), undefined, JSON.stringify(odd))
  }
})

test('both commands take one exact id and nothing else', () => {
  for (const name of ['background.stop', 'background.output']) {
    assert.equal(checkArguments(name, { id: ID }).ok, true, name)
    for (const args of [{}, { id: '' }, { id: ID.slice(1) }, { id: ID.toUpperCase() }, { id: `${ID}\n` }, { id: 7 }, { id: ID, force: true }]) {
      assert.equal(checkArguments(name, args).ok, false, JSON.stringify([name, args]))
    }
  }
})
