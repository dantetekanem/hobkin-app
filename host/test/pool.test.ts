import { test, expect } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { PoolLink } from 'hobkin/src/cli/pool/machines.mjs'
import { createClientTool } from '../src/client-tool.ts'
import { runCommand, type CommandHooks } from '../src/commands.ts'
import { poolHandlers } from '../src/pool.ts'

test('opening the pool view with no paired machines does not initialize or dispatch anything', async () => {
  const root = mkdtempSync(join(tmpdir(), 'empty-host-pool-'))
  try {
    const reading = await runCommand(poolHandlers(() => root), 'pool.overview', {})
    expect(reading).toEqual({ ok: true, value: { machines: [], jobs: [] } })
    expect(existsSync(join(root, 'runtime', 'pool'))).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pool overview projects public machine facts and only active jobs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-pool-'))
  try {
    const pool = join(root, 'runtime', 'pool')
    const cwd = join(root, 'project')
    mkdirSync(join(pool, 'jobs'), { recursive: true })
    mkdirSync(cwd)
    const machine = { slots: 2, projects: [realpathSync(cwd)], token: 'private', link: { destination: 'private' } }
    writeFileSync(join(pool, 'machines.json'), JSON.stringify({
      alpha: { ...machine, name: 'alpha', workerId: '6d08943b-f091-4ac6-8dcc-0c299e88ce95', pairedAt: '2026-12-03T01:00:00.000Z' },
      beta: { ...machine, name: 'beta', revokedAt: 'yesterday' },
      gamma: { ...machine, name: 'gamma' },
    }))
    writeFileSync(join(pool, 'contact.json'), JSON.stringify({
      alpha: { reachable: false, facts: { capabilities: ['durable-chat-v1', 'private-detail'] } },
      beta: { reachable: true },
      gamma: { reachable: true, facts: { capabilities: ['workspace-chat-v1', 'test-chat-v1', 'private-detail'] } },
    }))
    const record = (suffix: string, fields: object) => {
      const id = `job-00000000000${suffix}`
      writeFileSync(join(pool, 'jobs', `${id}.json`), JSON.stringify({ id, title: suffix, ...fields, briefFile: 'private' }))
    }
    record('1', { state: 'running', machine: 'alpha', contact: { lost: true } })
    mkdirSync(join(pool, 'cancel'))
    writeFileSync(join(pool, 'cancel', 'job-000000000001.json'), JSON.stringify({ requestedAt: 'now' }))
    record('2', { state: 'queued', pin: 'beta' })
    record('3', { state: 'finished', machine: 'alpha' })

    const reading = await runCommand(poolHandlers(() => root), 'pool.overview', { cwd })
    expect(reading).toEqual({ ok: true, value: {
      machines: [
        { name: 'alpha', workerId: '6d08943b-f091-4ac6-8dcc-0c299e88ce95', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: expect.stringMatching(/^[0-9a-f]{64}$/), capabilities: ['durable-chat-v1'], eligible: true, revoked: false, reachable: false, occupied: 1, slots: 2, free: 1 },
        { name: 'beta', eligible: false, revoked: true, reachable: true, occupied: 0, slots: 2, free: 0 },
        { name: 'gamma', capabilities: ['workspace-chat-v1', 'test-chat-v1'], eligible: true, revoked: false, reachable: true, occupied: 0, slots: 2, free: 2 },
      ],
      jobs: [
        { id: 'job-000000000001', title: '1', state: 'running', machine: 'alpha', pin: null, contactLost: true, cancelPending: true },
        { id: 'job-000000000002', title: '2', state: 'queued', machine: null, pin: 'beta', contactLost: false, cancelPending: false },
      ],
    } })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

async function withPool(check: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'host-pool-settings-'))
  try { await check(root) } finally { rmSync(root, { recursive: true, force: true }) }
}

const code = ['FAKE', 'TEST'].join('-')
const pair = (name: string) => ({ name, destination: `worker@${name}.test`, code })
const receipt = (name: string) => ({ ok: true as const, value: { name } })

test('Settings pairs machines by code or by address alone, lists them with no project lists, and any one takes any project', () => withPool(async root => {
  const ids = new Map<string, string>()
  const calls: string[] = []
  const fresh = ['WXYZ', '2345'].join('-')
  const link: PoolLink = {
    async newCode(destination: string) {
      calls.push(`${destination}:new-code`)
      return { ok: true as const, code: fresh }
    },
    async call(machine, request) {
      calls.push(`${machine.name}:${request.op}`)
      if (request.op === 'pair') expect(request.code === code || request.code === fresh).toBe(true)
      if (!ids.has(machine.name)) ids.set(machine.name, crypto.randomUUID())
      return { ok: true, reply: { ok: true, open: true, worker: { id: ids.get(machine.name)! }, slots: 2, tools: ['private-detail'], hobkin: '0.4.4', capabilities: ['durable-chat-v1'] } }
    },
  }
  const open = () => poolHandlers(() => root, { live: true, real: true, link })
  const handlers = open()
  expect(await runCommand(handlers, 'pool.pair', pair('first'))).toEqual(receipt('first'))
  // An address alone: the worker there makes the code, and the machine is named after its host.
  expect(await runCommand(handlers, 'pool.pair', { destination: 'worker@second.test' })).toEqual(receipt('second-test'))
  expect(calls).toEqual(['first:hello', 'first:pair', 'worker@second.test:new-code', 'second-test:hello', 'second-test:pair'])
  const saved = readFileSync(join(root, 'runtime/pool/machines.json'), 'utf8')
  expect(saved.includes(code) || saved.includes(fresh)).toBe(false)
  const list = () => runCommand(open(), 'pool.destinations', {})
  const view = (name: string, destination: string) => ({ name, destination, pairingId: expect.stringMatching(/^[0-9a-f]{64}$/), slots: 2, revoked: false, reachable: true, ready: true, version: '0.4.4' })
  expect(await list()).toEqual({ ok: true, value: { destinations: [view('first', 'worker@first.test'), view('second-test', 'worker@second.test')] } })
  expect((await runCommand(handlers, 'pool.pair', pair('first'))).ok).toBe(false)

  const checkout = join(root, 'project')
  const cwd = join(checkout, 'subdir')
  mkdirSync(cwd, { recursive: true })
  execFileSync('git', ['init', '-q', checkout])
  expect(await runCommand(handlers, 'pool.overview', { cwd })).toMatchObject({ value: { machines: [{ name: 'first', eligible: true }, { name: 'second-test', eligible: true }] } })

  const id = 'job-000000000001'
  const jobs = join(root, 'runtime/pool/jobs')
  mkdirSync(jobs)
  writeFileSync(join(jobs, `${id}.json`), JSON.stringify({ id, machine: 'second-test', state: 'running' }))
  expect((await runCommand(handlers, 'pool.remove', { name: 'second-test' })).ok).toBe(false)
  expect(await runCommand(handlers, 'pool.remove', { name: 'first' })).toEqual({ ok: true, value: { name: 'first', unpaired: true } })
  expect(calls.slice(5)).toEqual(['first:unpair'])
  expect(await list()).toEqual({ ok: true, value: { destinations: [view('second-test', 'worker@second.test')] } })
}))

test('adding a machine by address says plainly when no worker is installed there', () => withPool(async root => {
  const link: PoolLink = {
    async newCode() { return { ok: false as const, reason: 'no-worker', message: 'exit 127' } },
    async call() { throw Error('Nothing pairs without a code.') },
  }
  const refused = await runCommand(poolHandlers(() => root, { live: true, real: true, link }), 'pool.pair', { destination: 'worker@box.test' })
  expect(refused).toMatchObject({ ok: false, error: { message: 'No worker is installed at ~/.local/bin/hobkin-worker on worker@box.test.' } })
}))

test('local worker settings reveal its permissions but not its link or private configuration', () => withPool(async root => {
  const dir = join(root, 'runtime/pool')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'machines.json'), JSON.stringify({ old: {
    name: 'old', link: { kind: 'local', home: '/private-worker-home' }, token: 'private-token', slots: 1, projects: ['/checkout'], revokedAt: 'yesterday',
  } }))
  expect(await runCommand(poolHandlers(() => root), 'pool.destinations', {})).toEqual({ ok: true, value: { destinations: [
    { name: 'old', destination: null, pairingId: expect.stringMatching(/^[0-9a-f]{64}$/), slots: 1, revoked: true, reachable: null, ready: false, version: null },
  ] } })
}))

