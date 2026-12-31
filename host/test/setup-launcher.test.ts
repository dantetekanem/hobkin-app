import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { LauncherRun } from '../src/launcher-models.ts'
import { configDeps, configLauncher, splitCommand, useLauncher, type UseLauncherDeps } from '../src/setup-launcher.ts'

const TABLE = 'provider  model   context  max-out  thinking  images\nacme      deep-1  200K     32K      yes       yes\n'

/** A home whose config is a plain object: writes and restarts are written down, and nothing real is ever started. */
const home = (text: string, config: Record<string, unknown> = { main: {} }) => {
  const saw = { asked: [] as string[][], written: [] as Record<string, unknown>[], restarts: 0 }
  const run: LauncherRun = async (file, args) => (saw.asked.push([file, ...args]), { text: args.at(-1) === '--version' ? 'Pi 1.10.0' : text })
  const deps: UseLauncherDeps = {
    run,
    validate: (launcher) => {
      if (launcher.command[0]?.startsWith('-')) throw Error('launcher.command must not start with -')
    },
    read: () => config,
    write: (next) => saw.written.push(next),
    restart: async () => void saw.restarts++,
  }
  return { saw, deps }
}

test('a command is split into words, with quotes keeping a word whole', () => {
  assert.deepEqual(splitCommand('  work-pi --profile  "my team" \'a b\' '), ['work-pi', '--profile', 'my team', 'a b'])
  assert.deepEqual(splitCommand(''), [])
  assert.throws(() => splitCommand('work-pi "open'), /quote/)
})

test('a command that lists models is kept as the launcher in the config, and the main conversation starts again behind it', async () => {
  const { saw, deps } = home(TABLE)
  const launcher = await useLauncher('work-pi --flag', deps)

  assert.deepEqual(saw.asked, [['work-pi', '--flag', '--version'], ['work-pi', '--flag', '--no-approve', '--list-models']])
  assert.deepEqual(launcher, { command: ['work-pi', '--flag'] })
  assert.deepEqual(saw.written, [{ main: {}, launcher: { command: ['work-pi', '--flag'] } }])
  assert.equal(saw.restarts, 1)
})

test('a command that lists none is refused with what it printed, and nothing is kept or restarted', async () => {
  const { saw, deps } = home('Please log in first.\nNo models available.\n')
  await assert.rejects(useLauncher('work-pi', deps), /listed no models.*Please log in first\.\nNo models available\./s)
  assert.deepEqual(saw.written, [])
  assert.equal(saw.restarts, 0)

  const failing = home(TABLE)
  failing.deps.run = async () => {
    throw Error('command not found: work-pi')
  }
  await assert.rejects(useLauncher('work-pi', failing.deps), /command not found/)
  assert.deepEqual(failing.saw.written, [])
})

test('a command hobkin would refuse is never run, and a config that names a launcher already is left alone', async () => {
  const refused = home(TABLE)
  await assert.rejects(useLauncher('--evil', refused.deps), /cannot use that command/)
  assert.deepEqual(refused.saw.asked, [])

  const named = home(TABLE, { launcher: { command: ['x'] } })
  await assert.rejects(useLauncher('work-pi', named.deps), /already names a launcher/)
  assert.deepEqual(named.saw.asked, [])
  assert.deepEqual(named.saw.written, [])
})

