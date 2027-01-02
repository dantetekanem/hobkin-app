import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { agentLaunchHttp } from '../src/agent-launch-http.ts'
import { poolHandlers } from '../src/pool.ts'
import { addMac } from 'hobkin/src/cli/native-mac/registry.mjs'
import { launchPlacementPin } from 'hobkin/src/cli/pool/launch-placement.mjs'
import { temporaryDirectory } from './support.ts'

test('native Gemini launch: authenticated discovery, explicit authorization, exact target and no fallback', async t => {
  const base = temporaryDirectory(t), home = join(base, 'home'), dataRoot = home, cwd = join(base, 'project')
  mkdirSync(home); mkdirSync(cwd)
  execFileSync('git', ['init', '-q'], { cwd })
  execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty'], { cwd })
  const machine = await addMac(dataRoot, 'test-mac', 'user@fixture.local', async () => 'e'.repeat(64))
  const pool = poolHandlers(() => dataRoot, { live: true, real: true })['pool.overview']!
  let consent = false, started = 0
  const handler = agentLaunchHttp('fixture-secret', {
    userHome: home, capture: () => ({ home, dataRoot, epoch: 'e' }), pool: () => pool({}), resolveEngine: engine => engine,
    pinPlacement: (_, target) => launchPlacementPin(dataRoot, target), canPinRemote: true,
    confirm: async prompt => { assert.match(prompt, /native Mac/); return consent },
    start: (args, _, plan) => {
      assert.deepEqual(args.machine, machine)
      assert.equal(args.cwd, plan.grant === 'none' ? '~' : cwd)
      started++
      return { id: 'abcd1234', run: 'hobkin:abcd1234:1' }
    },
  })
  const server = createServer((req, res) => { if (!handler(req, res)) res.end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const address = server.address(); assert.ok(address && typeof address === 'object')
  async function call(path: string, body?: object) {
    const response = await fetch(`http://127.0.0.1:${address && typeof address === 'object' ? address.port : 0}/agents/${path}`, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { authorization: 'Bearer fixture-secret', 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(dataRoot) },
    })
    return await response.json() as { status: string; version?: string; machines?: Array<{ capabilities: string[] }> }
  }
  const list = await call('compute')
  assert.deepEqual(list.machines?.[0]?.capabilities, ['native-mac-v1'])
  assert.ok(!JSON.stringify(list).includes('user@'))
  const cli = await import('../../packages/hobkin/src/cli/agent-commands.mjs' as string) as {
    runAgentCommands: (dir: string, args: string[]) => Promise<string>
  }
  mkdirSync(join(home, 'client'))
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: address.port, token: 'fixture-secret' }))
  const args = ['new', '--folder', cwd, '--engine', 'antigravity', '--model', 'gemini-4-neon-high',
    '--machine', machine.name, '--subagents', 'local', '--grant', 'project', '--wait', '--preview', '--json']
  const plan = JSON.parse(await cli.runAgentCommands(home, args))
  assert.equal(plan.status, 'preview')
  assert.equal(plan.machine, machine.name)
  assert.equal(plan.firstMessage, 'wait')
  assert.equal(plan.executionAvailable, true)
  assert.equal(started, 0)
  const homeArgs = args.map(value => value === cwd ? '~' : value === 'project' ? 'none' : value)
  const homePlan = JSON.parse(await cli.runAgentCommands(home, homeArgs))
  assert.equal(homePlan.status, 'preview')
  assert.equal(homePlan.grant, 'none')
  assert.equal(homePlan.revision, undefined)
  assert.match(homePlan.transfers.join(' '), /~\/Projects/)
  assert.doesNotMatch(homePlan.transfers.join(' '), /Poetry/)
  const noFolder = (row: string[]) => row.filter((_, index) => index !== 1 && index !== 2)
  assert.deepEqual(JSON.parse(await cli.runAgentCommands(home, noFolder(homeArgs))), homePlan)
  await assert.rejects(async () => cli.runAgentCommands(home, noFolder(args)))
  assert.equal(started, 0)
  const request = { machine, cwd, text: 'Run a test', engine: { kind: 'antigravity', model: 'gemini-4-neon-high' }, grant: 'project' }
  for (const diff of [{ grant: 'none' }, { engine: { kind: 'pi', model: 'test/pi', effort: 'low' } }, { engine: { kind: 'antigravity' } },
    { machine: { ...machine, pairingId: 'a'.repeat(64) } }, { workspace: { source: 'project', testing: true, name: 'project' } }]) {
    assert.notEqual((await call('new/preview', { ...request, ...diff })).status, 'preview')
  }
  assert.notEqual((await call('new/preview', { ...request, cwd: '~' })).status, 'preview')
  const fromHome = { ...request, cwd: '~', grant: 'none' }
  const homePreview = await call('new/preview', fromHome)
  assert.equal(homePreview.status, 'preview')
  const preview = await call('new/preview', request)
  assert.equal(preview.status, 'preview')
  const action = { ...request, version: preview.version }
  assert.equal((await call('new', action)).status, 'refused')
  assert.equal(started, 0)
  consent = true
  assert.equal((await call('new', action)).status, 'created')
  assert.equal(started, 1)
  assert.notEqual((await call('new', { ...fromHome, version: preview.version })).status, 'created')
  assert.equal((await call('new', { ...fromHome, version: homePreview.version })).status, 'created')
  assert.equal(started, 2)
})
