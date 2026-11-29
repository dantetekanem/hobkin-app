import assert from 'node:assert/strict'
import test from 'node:test'
import { runCommand, Unavailable } from '../src/commands.ts'

const command = 'history.list'
const value = { conversations: [], titling: 0 }

function diagnostics() {
  const lines: string[] = []
  return { lines, log: (line: string) => { lines.push(line) } }
}

test('a settled host command logs its name, duration and outcome without its result', async () => {
  const { lines, log } = diagnostics()
  const result = await runCommand({ [command]: async () => value }, command, {}, undefined, log)
  assert.deepEqual(result, { ok: true, value })
  assert.equal(lines.length, 1)
  const { at, durationMs, ...fields } = JSON.parse(lines[0]!)
  assert.equal(new Date(at).toISOString(), at)
  assert.ok(Number.isFinite(durationMs) && durationMs >= 0)
  assert.deepEqual(fields, { event: 'host.command', command, outcome: 'ok' })
})

test('handler failures and ordinary refusals log only their fixed outcome codes', async () => {
  for (const [error, code] of [[new Error('fixture secret'), 'failed'], [new Unavailable('fixture secret'), 'unavailable']] as const) {
    const { lines, log } = diagnostics()
    const result = await runCommand({ [command]: async () => { throw error } }, command, {}, undefined, log)
    assert.deepEqual(result, { ok: false, error: { code, message: 'fixture secret' } })
    assert.equal(lines.length, 1)
    assert.equal(JSON.parse(lines[0]!).outcome, code)
    assert.ok(!lines[0]!.includes('fixture secret'))
  }
})

test('unknown names and rejected arguments never enter command diagnostics', async () => {
  const { lines, log } = diagnostics()
  const handlers = { [command]: () => { assert.fail('a rejected command must not run') } }
  await runCommand(handlers, 'fixture secret', {}, undefined, log)
  await runCommand(handlers, command, { 'fixture secret': true }, undefined, log)
  assert.deepEqual(lines, [])
})

test('a failing log sink does not turn a completed command into a failure', async () => {
  const result = await runCommand({ [command]: () => value }, command, {}, undefined, () => { throw Error('disk full') })
  assert.deepEqual(result, { ok: true, value })
})