test('a new home, which has no config yet, keeps the launcher: the step makes its config as its first conversation would', async () => {
  // On a work computer Pi starts only through the launcher, so the main conversation, which makes a new home's config,
  // cannot open before this step has kept it.
  const root = mkdtempSync(join(tmpdir(), 'hobkin-new-home-'))
  try {
    const file = join(root, 'config.json')
    assert.equal(existsSync(file), false)
    const run: LauncherRun = home(TABLE).deps.run!
    let restarts = 0

    const launcher = await useLauncher('custom-launcher pi', { ...(await configDeps(root)), run, restart: async () => void restarts++ })

    assert.deepEqual(launcher, { command: ['custom-launcher', 'pi'] })
    const config = JSON.parse(readFileSync(file, 'utf8')) as { version: number; main: { cwd: string }; launcher: unknown }
    assert.deepEqual(config.launcher, { command: ['custom-launcher', 'pi'] })
    assert.equal(config.version, 2)
    assert.equal(config.main.cwd, root, 'the main agent works in the home until the user points it somewhere, as in a home the host opened')
    assert.deepEqual(await configLauncher(root), { command: ['custom-launcher', 'pi'] })
    assert.equal(restarts, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a home that has its config keeps everything in it when the launcher is added', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-kept-home-'))
  try {
    const { initialize } = await import('hobkin/src/cli/config.mjs')
    const before = initialize(root, { cwd: '/Users/someone/work', now: '2026-11-01T10:00:00.000Z' })
    const run: LauncherRun = home(TABLE).deps.run!

    await useLauncher('custom-launcher pi', { ...(await configDeps(root)), run, restart: async () => {} })

    const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')) as Record<string, unknown>
    assert.deepEqual(config, { ...before, launcher: { command: ['custom-launcher', 'pi'] } })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Setup can await a provider listing while the user disables sensitive input. The
// later launcher save must preserve that newer choice, not replay the old config.
test('a concurrent Dream source opt-out survives launcher setup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-launcher-dream-'))
  try {
    const { initialize, updateConfig } = await import('hobkin/src/cli/config.mjs')
    initialize(root, { cwd: root })
    const { setDream, readDream } = await import('hobkin/src/cli/dream.mjs')
    setDream(root, { sources: { privateMemories: true } })
    const run: LauncherRun = async (_, args) => {
      if (args.at(-1) === '--version') return { text: '1.10.0' }
      setDream(root, { sources: { privateMemories: false } })
      return { text: TABLE }
    }
    await useLauncher('custom-launcher pi', { ...(await configDeps(root)), run, restart: async () => {} })
    assert.equal(readDream(root).settings.sources.privateMemories, false)
    assert.deepEqual(await configLauncher(root), { command: ['custom-launcher', 'pi'] })
    assert.throws(() => updateConfig(root, current => {
      setDream(root, { sources: { privateMemories: true } })
      return current
    }), /busy/)
    assert.equal(readDream(root).settings.sources.privateMemories, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a launcher must run a supported Pi before any write or restart', async () => {
  for (const text of ['0.9.0', 'no version']) {
    const { saw, deps } = home(TABLE)
    deps.run = async (_, args) => ({ text: args.at(-1) === '--version' ? text : TABLE })
    await assert.rejects(useLauncher('work-pi', deps), /version/)
    assert.deepEqual([saw.written, saw.restarts], [[], 0])
  }
})

test('an explicit repair cannot clobber another edit or pass the old environment to the replacement', async () => {
  const old = { command: ['old'], env: { COMPANY: 'old' } }
  const { saw, deps } = home(TABLE, { launcher: old })
  await useLauncher('new', deps, 'old')
  assert.deepEqual(saw.written, [{ launcher: { command: ['new'] } }])
  const root = mkdtempSync(join(tmpdir(), 'hobkin-repair-'))
  try {
    const { initialize, updateConfig } = await import('hobkin/src/cli/config.mjs')
    initialize(root, { cwd: root })
    updateConfig(root, c => ({ ...c, launcher: old }))
    const run: LauncherRun = async (file, args, env) => {
      if (args.at(-1) === '--list-models') updateConfig(root, c => ({ ...c, launcher: { command: ['other'] } }))
      return deps.run!(file, args, env)
    }
    await assert.rejects(useLauncher('new', { ...deps, ...(await configDeps(root)), run }, 'old'), /changed/)
    assert.deepEqual(await configLauncher(root), { command: ['other'] })
    assert.equal(saw.restarts, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
