import assert from 'node:assert/strict'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { hostCode, ownRoots, shouldRestart, startCodeReload, type HostCode } from '../src/code-age.ts'
import { IntegrationHost } from '../src/integration-host.ts'
import { afterTest, temporaryDirectory } from './support.ts'

test('a host says when the code on disk is newer than the code it started with, and how many files changed', (t) => {
  const folder = temporaryDirectory(t)
  mkdirSync(join(folder, 'review'), { recursive: true })
  mkdirSync(join(folder, 'node_modules', 'x'), { recursive: true })
  const at = (name: string, when: number) => {
    writeFileSync(join(folder, name), '')
    utimesSync(join(folder, name), when / 1000, when / 1000)
  }
  const started = Date.parse('2026-11-12T20:56:00Z')
  at('host.ts', started - 60_000)
  at('review/floor.ts', started + 60_000)
  at('review/prompt.md', started + 120_000)
  // Not code the host runs.
  at('notes.txt', started + 300_000)
  at('node_modules/x/index.js', started + 300_000)

  assert.deepEqual(hostCode(started, [folder]), { startedAt: '2026-11-12T20:56:00.000Z', changed: 2, newestAt: '2026-11-12T20:58:00.000Z' })
  assert.deepEqual(hostCode(started + 600_000, [folder]), { startedAt: '2026-11-12T21:06:00.000Z', changed: 0, newestAt: null }, 'a host started after the last change runs what is on disk')
  assert.equal(hostCode(started, [join(folder, 'missing')]).changed, 0)
})