test('removal uses only the registered SSH route and reports when its worker could not be told', () => withPool(async root => {
  const dir = join(root, 'runtime/pool')
  mkdirSync(dir, { recursive: true })
  const ssh = { kind: 'ssh', destination: 'trusted-alias', remoteCommand: '/existing/hobkin worker op' }
  const machine = { slots: 1, projects: [], token: 'private-token' }
  writeFileSync(join(dir, 'machines.json'), JSON.stringify({
    old: { ...machine, name: 'old', link: ssh },
    local: { ...machine, name: 'local', link: { kind: 'local', home: root } },
    privileged: { ...machine, name: 'privileged', link: { kind: 'ssh', destination: 'root@host.test' } },
  }))
  const routes: unknown[] = []
  const handlers = poolHandlers(() => root, { live: true, real: true, link: { async call(machine) {
    routes.push(machine.link)
    return { ok: false, message: 'private worker error' }
  } } })
  expect((await runCommand(handlers, 'pool.remove', { name: 'old', destination: 'elsewhere' })).ok).toBe(false)
  for (const name of ['local', 'privileged']) expect((await runCommand(handlers, 'pool.remove', { name })).ok).toBe(false)
  expect(await runCommand(handlers, 'pool.remove', { name: 'old' })).toEqual({ ok: true, value: { name: 'old', unpaired: false } })
  expect(routes).toEqual([ssh])
  expect(await runCommand(handlers, 'pool.destinations', {})).toMatchObject({ value: { destinations: [{ name: 'local' }, { name: 'privileged' }] } })
}))

