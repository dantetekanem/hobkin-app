// Spec 086 (work while the Mac sleeps): what the window reads and sets of a machine's line, through the host's commands.
import { test, expect } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { listMachines } from 'hobkin/src/cli/pool/machines.mjs'
import type { PoolDestination, PoolOverview } from '#shared/protocol/pool.ts'
import { createClientTool } from '../src/client-tool.ts'
import { runCommand } from '../src/commands.ts'
import { poolHandlers } from '../src/pool.ts'

async function withPool(check: (root: string, pool: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'host-pool-line-'))
  const pool = join(root, 'runtime', 'pool')
  mkdirSync(join(pool, 'jobs'), { recursive: true })
  writeFileSync(join(pool, 'machines.json'), JSON.stringify({
    alpha: { name: 'alpha', link: { kind: 'ssh', destination: 'worker@alpha.test' }, token: 'private', slots: 1, projects: [] },
    beta: { name: 'beta', link: { kind: 'ssh', destination: 'worker@beta.test' }, token: 'private', slots: 2, projects: [], line: 4 },
  }))
  try { await check(root, pool) } finally { rmSync(root, { recursive: true, force: true }) }
}

test('the user sets a machine\'s line from 0 to 64 on the real live host, and Settings reads it back beside the slots', () => withPool(async root => {
  const handlers = poolHandlers(() => root, { live: true, real: true })
  const lines = async () => {
    const reading = await runCommand(handlers, 'pool.destinations', {})
    return reading.ok ? (reading.value as { destinations: PoolDestination[] }).destinations.map(({ name, slots, line }) => [name, slots, line]) : reading
  }
  expect(await lines()).toEqual([['alpha', 1, undefined], ['beta', 2, 4]])

  expect(await runCommand(handlers, 'pool.line', { name: 'alpha', line: 3 })).toEqual({ ok: true, value: { name: 'alpha' } })
  expect(await runCommand(handlers, 'pool.line', { name: 'beta', line: 0 })).toEqual({ ok: true, value: { name: 'beta' } })
  expect(await lines()).toEqual([['alpha', 1, 3], ['beta', 2, undefined]])
  expect(listMachines(root).map(machine => machine.line)).toEqual([3, 0])

  for (const line of [65, -1, 1.5, '3', null]) {
    expect(await runCommand(handlers, 'pool.line', { name: 'alpha', line })).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
  }
  expect(await runCommand(handlers, 'pool.line', { name: 'alpha' })).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
  expect(await runCommand(handlers, 'pool.line', { name: 'gone', line: 1 })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(listMachines(root).map(machine => machine.line)).toEqual([3, 0])
}))

test('only the user on the real live host may change a machine\'s line', () => withPool(async root => {
  const client = createClientTool({ run: async () => { throw Error('unexpected dispatch') } })
  await expect(client.execute('check', { action: 'run', name: 'pool.line', args: { name: 'alpha', line: 2 } })).rejects.toThrow('needs the user')
  for (const [live, real] of [[false, true], [true, false]]) {
    const handlers = poolHandlers(() => { throw Error('unexpected registry access') }, { live, real })
    expect(await runCommand(handlers, 'pool.line', { name: 'alpha', line: 2 })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  }
  expect(listMachines(root).map(machine => machine.line)).toEqual([undefined, 4])
}))

test('the overview says how many jobs are ahead of one in a line, and keeps it out of the slots in use', () => withPool(async (root, pool) => {
  const record = (suffix: string, fields: object) => {
    const id = `job-00000000000${suffix}`
    writeFileSync(join(pool, 'jobs', `${id}.json`), JSON.stringify({ id, title: suffix, machine: 'beta', ...fields }))
  }
  record('1', { state: 'running' })
  record('2', { state: 'accepted' })
  record('3', { state: 'accepted', line: { ahead: 0 } })
  record('4', { state: 'accepted', line: { ahead: 1 } })

  const reading = await runCommand(poolHandlers(() => root), 'pool.overview', {})
  expect(reading).toMatchObject({ ok: true, value: {
    machines: [{ name: 'alpha', occupied: 0, free: 1 }, { name: 'beta', occupied: 2, slots: 2, free: 0 }],
    jobs: [{ title: '1', state: 'running' }, { title: '2', state: 'accepted' }, { title: '3', state: 'accepted', ahead: 0 }, { title: '4', state: 'accepted', ahead: 1 }],
  } })
  const jobs = reading.ok ? (reading.value as PoolOverview).jobs : []
  expect(jobs.slice(0, 2).map(job => 'ahead' in job)).toEqual([false, false])
  expect((await runCommand(poolHandlers(() => root, { live: true, real: true }), 'pool.remove', { name: 'beta' })).ok).toBe(false)
}))