test("an integration's host code counts as the host's own, and its window code does not", (t) => {
  const repo = temporaryDirectory(t)
  const started = Date.parse('2026-11-12T20:56:00Z')
  const at = (path: string, when: number) => {
    const file = join(repo, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
    utimesSync(file, when / 1000, when / 1000)
  }
  at('integrations/forge/host.ts', started + 60_000)
  at('integrations/forge/host/pulls.ts', started + 120_000)
  at('integrations/forge/integration.ts', started - 60_000)
  // The window loads these itself, and a host never runs them.
  at('integrations/forge/window/home.ts', started + 300_000)
  at('integrations/forge/test/home.test.ts', started + 300_000)

  assert.deepEqual(hostCode(started, ownRoots(repo)), { startedAt: '2026-11-12T20:56:00.000Z', changed: 2, newestAt: '2026-11-12T20:58:00.000Z' })
})

test('a host restarts itself for newer code only when it is kept by the app, nothing is running, and the code has settled', () => {
  const quiet = { changed: 3, newestAt: '2026-11-12T22:00:00.000Z', kept: true, busy: false, now: Date.parse('2026-11-12T22:02:00.000Z') }
  assert.equal(shouldRestart(quiet), true)
  assert.equal(shouldRestart({ ...quiet, changed: 0, newestAt: null }), false, 'it runs what is on disk')
  assert.equal(shouldRestart({ ...quiet, busy: true }), false, 'an agent, a review or a chat turn is running: nothing is stopped for this')
  assert.equal(shouldRestart({ ...quiet, kept: false }), false, 'a host somebody runs by hand would not come back')
  assert.equal(shouldRestart({ ...quiet, now: Date.parse('2026-11-12T22:00:30.000Z') }), false, 'files are still being changed')
  assert.equal(shouldRestart({ ...quiet, now: Date.parse('2026-11-12T22:01:00.000Z') }), true, 'exactly one minute is enough')
})

function reloadFixture(kept = true, integrations: Pick<IntegrationHost, 'blocksCodeReload'> = { blocksCodeReload: () => false }) {
  const calls: string[] = []
  const timers = new Set<() => void>()
  let active = false, unknown = false, speaking = false
  let code: HostCode = { startedAt: '2000-01-01T00:00:00.000Z', changed: 1, newestAt: '2000-01-01T00:01:00.000Z' }
  let onScan: () => void = () => {}
  const stop = startCodeReload({
    kept,
    integrations,
    busy: () => {
      calls.push('busy')
      if (unknown) throw Error('Cannot read reviews')
      return active
    },
    scan: () => {
      calls.push('scan')
      onScan()
      return code
    },
    retire: () => { calls.push('retire'); return !speaking },
    restart: () => { calls.push('restart') },
  }, (check, delay) => {
    assert.ok(delay >= 20_000 && delay < 25_000)
    assert.equal(timers.size, 0, 'only one pending check')
    const fire = () => { timers.delete(fire); check() }
    timers.add(fire)
    return () => { timers.delete(fire) }
  })
  const pending = () => {
    const [fire] = timers
    assert.ok(fire, 'a check is pending')
    return fire
  }
  return {
    calls, timers, stop, pending, tick: () => pending()(),
    busy: () => { active = true }, unknown: () => { unknown = true },
    quiet: () => { active = false; unknown = false },
    speaking: (value: boolean) => { speaking = value },
    duringScan: (fn: () => void) => { onScan = fn },
    disk: (changed: number, newestAt: string | null) => { code = { ...code, changed, newestAt } },
  }
}

test('unkept hosts never arm the background check or ask about work or code', () => {
  const reload = reloadFixture(false)
  assert.equal(reload.timers.size, 0)
  reload.stop()
  assert.deepEqual(reload.calls, [])
})

test('busy or unreadable hosts skip the scan; quiet hosts scan once and retry without a settled candidate', () => {
  const reload = reloadFixture()
  reload.busy()
  reload.tick()
  reload.unknown()
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy', 'busy'])

  reload.quiet()
  reload.disk(0, null)
  reload.tick()
  reload.disk(1, new Date(Date.now() + 60_000).toISOString())
  reload.tick()
  reload.duringScan(() => { throw Error('Source tree could not be read') })
  reload.tick()
  assert.deepEqual(reload.calls, ['busy', 'scan', 'busy', 'scan', 'busy', 'scan'])
  assert.equal(reload.timers.size, 1)
})

test('active or unreadable integration work vetoes both reload checks until it finishes', async (t) => {
  const root = temporaryDirectory(t)
  let active = true, unknown = false
  const integrations = await IntegrationHost.load({
    live: false, dataRoot: () => root, changed: () => {}, connected: () => false,
    hobkin: () => assert.fail('no running app'), snapshotWork: () => undefined,
    integrations: [{
      folder: 'reload-idle',
      manifest: { id: 'reload-idle', name: 'Idle', line: 'No blocker', commands: {}, screens: [] },
    }, {
      folder: 'reload-room',
      manifest: { id: 'reload-room', name: 'Room', line: 'Test room', commands: {}, screens: [] },
      host: () => ({
        pauseBlocker() {
          if (unknown) throw Error('Cannot read activity')
          return active ? 'Finish the conference first.' : undefined
        },
      }),
    }],
  })
  afterTest(t, () => integrations.close())
  const reload = reloadFixture(true, integrations)
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy'], 'an active conference prevents scanning')
  active = false
  reload.duringScan(() => { active = true })
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy', 'scan', 'busy'], 'new work prevents speech retirement and restart')
  active = false
  reload.duringScan(() => { unknown = true })
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy', 'scan', 'busy'], 'failed checks are not idle')
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy'], 'unreadable activity prevents scanning too')
  unknown = false
  reload.duringScan(() => {})
  reload.tick()
  assert.deepEqual(reload.calls, ['busy', 'scan', 'busy', 'retire', 'restart'])
  assert.equal(reload.timers.size, 0)
})

test('a settled candidate must pass the final quiet check and retire speech before a one-shot restart', () => {
  const reload = reloadFixture()
  reload.duringScan(reload.busy)
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy', 'scan', 'busy'])
  reload.quiet()
  reload.duringScan(reload.unknown)
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy', 'scan', 'busy'])
  reload.quiet()
  reload.duringScan(() => {})
  reload.speaking(true)
  reload.tick()
  assert.deepEqual(reload.calls.splice(0), ['busy', 'scan', 'busy', 'retire'])
  reload.speaking(false)
  reload.tick()
  assert.deepEqual(reload.calls, ['busy', 'scan', 'busy', 'retire', 'restart'])
  assert.equal(reload.timers.size, 0)
})

test('closing cancels the pending check, including a stale callback, and vetoes a restart during a check', () => {
  const pending = reloadFixture()
  const stale = pending.pending()
  pending.stop()
  pending.stop()
  assert.equal(pending.timers.size, 0)
  stale()
  assert.deepEqual(pending.calls, [])
  assert.equal(pending.timers.size, 0)

  const running = reloadFixture()
  running.duringScan(running.stop)
  running.tick()
  assert.deepEqual(running.calls, ['busy', 'scan'])
  assert.equal(running.timers.size, 0)
})