test('Settings only pairs an unprivileged SSH target with the standard command', () => withPool(async root => {
  let calls = 0
  const handlers = poolHandlers(() => root, { live: true, real: true, link: { async call() { calls++; throw Error('unexpected contact') } } })
  const good = pair('first')
  for (const args of [
    { ...good, destination: 'root@host.test' }, { ...good, destination: 'first@root@host.test' },
    { ...good, destination: 'ssh -p 42' }, { ...good, destination: `worker@${code}` }, { ...good, name: '../first' }, { ...good, code: 'invalid' },
    { ...good, remoteCommand: 'other' }, { ...good, link: { kind: 'local', home: root } }, { ...good, [code]: 'extra' },
  ]) {
    const refused = await runCommand(handlers, 'pool.pair', args)
    expect(refused).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
    expect(JSON.stringify(refused).includes(code)).toBe(false)
  }
  expect(calls).toBe(0)
  expect(existsSync(join(root, 'runtime/pool'))).toBe(false)
}))

test('only the user on the real live host may change the pool', () => withPool(async () => {
  const mutations = [['pool.pair', pair('one')], ['pool.remove', { name: 'one' }]] as const
  const client = createClientTool({ run: async () => { throw Error('unexpected dispatch') } })
  for (const [name, args] of mutations) {
    await expect(client.execute('check', { action: 'run', name, args })).rejects.toThrow('needs the user')
    for (const [live, real] of [[false, true], [true, false]]) {
      const handlers = poolHandlers(() => { throw Error('unexpected registry access') }, { live, real })
      expect(await runCommand(handlers, name, args)).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    }
  }
}))

test('pairing secrets and worker refusals never reach hooks, diagnostics or the window', () => withPool(async root => {
  const events: unknown[] = []
  let veto = true
  const hooks: CommandHooks = {
    from: 'window',
    before: async call => {
      events.push(call)
      const target = call.args as { destination?: string }
      return veto && target.destination === pair('one').destination ? `untrusted-detail ${code}` : null
    },
    after: done => { events.push(done) },
  }
  const workerId = crypto.randomUUID()
  let contacts = 0
  const handlers = poolHandlers(() => root, { live: true, real: true, link: { async call(_machine, request) {
    contacts++
    if (request.op === 'hello') return { ok: true, reply: { ok: true, open: true, worker: { id: workerId } } }
    return { ok: true, reply: { ok: false, message: `untrusted-detail ${request.code}` } }
  } } })
  const attempt = () => runCommand(handlers, 'pool.pair', pair('one'), hooks, line => events.push(line))
  const refused = await attempt()
  expect(refused).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(JSON.stringify(refused).includes(code)).toBe(false)
  expect(contacts).toBe(0)
  veto = false
  const result = await attempt()
  expect(result.ok).toBe(false)
  expect(contacts).toBe(2)
  expect(events.length).toBeGreaterThanOrEqual(5)
  const publicText = JSON.stringify([events, result])
  expect(publicText.includes(code)).toBe(false)
  expect(publicText.includes('untrusted-detail')).toBe(false)
}))
