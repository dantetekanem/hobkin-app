import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBackupControl, type BackupSeat } from '../src/backup-control.ts'
import { parseBackupControl } from 'hobkin/src/cli/backup-control.mjs'
import type { BackupConfig, BackupState } from '#shared/backup/types.ts'
import { confirmedRestore } from '../../ui/src/features/settings/backup.ts'
import { nativeBackupGuard, nativeBackupInventory, type NativeRecoverySeat } from '../src/native-backup-recovery.ts'
import { runCommand, type CommandHooks } from '../src/commands.ts'

const name = 'hobkin-backup-2025-01-01T10-00-00.zip'
const identity = 'f'.repeat(64)
const version = 'd'.repeat(64)
const recoveryRevision = 'e'.repeat(64)
const safety = 'hobkin-backup-2025-01-02T10-00-00-before-restore.zip'
const signal = new AbortController().signal

function fixture() {
  const state: BackupState = { config: { enabled: false, cadence: 'daily', limit: 10 }, configVersion: version, backups: [{ name, identity, at: 0, bytes: 10 }], busy: null, lastError: null, nextAt: null, directory: '/synthetic', skipped: null, strays: null }
  const calls: string[] = []
  const backups = {
    state: () => state,
    restoreWait: () => null,
    setConfig: (change: Partial<BackupConfig>, prior?: string) => { assert.equal(prior, version); calls.push('config'); state.config = { ...state.config, ...change }; return state },
    backupNow: async () => { calls.push('now'); return state },
  }
  const seat: BackupSeat = { home: '/synthetic', dataRoot: '/synthetic', epoch: 'epoch', backups }
  return { state, seat, calls }
}

test('strict closed backup grammar: no path, approval flag or unbounded retention', () => {
  assert.deepEqual(parseBackupControl(['config','--auto','off','--retention','100','--if-version',version]), { kind: 'config', enabled: false, limit: 100, version })
  for (const args of [['restore','../file.zip'], ['now','--yes'], ['config','--retention','101','--if-version',version], ['config','--retention','10'], ['preview',name,'--yes']]) assert.throws(() => parseBackupControl(args))
})

test('read, inspect, preview, restore and cancel never invoke approval or mutation', async () => {
  const { seat, calls } = fixture()
  const run = createBackupControl(() => seat, async () => { assert.fail('no approval for reads') })
  for (const kind of ['list','status','config','inspect','preview','restore','cancel']) assert.equal((await run(seat, { kind, name }, signal)).ok, true)
  assert.equal((await run(seat, { kind: 'preview', name: 'unknown' }, signal)).ok, false)
  assert.deepEqual(calls, [])
})

test('mutations require distinct approval, exact owner/revision and no busy backup', async () => {
  const { seat, state, calls } = fixture()
  const now = { kind: 'now' }, config = { kind: 'config', version, limit: 3 }
  assert.equal((await createBackupControl(() => seat)(seat, now, signal)).ok, false)
  const declined = createBackupControl(() => seat, async () => false)
  assert.equal((await declined(seat, now, signal)).ok, false)
  let active: BackupSeat | null = seat
  const drift = createBackupControl(() => active, async () => { active = { ...seat, epoch: 'different' }; return true })
  assert.equal((await drift(seat, config, signal)).ok, false)
  active = seat
  const changed = createBackupControl(() => active, async () => { state.configVersion = identity; return true })
  assert.equal((await changed(seat, config, signal)).ok, false)
  state.configVersion = version
  assert.deepEqual(calls, [])
  const admitted = createBackupControl(() => seat, async () => true)
  state.busy = 'restore'
  assert.equal((await admitted(seat, now, signal)).ok, false)
  state.busy = null
  assert.equal((await admitted(seat, config, signal)).ok, true)
  assert.equal((await admitted(seat, now, signal)).ok, true)
  assert.deepEqual(calls, ['config','now'])
})

test('typed native restore checks idleness, exact original and safety receipt before requesting restart', async () => {
  let current = true, restarted = 0, restored = 0
  const sinks = {
    restore: async (args: { identity: string; name: string; recoveryRevision: string; phrase: string; confirm: true }) => { restored++; assert.deepEqual(args,{ name, identity, recoveryRevision, phrase:'restore', confirm:true }); return { restored: name, safety } },
    restart: async () => { restarted++; return { ok: true as const } },
  }
  await assert.rejects(confirmedRestore({ name, identity }, 'restore', () => current, sinks))
  await assert.rejects(confirmedRestore({ name, identity, recoveryRevision }, 'yes', () => current, sinks))
  current = false
  await assert.rejects(confirmedRestore({ name, identity, recoveryRevision }, 'restore', () => current, sinks))
  current = true
  const invalid = await confirmedRestore({ name, identity, recoveryRevision }, 'restore', () => current, { ...sinks, restore: async () => ({ restored: 'another', safety }) })
  assert.equal(invalid.status, 'restore-outcome-unknown')
  assert.equal(restarted, 0)
  assert.deepEqual(await confirmedRestore({ name, identity, recoveryRevision }, 'restore', () => current, sinks), { status: 'restart-requested', name, safety })
  assert.deepEqual(await confirmedRestore({ name, identity, recoveryRevision }, 'restore', () => current, { ...sinks, restart: async () => { throw Error() } }), { status: 'restart-outcome-unknown', name, safety })
  assert.deepEqual(await confirmedRestore({ name, identity, recoveryRevision }, 'restore', () => current, { ...sinks, restore: async () => { current = false; return { restored: name, safety } } }), { status: 'restart-not-requested', name, safety })
  assert.equal(restored, 2)
  assert.equal(restarted, 1)
})

