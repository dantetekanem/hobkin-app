import { test, expect } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runCommand } from '../src/commands.ts'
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
      alpha: { ...machine, name: 'alpha' },
      beta: { ...machine, name: 'beta', revokedAt: 'yesterday' },
      gamma: { ...machine, name: 'gamma', projects: [] },
    }))
    writeFileSync(join(pool, 'contact.json'), JSON.stringify({ alpha: { reachable: false }, beta: { reachable: true } }))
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
        { name: 'alpha', eligible: true, revoked: false, reachable: false, occupied: 1, slots: 2, free: 1 },
        { name: 'beta', eligible: false, revoked: true, reachable: true, occupied: 0, slots: 2, free: 0 },
        { name: 'gamma', eligible: false, revoked: false, reachable: null, occupied: 0, slots: 2, free: 2 },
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
