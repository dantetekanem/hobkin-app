import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { initialize, updateConfig } from 'hobkin/src/cli/config.mjs'
import type { PiSetup } from '#shared/protocol/setup.ts'
import type { FirstModels } from '#shared/tiers/first-models.ts'
import type { LauncherRun } from '../src/launcher-models.ts'
import { DesktopPi, findDesktopPi } from '../src/pi/desktop.ts'
import { configLauncher } from '../src/setup-launcher.ts'
import { cliBin, defaultHobkinMain, defaultPiCli } from '../src/setup/cli-shims.ts'
import { afterTest, Client, fakeModelServer, hostFor, piFolderFor, temporaryDirectory } from './support.ts'

const table = 'provider model context max-out thinking images\ncompany deep-1 200K 32K yes yes\n'
const managed = { source: 'path', launcher: { command: ['/work/bin/pi'] } } as const
const find = () => ({ source: managed.source, launcher: { command: [...managed.launcher.command] } })

function program(folder: string, name: string) {
  mkdirSync(folder, { recursive: true })
  const path = join(folder, name)
  writeFileSync(path, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  return path
}

test('discovery follows PATH order for pi, skipping relative paths, project bins and Hobkin shims', t => {
  const root = temporaryDirectory(t)
  const first = join(root, 'personal bin')
  const second = join(root, 'tools')
  const own = program(cliBin(root), 'pi')
  const project = join(root, 'node_modules/.bin')
  program(project, 'pi')
  const links = join(root, 'links')
  mkdirSync(links)
  symlinkSync(own, join(links, 'pi'))
  const path = ['.', 'bin', project, cliBin(root), links, first, second].join(delimiter)
  program(second, 'custom-launcher')
  assert.equal(findDesktopPi(root, path), null)
  const pi = program(first, 'pi')
  program(second, 'pi')
  assert.deepEqual(findDesktopPi(root, path), { source: 'path', launcher: { command: [pi] } })
})

test('one admission across startup, setup and model reads: save the checked command and only use its account', async t => {
  const root = temporaryDirectory(t)
  const calls: string[][] = []
  const run: LauncherRun = async (file, args) => {
    calls.push([file, ...args])
    assert.equal(existsSync(join(root, 'config.json')), false, 'do not initialize the home before verification')
    return { text: args.at(-1) === '--version' ? 'Pi 1.30.4-company' : table }
  }
  const pi = new DesktopPi({ root, find, local: () => 'bundled', run })
  const [access, state, other] = await Promise.all([pi.access(), pi.read(), pi.read()])
  assert.equal(state.source, 'path')
  assert.equal(state.matches, true)
  assert.deepEqual(other, state)
  assert.deepEqual(state.packages, [])
  assert.equal(state.canInstall, false)
  assert.deepEqual(await configLauncher(root), managed.launcher)
  const catalog = await access.list()
  assert.deepEqual(catalog.providers.map(p => p.connectedBy), ['launcher'])
  assert.deepEqual(catalog.models.map(m => [m.accountId, m.provider, m.id]), [['launcher', 'company', 'deep-1']])
  await assert.rejects(access.login('openai', { prompt: async () => assert.fail(), notify: () => assert.fail() }), /launcher|command/i)
  assert.deepEqual((await (await pi.access()).list()), catalog)
  assert.deepEqual(calls, [[...managed.launcher.command, '--version'], [...managed.launcher.command, '--no-approve', '--list-models']])
})

test('a discovered standalone Pi runs with no exact pin, and a failed discovery may be explicitly replaced', async t => {
  const root = temporaryDirectory(t)
  const path = program(join(root, 'tools'), 'pi')
  let ready = false
  let discoveries = 0
  const pi = new DesktopPi({
    root, local: () => 'bundled',
    find: () => { discoveries++; return findDesktopPi(root, join(root, 'tools')) },
    run: async (file, args) => {
      assert.equal(file, path)
      return { text: args.at(-1) === '--version' ? '2.0.0' : ready ? table : 'No models' }
    },
  })
  const status = await pi.read()
  assert.equal(status.source, 'path')
  assert.equal(status.launcher, path)
  assert.equal(await pi.replacement(path), undefined)
  assert.equal(await pi.replacement('wrong'), 'wrong')
  await assert.rejects(pi.requireLocal(), /local Pi/)
  ready = true
  assert.equal((await pi.read()).matches, true)
  assert.equal(await pi.replacement(path), path)
  assert.equal(discoveries, 1)
  assert.deepEqual(await configLauncher(root), { command: [path] })
})

test('a configured launcher wins, retaining its environment, even on a machine without a local SDK', async t => {
  const root = temporaryDirectory(t)
  initialize(root, { cwd: root })
  const launcher = { command: ['approved', 'pi'], env: { REGION: 'east' } }
  updateConfig(root, current => ({ ...current, launcher }))
  const run: LauncherRun = async (file, args, env) => {
    assert.equal(file, 'approved')
    assert.equal(env.REGION, 'east')
    return { text: args.at(-1) === '--version' ? '1.1.0' : table }
  }
  const pi = new DesktopPi({ root, find: () => assert.fail('no search'), local: () => null, run })
  assert.equal((await pi.read()).source, 'configured')
  assert.equal((await (await pi.access()).list()).models[0]?.provider, 'company')
  assert.deepEqual(await configLauncher(root), launcher)
})

test('unavailable, incompatible, and signed-out company Pi block fallback, survive disappearance and can recover', async t => {
  const root = temporaryDirectory(t)
  let available = true
  let version = ''
  let models = 'No models available. private-output'
  const run: LauncherRun = async (_, args) => {
    if (!version) throw Error('private-output')
    return { text: args.at(-1) === '--version' ? version : models }
  }
  const pi = new DesktopPi({ root, find: () => available ? find() : null, local: () => 'bundled', run })
  for (const v of ['', '0.9.1', '1.1.1']) {
    version = v
    const result = await pi.read()
    assert.equal(result.matches, false)
    assert.equal(result.canInstall, false)
    assert.ok(result.problem && !result.problem.includes('private-output'))
    assert.equal(result.launcher, managed.launcher.command[0])
    assert.equal(existsSync(join(root, 'config.json')), false)
    assert.deepEqual(await (await pi.access()).list(), { providers: [], models: [] })
    available = false
  }
  models = table
  assert.equal((await pi.read()).matches, true)
  assert.deepEqual(await configLauncher(root), managed.launcher)
})

test('a changed launcher during discovery is not overwritten or admitted with the wrong models', async t => {
  const root = temporaryDirectory(t)
  initialize(root, { cwd: root })
  const launcher = { command: ['replacement'] }
  const run: LauncherRun = async (file, args) => {
    if (file === 'replacement') throw Error('not ready')
    if (args.at(-1) === '--version') return { text: '1.2.3' }
    updateConfig(root, current => ({ ...current, launcher }))
    return { text: table }
  }
  const pi = new DesktopPi({ root, find, local: () => null, run })
  await assert.rejects(pi.read(), /changed/)
  assert.deepEqual(await configLauncher(root), launcher)
  assert.deepEqual((await (await pi.access()).list()).models, [])
})

test('a live host verifies a custom command once and reuses its session and models without a second Pi', { timeout: 20000 }, async t => {
  const root = temporaryDirectory(t)
  const server = await fakeModelServer(t, request => ({ text: 'Local reply from ' + request.model }))
  // The wrapper starts on a model other than the first row of --list-models. It has no medium level.
  const agent = piFolderFor(t, server.baseUrl, { defaultModel: 'deepseek-v4-pro' })
  const bin = join(root, 'work bin')
  const log = join(root, 'calls')
  const cli = defaultPiCli(defaultHobkinMain())
  assert.ok(cli)
  const file = program(bin, 'custom-launcher')
  // Only the wrapper knows where the test account is. The SDK in the host must never look for one.
  writeFileSync(file, `#!/bin/sh
[ "$1" = pi ] || exit 1
shift
echo "$1" >> '${log}'
exec /usr/bin/env -i HOME='${root}' PATH='/usr/bin:/bin' PI_CODING_AGENT_DIR='${agent}' PI_OFFLINE=1 PI_TELEMETRY=0 '${process.execPath}' --no-install '${cli}' "$@"
`)
  const pi = new DesktopPi({ root, find: () => findDesktopPi(root, bin), local: () => null })
  const host = await hostFor(t, { root, live: true, desktopPi: pi, openUrl: () => assert.fail('unexpected sign-in') })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  const initial = await client.run<PiSetup>('setup.pi')
  assert.equal(initial.source, 'missing')
  const result = await client.run<PiSetup>('setup.launcher', { command: `"${file}" pi` })
  assert.equal(result.matches, true, result.problem)
  assert.equal(result.source, 'configured')
  assert.deepEqual(await configLauncher(root), { command: [file, 'pi'] })
  assert.equal((await client.run<PiSetup>('setup.pi')).source, 'configured')
  const view = await client.until(v => v.owner?.state === 'live' || v.owner?.state === 'failed', 'the company Pi session')
  assert.equal(view.owner?.state, 'live', JSON.stringify(view.owner))
  assert.equal(view.signIn?.status, 'signed-in')
  assert.deepEqual(view.models?.providers.map(p => p.connectedBy), ['launcher'])
  const first = await client.run<FirstModels>('tiers.first', {})
  assert.ok(first.set)
  assert.equal(first.lead.model, 'deepseek/deepseek-v4-pro')
  assert.equal(first.lead.effort, 'high')
  assert.equal(first.applied, true)
  await client.run('conversation.send', { text: 'hello' })
  await client.until(v => v.messages.some(m => m.role === 'assistant' && m.content.startsWith('Local reply from ')), 'a local reply')
  assert.deepEqual(server.requests.map(request => request.model), ['deepseek-v4-pro'])
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['--version', '--no-approve', '--mode'])
})

test('a live empty Mac offers a private install but never calls it from discovery, and rechecks before installing', async t => {
  const root = temporaryDirectory(t)
  let found = false
  let installs = 0
  const pi = new DesktopPi({ root, find: () => found ? find() : null, local: () => null, run: async () => { throw Error('blocked') } })
  const host = await hostFor(t, { root, live: true, desktopPi: pi, installPi: async () => { installs++ } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  const status = await client.run<PiSetup>('setup.pi', {})
  assert.equal(status.source, 'missing')
  assert.equal(status.canInstall, true)
  assert.equal(status.installed, false)
  assert.deepEqual(await client.run('models.list', {}), { providers: [], models: [], piMissing: true })
  assert.equal(installs, 0)
  found = true
  assert.equal((await client.command('setup.install-pi', {})).ok, false)
  assert.equal((await client.command('setup.install-package', { name: 'pi-extended-teams' })).ok, false)
  assert.equal(installs, 0)
  const blocked = await client.run<PiSetup>('setup.pi', {})
  assert.equal(blocked.source, 'path')
  assert.equal(blocked.canInstall, false)
  assert.deepEqual(await client.run('models.list'), { providers: [], models: [] }, 'a failed launcher is not a missing Pi')
})