// The host engine observes fake placeholder archives, never calls a real zip or restart.
test('host confirmation refuses a changed original archive, wrong phrase, busy home and changed owner before fake extraction', async t => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { Backups } = await import('../src/backup.ts')
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'backup-control-fixture-'))
  t.after(() => rmSync(fixtureRoot, { recursive: true, force: true }))
  const source = join(fixtureRoot,'home'), directory = join(fixtureRoot,'backups')
  mkdirSync(source); mkdirSync(directory)
  writeFileSync(join(directory,name),'fake ZIP marker')
  let busy: string | null = null
  const engine = new Backups({ source, directory, busy: () => busy, archiver: { create: async () => assert.fail('must not create a copy'), extract: async () => assert.fail('must not extract') }, timer: () => () => {} })
  const selected = engine.state().backups[0]!
  await assert.rejects(engine.restoreConfirmed(name,selected.identity!,'yes'), /Type restore/)
  busy = 'Synthetic agent busy'
  await assert.rejects(engine.restoreConfirmed(name,selected.identity!,'restore'), /Synthetic agent busy/)
  busy = null
  await assert.rejects(engine.restoreConfirmed(name,selected.identity!,'restore',() => false), /home changed/)
  writeFileSync(join(directory,name),'different placeholder')
  await assert.rejects(engine.restoreConfirmed(name,selected.identity!,'restore'), /selected backup changed/)
  const oldVersion = engine.state().configVersion
  writeFileSync(join(directory,'config.json'),JSON.stringify({ enabled:false,cadence:'daily',limit:5 }))
  assert.throws(() => engine.setConfig({ limit:7 },oldVersion), /settings changed/)
  assert.equal(engine.state().config.limit,5)
})


test('native restore revision binds the exact archive and settled failed-owner generation', async () => {
  const { state } = fixture()
  const initial: NativeRecoverySeat = { home: '/synthetic', dataRoot: '/synthetic', epoch: 'old', mode: 'failed' }
  let current: NativeRecoverySeat | null = initial
  const selected = nativeBackupInventory(state, current).backups[0]!
  const guard = nativeBackupGuard(() => current, selected)
  assert.ok(guard(), 'settled failed owner remains recoverable')
  assert.equal(guard(true), true)
  assert.equal(nativeBackupGuard(() => current, { ...selected, name: safety })(), false)
  assert.equal(nativeBackupGuard(() => current, { ...selected, identity: version })(), false)
  assert.equal(nativeBackupGuard(() => current, { name, identity })(), false)
  current = null
  assert.equal(guard(), false)
  assert.equal(nativeBackupInventory(state, current).backups[0]?.recoveryRevision, undefined)
  current = { ...initial, epoch: 'replacement' }
  assert.equal(guard(), false, 'same paths and archive, replaced failed owner')
  current = { ...initial, mode: 'live' }
  assert.equal(guard(), false, 'same paths and archive, changed owner mode')
  current = { ...initial, epoch: 'replacement', mode: 'live' }
  let archive = 0, restarted = 0
  const sinks = {
    restore: async (args: { name: string; identity: string; recoveryRevision: string }) => {
      if (!nativeBackupGuard(() => current, args)()) throw Error('selected recovery revision changed')
      archive++; return { restored: name, safety }
    },
    restart: async () => { restarted++; return { ok: true as const } },
  }
  assert.deepEqual(await confirmedRestore(selected, 'restore', () => true, sinks), { status: 'restore-outcome-unknown' })
  assert.equal(archive, 0)
  assert.equal(restarted, 0)
  const refreshed = nativeBackupInventory(state, current).backups[0]!
  assert.notEqual(refreshed.recoveryRevision, selected.recoveryRevision)
  const hooks: CommandHooks = { from: 'hobkin', before: async () => assert.fail('private consent must not enter hooks'), after: () => assert.fail('private consent must not enter hooks') }
  const handlers = { 'backup.restore': () => assert.fail('must not reach native effects without authority') }
  const args = { name, identity, recoveryRevision: refreshed.recoveryRevision, phrase: 'restore', confirm: true }
  assert.equal((await runCommand(handlers, 'backup.restore', args, hooks)).ok, false)
  assert.equal((await runCommand(handlers, 'backup.restore', args)).ok, false)
  // Explicitly reject the older native caller shape instead of admitting the current owner on its behalf.
  const nativeHooks: CommandHooks = { ...hooks, from: 'window' }
  assert.equal((await runCommand(handlers, 'backup.restore', { name, identity, phrase: 'restore', confirm: true }, nativeHooks)).ok, false)
  // A fresh selection on the failed owner still reaches an inert native receipt, not integration hooks.
  current = initial
  const native = await confirmedRestore(selected, 'restore', () => true, sinks)
  assert.equal(native.status, 'restart-requested')
  assert.equal(archive, 1)
  assert.equal(restarted, 1)
})
