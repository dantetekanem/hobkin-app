import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
function run(root: string, ...args: string[]) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'agents', ...args], { cwd: root, env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err }))
  })
}

test('task reads on the actual scripted host do not create a turn or invoke a model', { timeout: 30_000 }, async t => {
  let modelCalls = 0
  const host = await hostFor(t, { integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Unexpected fixture model call' } } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const first = await client.run<{ id: string; run: null }>('hobkin.start', { cwd: temporaryDirectory(t), engine: { kind: 'tier', tier: 'fast' }, title: 'Unstarted' })
  assert.equal(first.run, null)
  await client.until(({ snapshot }) => snapshot.hobkins?.some(item => item.id === first.id && item.turns === 0) === true)
  const main = await run(host.root, 'tasks', 'main:main', '--json')
  assert.equal(main.status, 0, main.err)
  assert.deepEqual(JSON.parse(main.out), { id: 'main:main', scope: 'retained-activity', tasks: [] })
  const unavailable = await run(host.root, 'tasks', `durable:${first.id}`, '--json')
  assert.notEqual(unavailable.status, 0)
  assert.equal(unavailable.out, '')
  assert.match(unavailable.err, /unavailable/)
  assert.equal(modelCalls, 0)
  assert.ok(client.view.snapshot.hobkins?.every(item => item.turns === 0 && item.run === null))
  assert.equal(client.view.snapshot.busy, false)
  assert.deepEqual(await client.run('agent.list', {}), { agents: [] })
})
