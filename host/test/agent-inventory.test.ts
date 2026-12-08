import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))

function runCli(root: string, ...args: string[]) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: root,
      env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err }))
  })
}

test('public agents CLI lists the actual scripted host inventory without starting turns', { timeout: 30_000 }, async t => {
  let modelCalls = 0
  const host = await hostFor(t, { integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Fixture', hold: true } } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const folder = temporaryDirectory(t)
  const args = { cwd: folder, engine: { kind: 'tier', tier: 'fast' }, title: 'Twin name' }
  const first = await client.run<{ id: string; run: null }>('hobkin.start', args)
  const second = await client.run<{ id: string; run: null }>('hobkin.start', args)
  assert.equal(first.run, null)
  assert.equal(second.run, null)
  await client.until(({ snapshot }) => snapshot.hobkins?.length === 2 && snapshot.hobkins.every(item => item.state === 'waiting' && item.turns === 0))

  const before = modelCalls
  const all = await runCli(host.root, 'agents', 'list', '--json')
  assert.equal(all.status, 0, all.err)
  const durableRows = [second, first].map(({ id }) => ({ kind: 'durable', id: `durable:${id}`, name: args.title, state: 'waiting' }))
  assert.deepEqual(JSON.parse(all.out), [{ kind: 'main', id: 'main:main', name: 'the main hobkin', state: 'waiting' }, ...durableRows])
  const durable = await runCli(host.root, 'agents', 'list', '--kind', 'durable', '--json')
  assert.equal(durable.status, 0, durable.err)
  assert.deepEqual(JSON.parse(durable.out), durableRows)
  const jobs = await runCli(host.root, 'agents', 'list', '--kind', 'job')
  assert.equal(jobs.status, 0, jobs.err)
  assert.equal(jobs.out, 'No job agents.\n')
  const human = await runCli(host.root, 'agents', 'list')
  assert.equal(human.status, 0, human.err)
  assert.match(human.out, new RegExp(`durable:${first.id}.*Twin name.*waiting`))
  assert.match(human.out, new RegExp(`durable:${second.id}.*Twin name.*waiting`))
  const wrong = temporaryDirectory(t)
  mkdirSync(join(wrong, 'client'))
  writeFileSync(join(wrong, 'client', 'host.json'), readFileSync(join(host.root, 'client', 'host.json')))
  const mismatch = await runCli(wrong, 'agents', 'list')
  assert.notEqual(mismatch.status, 0)
  assert.equal(mismatch.out, '')
  assert.match(mismatch.err, /409/)
  const offline = await runCli(temporaryDirectory(t), 'agents', 'list')
  assert.notEqual(offline.status, 0)
  assert.equal(offline.out, '')
  assert.equal(modelCalls, before)
  const listed = await client.run<{ hobkins: { id: string; title: string; state: string }[] }>('hobkin.list')
  assert.deepEqual(listed.hobkins, [second, first].map(({ id }) => ({ id, title: args.title, state: 'waiting' })))
  assert.ok(client.view.snapshot.hobkins?.every(item => item.turns === 0 && item.run === null))
  assert.deepEqual(await client.run('agent.list', {}), { agents: [] })

  // Only this explicitly started fixture turn makes the main row working. Its run ID is not its identity.
  await client.run('conversation.send', { text: 'Fixture-only private prompt' })
  await client.until(({ snapshot }) => snapshot.busy === true)
  const working = await runCli(host.root, 'agents', 'list', '--kind', 'main', '--json')
  assert.equal(working.status, 0, working.err)
  assert.deepEqual(JSON.parse(working.out), [{ kind: 'main', id: 'main:main', name: 'the main hobkin', state: 'working' }])
  await client.run('conversation.stop')
})
