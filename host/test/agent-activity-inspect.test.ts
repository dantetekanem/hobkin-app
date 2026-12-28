import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { agentInventoryHttp } from '../src/agent-inventory-http.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { HobkinConversation } from '#shared/protocol/hobkins.ts'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
function run(root: string, ...args: string[]) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...(args[0] === 'agent-schedules' ? args : ['agents', ...args])], { cwd: root, env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err }))
  })
}

test('exact activity inspection is read only and refuses unknown owners or cursors', { timeout: 30_000 }, async t => {
  let calls = 0
  const host = await hostFor(t, { integrationFolder: [], keychain: false, scripted: { reply: () => { calls++; return { text: 'Private fixture reply' } } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const folder = temporaryDirectory(t)
  const create = () => client.run<{ id: string; run: null }>('hobkin.start', { cwd: folder, engine: { kind: 'tier', tier: 'fast' }, title: 'Twin name' })
  const first = await create(), second = await create()
  await client.until(({ snapshot }) => snapshot.hobkins?.length === 2)
  const main = await run(host.root, 'activity', 'main:main', '--json')
  assert.equal(main.status, 0, main.err)
  assert.deepEqual(JSON.parse(main.out).steps, [])
  for (const args of [['activity', `durable:${first.id}`], ['activity', `durable:${second.id}`], ['activity', 'Twin name'], ['activity', 'job:fixture-stale'], ['activity', 'main:main', '--before', 'a'.repeat(64)]]) {
    const rejected = await run(host.root, ...args)
    assert.notEqual(rejected.status, 0)
    assert.equal(rejected.out, '')
  }
  assert.equal(calls, 0)
  assert.ok(client.view.snapshot.hobkins?.every(row => row.turns === 0 && row.run === null))
})

test('mounted inventory reads sealed pages, descendants and schedule ownership without raw content', { timeout: 120_000 }, async t => {
  const home = realpathSync(temporaryDirectory(t)), token = 'fixture-inspect-token'
  const first = 'deadbeef', second = 'f00df00d', key = `hobkin:${first}:1`
  const entries: ActivityEntry[] = Array.from({ length: 85 }, (_, n) => ({ id: `tool:step${n}`, kind: 'tool', name: 'bash', at: 1000 + n, state: 'completed', input: 'secret input', output: 'secret output' }))
  const row = (id: string) => ({ id, title: 'Twin name', state: 'waiting', turns: 1, run: null, createdAt: '2026-01-01T00:00:00Z' })
  const snapshot = { connection: 'connected', busy: false, runs: [{ id: 'fixture-run', title: 'Twin name', state: 'running', kind: 'background' }], hobkins: [row(first), row(second)], mainActivity: entries.slice(0, 1), mainChildren: [{ id: 'main-child', name: 'secret child name', state: 'running' }], jobActivity: { [key]: entries, [`hobkin:${second}:1`]: entries, 'fixture-run': entries.slice(0, 2) }, jobChildren: { [key]: [{ id: 'child-id', name: 'secret child name', state: 'reported', startedAt: 30 }], 'fixture-run': [{ id: 'job-child', name: 'secret child name', state: 'queued' }] }, agentSchedules: [{ id: 'first-wake', owner: { kind: 'hobkin', id: first }, state: 'paused', command: 'secret command' }, { id: 'second-wake', owner: { kind: 'hobkin', id: second }, state: 'waiting' }, { id: 'main-wake', owner: { kind: 'main' }, state: 'done' }, { id: 'job-wake', owner: { kind: 'run', id: 'fixture-run' }, state: 'waiting', nextAt: '2026-01-01T00:05:00Z', last: { at: '2026-01-01T00:04:00Z', outcome: 'pending', woke: false, line: 'secret output' } }] }
  Object.assign(snapshot,{ contexts:{[key]:{engine:'pi',tokens:42,window:200,auto:true}},pulses:{[key]:{startedAt:100, lastTokenAt:110,tokens:12,phase:'working',direction:'down'}},teamsAgents:{[key]:[{key:'call:one',name:'secret child',lifecycle:'life-one',state:'running',group:'group-one',summary:'secret report',messages:[{text:'secret message'}],steps:entries.slice(0,2)}]}})
  const historyOwners: unknown[] = []
  const fileManifest = { project: 'fixture-project', branch: 'topic', action: 'pr', files: ['path with spaces.ts'], stats: { 'path with spaces.ts': { status: 'modified', added: 2, removed: 1 } } }
  const reply = 'secret fixture answer\n\n```hobkin-files\n' + JSON.stringify(fileManifest) + '\n```'
  const turnRecord = { n: 1, run: key, status: 'completed', asked: 'secret asked', reply }
  const fileOwners: string[] = []
  let epoch = 'one'
  const handler = agentInventoryHttp(token, () => home, () => snapshot as unknown as WireSnapshot, {
    binding: () => ({ home, dataRoot: home, epoch }),
    files: async id => {
      fileOwners.push(id)
      return { hobkin: snapshot.hobkins.find(row => row.id === id), turns: id === first ? [turnRecord] : [] } as unknown as HobkinConversation
    },
    scheduleRuns: async target => {
      historyOwners.push(target)
      return { schedules: [{ id: `${target.id ?? 'main'}-history`, does: 'shell', command: 'secret command', runs: [{ at: '2026-01-01T00:05:00Z', startedAt: '2026-01-01T00:04:00Z', outcome: 'failed', exitCode: 1, woke: false, tail: 'secret output' }] }] }
    },
  })
  const server = createServer((req, res) => { if (!handler(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => server.close())
  const address = server.address() as { port: number }
  mkdirSync(join(home, 'client'), { recursive: true })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: address.port, token }))
  const inspect = (...args: string[]) => run(home, ...args, '--json')
  const read = async (...args: string[]) => {
    const result = await inspect(...args)
    assert.equal(result.status, 0, result.err)
    assert.doesNotMatch(result.out, /secret|fixture-inspect-token/)
    return JSON.parse(result.out)
  }
  const latest = await read('activity', `durable:${first}`)
  assert.equal(latest.steps.length, 40)
  assert.equal(latest.context.tokens,42)
  assert.equal(latest.pulse.tokens,12)
  assert.equal(latest.steps[0].id, 'tool:step45')
  assert.match(latest.before, /^[a-f0-9]{64}$/)
  assert.deepEqual(latest.steps.at(-1), { id: 'tool:step84', kind: 'shell', at: 1084, state: 'completed' })
  const older = await read('activity', `durable:${first}`, '--before', latest.before)
  assert.equal(older.steps.at(-1).id, 'tool:step44')
  const oldest = await read('activity', `durable:${first}`, '--before', older.before)
  assert.equal(oldest.steps.length, 5)
  assert.equal(oldest.before, null)
  assert.notEqual((await inspect('activity', `durable:${second}`, '--before', latest.before)).status, 0)
  epoch = 'two'
  assert.notEqual((await inspect('activity', `durable:${first}`, '--before', latest.before)).status, 0)
  epoch = 'one'
  const child = await read('children', `durable:${first}`)
  assert.deepEqual(child.children, [{ id: 'child-id', state: 'reported', startedAt: 30 }])
  assert.equal(child.turn, 1)
  assert.deepEqual(child.teams,[{id:`teams:${key}/call:one`,state:'running',lifecycle:'life-one',group:'group-one',stepCount:2,messageCount:1,reportRecorded:true,controllable:false}])
  assert.notEqual((await inspect('children', `durable:${second}`)).status, 0)
  assert.deepEqual((await read('agent-schedules', 'list', '--owner', `durable:${first}`)).schedules, [{ id: 'first-wake', state: 'paused' }])
  assert.deepEqual((await read('agent-schedules', 'list', '--owner', `durable:${second}`)).schedules, [{ id: 'second-wake', state: 'waiting' }])
  assert.notEqual((await inspect('agent-schedules', 'cancel', '--owner', `durable:${first}`)).status, 0)
  const history = await read('agent-schedules', 'runs', '--owner', `durable:${first}`)
  assert.deepEqual(history.schedules, [{ id: `${first}-history`, does: 'shell', runs: [{ at: '2026-01-01T00:05:00.000Z', startedAt: '2026-01-01T00:04:00.000Z', outcome: 'failed', exitCode: 1, woke: false }] }])
  const secondHistory = await read('agent-schedules', 'runs', '--owner', `durable:${second}`)
  assert.equal(secondHistory.schedules[0].id, `${second}-history`)
  assert.deepEqual(historyOwners, [{ kind: 'hobkin', id: first }, { kind: 'hobkin', id: second }])
  assert.equal((await read('activity', 'main:main')).steps.length, 1)
  assert.equal((await read('activity', 'job:fixture-run')).steps.length, 2)
  assert.deepEqual((await read('children', 'main:main')).children, [{ id: 'main-child', state: 'running' }])
  assert.deepEqual((await read('children', 'job:fixture-run')).children, [{ id: 'job-child', state: 'queued' }])
  assert.deepEqual((await read('agent-schedules', 'list', '--owner', 'main:main')).schedules, [{ id: 'main-wake', state: 'done' }])
  assert.deepEqual((await read('agent-schedules', 'list', '--owner', 'job:fixture-run')).schedules, [{ id: 'job-wake', state: 'waiting', nextAt: '2026-01-01T00:05:00.000Z', last: { at: '2026-01-01T00:04:00.000Z', outcome: 'pending', woke: false } }])
  assert.equal((await read('agent-schedules', 'runs', '--owner', 'main:main')).schedules[0].id, 'main-history')
  assert.equal((await read('agent-schedules', 'runs', '--owner', 'job:fixture-run')).schedules[0].id, 'fixture-run-history')
  assert.deepEqual(historyOwners.slice(2), [{ kind: 'main' }, { kind: 'run', id: 'fixture-run' }])
  assert.equal(history.ownerStatus, 'active')
  const ended = await read('agent-schedules', 'runs', '--owner', 'job:closed-fixture')
  assert.equal(ended.ownerStatus, 'not-live-retained-history')
  assert.equal(ended.schedules[0].id, 'closed-fixture-history')
  snapshot.agentSchedules.push({id:'closed-wake',owner:{kind:'run',id:'closed-fixture'},state:'done'} as typeof snapshot.agentSchedules[number])
  const closedList = await read('agent-schedules','list','--owner','job:closed-fixture')
  assert.equal(closedList.ownerStatus,'not-live-retained-history')
  assert.deepEqual(closedList.schedules,[{id:'closed-wake',state:'done'}])
  const shown = await read('files', `durable:${first}`, '--turn', '1')
  assert.deepEqual(shown, { id: `durable:${first}`, run: key, turn: 1, currentTurn: 1, files: { project: fileManifest.project, branch: fileManifest.branch, action: 'pr', entries: [{ path: 'path with spaces.ts', status: 'Modified', from: null, lines: { added: 2, removed: 1 } }] }, offers: [{ label: 'Open a Pull Request', shipping: true }] })
  assert.notEqual((await inspect('files', `durable:${second}`, '--turn', '1')).status, 0)
  assert.notEqual((await inspect('files', 'durable:aaaaaaaa')).status, 0)
  assert.deepEqual(fileOwners, [first, second])
  snapshot.hobkins[0]!.turns = 2
  const old = await read('files', `durable:${first}`, '--turn', '1')
  assert.deepEqual(old.files, shown.files)
  assert.deepEqual(old.offers, [])
  assert.equal(old.currentTurn, 2)
  assert.notEqual((await inspect('files', `durable:${first}`)).status, 0)
  assert.notEqual((await inspect('activity', `durable:${first}`, '--turn', '1', '--before', latest.before)).status, 0)
  const wrong = await fetch(`http://127.0.0.1:${address.port}/agents/activity?id=durable:${first}`, { headers: { authorization: 'Bearer wrong', 'x-hobkin-home': encodeURIComponent(home) } })
  assert.equal(wrong.status, 401)
  const wrongRoot = await fetch(`http://127.0.0.1:${address.port}/agents/activity?id=durable:${first}`, { headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(join(home, 'wrong')) } })
  assert.equal(wrongRoot.status, 409)
  const post = await fetch(`http://127.0.0.1:${address.port}/agents/activity?id=durable:${first}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home) } })
  assert.equal(post.status, 405)
  assert.equal(entries.length, 85)
})

test('real native durable reads return no file card or history when none exists, without starting an extra turn', { timeout: 30_000 }, async t => {
  const host = await hostFor(t, { integrationFolder: [], keychain: false })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const args = { cwd: temporaryDirectory(t), engine: { kind: 'tier', tier: 'fast' }, title: 'Twin name' }
  const first = await client.run<{ id: string }>('hobkin.start', { ...args, text: 'Fixture-only turn' })
  const second = await client.run<{ id: string }>('hobkin.start', args)
  await client.until(({ snapshot }) => snapshot.hobkins?.some(row => row.id === first.id && row.turns === 1 && row.state === 'waiting') === true)
  const read = async (...words: string[]) => {
    const result = await run(host.root, ...words, '--json')
    assert.equal(result.status, 0, result.err)
    assert.doesNotMatch(result.out, /scripted job runner|Fixture-only turn/)
    return JSON.parse(result.out)
  }
  const shown = await read('files', `durable:${first.id}`, '--turn', '1')
  assert.deepEqual(shown, { id: `durable:${first.id}`, run: `hobkin:${first.id}:1`, turn: 1, currentTurn: 1, files: null, offers: [] })
  assert.notEqual((await run(host.root, 'files', `durable:${second.id}`, '--turn', '1')).status, 0)
  assert.notEqual((await run(host.root, 'files', `durable:${first.id}`, '--turn', '2')).status, 0)
  assert.deepEqual((await read('agent-schedules', 'runs', '--owner', `durable:${first.id}`)).schedules, [])
  const cancel = await run(host.root, 'agent-schedules', 'cancel', 'deadbeef', '--owner', `durable:${first.id}`)
  assert.notEqual(cancel.status, 0)
  assert.match(cancel.err, /unsupported/)
  assert.equal(client.view.snapshot.hobkins?.find(row => row.id === first.id)?.turns, 1)
  assert.equal(client.view.snapshot.hobkins?.find(row => row.id === second.id)?.turns, 0)
})
