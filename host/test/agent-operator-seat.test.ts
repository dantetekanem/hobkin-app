import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { test } from 'node:test'
import { resolveDataRoot } from 'hobkin/src/cli/migration/admission.mjs'
import type { HarnessRequest } from 'hobkin/src/cli/application.mjs'
import { HomeOwner } from '../src/owner.ts'
import { OperatorHome } from '../src/operator-home.ts'
import { KeptAcpSessions, type AcpClient } from '../src/antigravity/acp-client.ts'
import { agentOperatorSeat } from '../src/agent-operator-seat.ts'
import { agentLaunchHttp } from '../src/agent-launch-http.ts'
import { agentLifecycleHttp } from '../src/agent-lifecycle-http.ts'
import type { LifecycleIntent } from '../src/agent-lifecycle.ts'
import { agentInventoryHttp } from '../src/agent-inventory-http.ts'
import { afterTest, temporaryDirectory } from './support.ts'

// Synthetic clients: no child process, transport or real ACP session. Exit is independent of requesting close.
function hold(kept: KeptAcpSessions, file: string, sessionId: string, close: () => Promise<void>) {
  let exit!: () => void
  const closed = new Promise<{ code: number; signal: null }>(resolve => { exit = () => resolve({ code: 0, signal: null }) })
  const client = { alive: true, closed, setHandlers() {}, closeGracefully: close } as unknown as AcpClient
  kept.put(file, { client, cwd: '/', sessionId, permissions: '', sandbox: true, mcpKey: '', model: null, effort: null, window: null })
  return exit
}

test('guarded End waits for captured ACP exits, even after eviction, without closing a successor', async () => {
  const kept = new KeptAcpSessions(), file = '/fixture/continued-conversation.jsonl', calls: string[] = []
  const firstExit = hold(kept, file, 'evicted', async () => { calls.push('evicted') })
  const oldExit = hold(kept, file, 'ending', async () => { calls.push('ending') })
  let finished = false
  const end = kept.closeForEnd(file).then(() => { finished = true })
  assert.deepEqual(calls, ['evicted', 'ending'])
  const nextExit = hold(kept, file, 'successor', async () => { calls.push('successor') })
  oldExit()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(finished, false, 'a detached close request alone does not prove the predecessor exited')
  firstExit(); await end
  assert.deepEqual(calls, ['evicted', 'ending'])
  nextExit()
})

// Actual local HTTP requests run through the fixed adapter and installed scripted runtime, not a fake mutation.
test('scripted owner can launch waiting and manage the exact durable agent, with consent injected only in-process', { timeout: 30000 }, async t => {
  const root = join(temporaryDirectory(t), 'home')
  const oldHome = process.env.HOBKIN_HOME
  afterTest(t, () => { if (oldHome === undefined) delete process.env.HOBKIN_HOME; else process.env.HOBKIN_HOME = oldHome })
  let resolve!: () => void, reject!: (error: Error) => void
  const ready = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  const owner = new HomeOwner({ root, live: false, real: false, scripted: { reply: () => ({ text: 'Scripted only' }) }, onSessionEvent() {}, onChange() {
    if (owner.state.state === 'live') resolve()
    if (owner.state.state === 'failed') reject(Error(owner.state.message))
  } })
  afterTest(t, () => owner.close())
  owner.start()
  await ready
  const dataRoot = resolveDataRoot(root)
  const token = 'fixture-operator-token'
  let approved = false, prompts = 0, visible = true, drift = false
  const kept = new KeptAcpSessions(), closedFiles: string[] = []
  const operatorHome = new OperatorHome()
  operatorHome.pin(root, dataRoot)
  const seatOptions = { owner, root, dataRoot, operatorHome, home: () => visible ? realpathSync(root) : null, native: false,
    modelProblem: () => null, claudeMissing: async () => 'Not installed', antigravityMissing: async () => 'Not installed',
    onEnd: (sessionFile: string) => { closedFiles.push(sessionFile); return kept.closeForEnd(sessionFile) } }
  const production = agentOperatorSeat(seatOptions)
  assert.equal(production.launch.confirm, undefined)
  assert.equal(production.launch.canPinRemote, false)
  const seat = agentOperatorSeat(seatOptions, async () => { prompts++; if (drift) visible = false; return approved })
  const launch = agentLaunchHttp(token, seat.launch), lifecycle = agentLifecycleHttp(token, seat.captureLifecycle, seat.lifecycle)
  const inventory = agentInventoryHttp(token, seatOptions.home, () => owner.snapshot)
  const server = createServer((req, res) => { if (!launch(req, res) && !lifecycle(req, res) && !inventory(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())))
  const { port } = server.address() as AddressInfo
  const request = async (path: string, body: object) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(realpathSync(root)), 'x-hobkin-data-root': encodeURIComponent(realpathSync(dataRoot)) }, body: JSON.stringify(body) })
    return await response.json() as any
  }
  const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
  const directory = temporaryDirectory(t)
  const address = { port, token }
  mkdirSync(join(root, 'client'), { recursive: true })
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify(address))
  const run = (args: string[], home = root, json = true) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, 'agents', ...args, '--home', home, ...(json ? ['--json'] : [])], { cwd: directory, timeout: 15_000, env: { HOME: directory, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' } }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const success = async (...args: string[]) => {
    const result = await run(args)
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
    return JSON.parse(result.stdout)
  }
  const newArgs = ['new', '--folder', root, '--engine', 'pi', '--model', 'openai/gpt-5.4', '--effort', 'low', '--machine', 'local', '--subagents', 'local', '--grant', 'none', '--title', 'Public fixture', '--wait']
  const publicPreview = await success(...newArgs, '--preview')
  assert.equal(publicPreview.status, 'preview')
  assert.deepEqual(publicPreview.engine, { kind: 'pi', model: 'openai/gpt-5.4', effort: 'low' })
  assert.equal(prompts, 0)
  assert.notEqual((await run(newArgs)).code, 0)
  assert.equal(prompts, 1)
  assert.equal((await success('list', '--kind', 'durable')).length, 0)
  approved = true
  const created = await success(...newArgs)
  assert.equal(created.status, 'created')
  assert.equal(created.run, null)
  const id = created.id
  const shownPublic = await success('show', id)
  assert.deepEqual({ state: shownPublic.state, model: shownPublic.model, effort: shownPublic.effort }, { state: 'waiting', model: 'openai/gpt-5.4', effort: 'low' })
  assert.equal((await success('rename', id, 'Public renamed', '--preview')).scope, 'identity')
  assert.equal((await success('show', id)).name, 'Public fixture')
  await success('rename', id, 'Public renamed')
  await success('change-model', id, 'openai/gpt-5.4-mini')
  await success('change-effort', id, 'high')
  const edited = await success('show', id)
  assert.deepEqual({ name: edited.name, model: edited.model, effort: edited.effort }, { name: 'Public renamed', model: 'openai/gpt-5.4-mini', effort: 'high' })
  assert.notEqual((await run(['stop', id, 'for-now'])).code, 0, 'a waiting durable agent has no current run to stop')
  await success('end', id)
  assert.equal((await success('show', id)).state, 'ended')
  assert.notEqual((await run(['rename', id, 'Closed'])).code, 0)
  await success('reopen', id)
  assert.equal((await success('show', id)).state, 'waiting')

  // The actual runtime admits a first-message turn, but its injected harness only records entry and waits for Stop.
  // No provider, child agent, or worker can start here. The native Stop must release the exact controller and retain the durable identity.
  let enter!: (request: HarnessRequest) => void
  const entered = new Promise<HarnessRequest>(resolve => { enter = resolve })
  const runner = (owner.app as unknown as { runner: { runHarness: (request: HarnessRequest) => Promise<unknown> } }).runner
  runner.runHarness = async request => {
    assert.equal(typeof request.sessionFile, 'string')
    writeFileSync(request.sessionFile as string, 'Fixture conversation\n')
    enter(request)
    await new Promise<void>(resolve => request.signal!.aborted ? resolve() : request.signal!.addEventListener('abort', () => resolve(), { once: true }))
    return { id: request.id, status: 'interrupted', harness: 'pi', text: '', model: request.model, effort: request.effort, cost: null }
  }
  const words = join(directory, 'message.txt')
  writeFileSync(words, 'Hold the scripted turn')
  const working = await success(...newArgs.slice(0, -1), '--first-message-file', words)
  const actualRun = await entered
  assert.equal(actualRun.model, 'openai/gpt-5.4')
  assert.equal(actualRun.effort, 'low')
  assert.equal(actualRun.signal!.aborted, false)
  assert.equal((await success('stop', working.id, 'for-now', '--preview')).scope, 'current-run')
  assert.equal(actualRun.signal!.aborted, false)
  await success('stop', working.id, 'for-now')
  assert.equal(actualRun.signal!.aborted, true)
  await owner.app!.runtime.idle()
  assert.equal((await success('show', working.id)).state, 'waiting')
  await success('end', working.id)
  assert.equal(closedFiles.at(-1), actualRun.sessionFile, 'End closes exactly the runtime-held transcript inside its fence')
  assert.equal((await success('show', working.id)).state, 'ended')
  await success('reopen', working.id)
  assert.equal((await success('show', working.id)).state, 'waiting')

  const wrongHome = join(directory, 'wrong-home')
  mkdirSync(join(wrongHome, 'client'), { recursive: true })
  writeFileSync(join(wrongHome, 'client', 'host.json'), JSON.stringify(address))
  assert.notEqual((await run(['rename', id, 'Wrong home'], wrongHome)).code, 0)
  drift = true
  assert.notEqual((await run(['rename', id, 'Stale seat'])).code, 0)
  assert.notEqual((await run(['compute'])).code, 0)
  visible = true; drift = false
  assert.equal((await success('show', id)).name, 'Public renamed')
  // The original exact version and binding are also exercised directly because the CLI deliberately never exposes them.
  approved = false; prompts = 0
  const args = { cwd: root, engine: { kind: 'pi', model: 'openai/gpt-5.4', effort: 'low' }, grant: 'none', title: 'Fixture' }
  const preview = await request('/agents/new/preview', args)
  assert.equal(preview.status, 'preview')
  assert.equal(prompts, 0)
  assert.deepEqual(await request('/agents/new', { ...args, version: preview.version }), { status: 'refused' })
  approved = true
  const result = await request('/agents/new', { ...args, version: preview.version })
  assert.equal(result.status, 'created')
  assert.equal(result.run, null)
  const lifecycleRequest = { v: 1, id: result.id, preview: true }
  const show = await request('/agents/lifecycle', { ...lifecycleRequest, action: 'show' })
  assert.equal(show.agent.state, 'waiting')
  assert.equal(show.agent.name, 'Fixture')
  for (const action of ['rename', 'end', 'reopen']) {
    const intent = { ...lifecycleRequest, action, ...(action === 'rename' ? { value: 'Renamed fixture' } : {}) }
    const prepared = await request('/agents/lifecycle', intent)
    assert.equal(prepared.ok, true, `${action}: ${JSON.stringify(prepared)}`)
    assert.equal((await request('/agents/lifecycle', { ...intent, preview: false, binding: prepared.binding })).ok, true, action)
    if (action === 'end') {
      const ended = await request('/agents/lifecycle', { ...lifecycleRequest, action: 'show' })
      assert.equal(ended.agent.state, 'ended')
    }
  }
  const shown = await request('/agents/lifecycle', { ...lifecycleRequest, action: 'show' })
  assert.equal(shown.agent.name, 'Renamed fixture')
  assert.equal(shown.agent.state, 'waiting')
  assert.equal(prompts, 5)

  const failClose = async () => { throw Error('Private cleanup detail') }
  const finish = hold(kept, closedFiles.at(-1)!, 'failed-close', failClose)
  const unableToClean = await run(['end', result.id])
  assert.notEqual(unableToClean.code, 0)
  assert.deepEqual(JSON.parse(unableToClean.stdout), { ok: false, error: { code: 'unconfirmed' }, persisted: { id: result.id, state: 'ended' } })
  assert.doesNotMatch(`${unableToClean.stdout}\n${unableToClean.stderr}`, /Private cleanup detail/)
  assert.equal((await success('show', result.id)).state, 'ended', 'persisted End must not be reported as a rollback')
  assert.notEqual((await run(['reopen', result.id])).code, 0, 'unconfirmed cleanup must fence reuse')
  finish()
  assert.ok(typeof actualRun.sessionFile === 'string')
  const finishWorking = hold(kept, actualRun.sessionFile, 'failed-human-close', failClose)
  const human = await run(['end', working.id], root, false)
  assert.notEqual(human.code, 0)
  assert.ok(human.stderr.includes(`${working.id} persisted as ended; process cleanup is unconfirmed`))
  assert.doesNotMatch(`${human.stdout}\n${human.stderr}`, /Private cleanup detail/)
  finishWorking()

  // Cached fake pairing only. Disable the application's actual pool tick before creating any fixture records.
  // Only a waiting grant is approved: no worker, model, remote receipt, or live source transfer is needed here.
  const app = owner.app as unknown as { tickPool: () => void }
  app.tickPool = () => {}
  const pool = join(dataRoot, 'runtime', 'pool'), project = join(directory, 'project')
  mkdirSync(pool, { recursive: true, mode: 0o700 }); mkdirSync(project)
  const writePool = (name: string, value: object) => writeFileSync(join(pool, name), JSON.stringify(value), { mode: 0o600 })
  writePool('coordinator.json', { id: randomUUID() })
  writePool('machines.json', { fixture: { name: 'fixture', workerId: randomUUID(), pairedAt: '2026-01-01T00:00:00.000Z', token: 'ac'.repeat(32), slots: 1, revokedAt: null, link: { kind: 'local', home: join(directory, 'not-a-worker') } } })
  writePool('contact.json', { fixture: { reachable: true, facts: { capabilities: ['durable-chat-v1'] } } })
  const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { env: { HOME: directory, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' }).trim()
  git('init', '-q'); git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty')
  const remote = ['new', '--folder', project, '--engine', 'pi', '--model', 'fixture/model', '--effort', 'low', '--machine', 'fixture', '--subagents', 'local', '--grant', 'project', '--wait']
  const beforeRemote = (await success('list', '--kind', 'durable')).length
  approved = false; prompts = 0
  const destinations = await success('compute')
  assert.equal(destinations.machines[0].name, 'fixture'); assert.equal(destinations.machines[0].exactPairing, true)
  const remotePreview = await success(...remote, '--preview')
  assert.equal(remotePreview.revision, git('rev-parse', 'HEAD'))
  assert.equal(remotePreview.machine, 'fixture'); assert.equal(remotePreview.subagents, 'local'); assert.equal(remotePreview.executionAvailable, true)
  assert.equal(prompts, 0)
  const denied = await run(remote)
  assert.notEqual(denied.code, 0); assert.match(denied.stderr, /refused/); assert.equal(prompts, 1)
  assert.equal((await success('list', '--kind', 'durable')).length, beforeRemote)
  approved = true
  const granted = await success(...remote)
  assert.equal(granted.run, null); assert.equal(prompts, 2)
  assert.equal((await success('show', granted.id)).state, 'waiting')
  assert.equal(existsSync(join(directory, 'not-a-worker')), false)
  assert.deepEqual((await success('compute')).jobs, [])

  // Model a replacement app in the same home after this native End commits but before its host cleanup.
  // The pool and transcript path are shared across apps. The old seat must never even look up the new holder.
  type CloseEnded = (file: string) => Promise<void>
  const oldApp = owner.app!
  const native = oldApp as unknown as { applyLifecycle(intent: LifecycleIntent, guard: () => void, close?: CloseEnded): Promise<object> }
  const apply = native.applyLifecycle.bind(native), successor = Object.create(oldApp) as typeof oldApp
  let observed: string | undefined, capturedFile: string | undefined, touched = 0, exit = () => {}
  const beforeClose = closedFiles.length
  native.applyLifecycle = (intent, guard, close) => apply(intent, guard, close && (async file => {
    capturedFile = file
    observed = seat.captureLifecycle()?.agents.find(row => row.id === id)?.state
    owner.app = successor
    exit = hold(kept, file, 'same-path-successor', async () => { touched++; exit() })
    try { await close(file) } finally { owner.app = oldApp }
  }))
  const replaced = await run(['end', id])
  assert.equal(observed, 'ended')
  assert.equal(capturedFile, closedFiles[0], 'the successor uses the identical original transcript path')
  assert.equal(touched, 0, 'the previous owner must not close the successor client')
  assert.equal(closedFiles.length, beforeClose, 'the pool is never asked to close the replacement')
  assert.notEqual(replaced.code, 0)
  assert.deepEqual(JSON.parse(replaced.stdout), { ok: false, error: { code: 'unconfirmed' }, persisted: { id, state: 'ended' } })
  exit()
})

// Keep the installed app and epoch unchanged. Only the startup directory is replaced after End commits.
test('agent HTTP admission and committed End cleanup refuse a same-path directory replacement', async t => {
  const dir = temporaryDirectory(t), root = join(dir, 'home'), alias = join(dir, 'alias'), id = 'durable:12345678'
  mkdirSync(root, { mode: 0o700 }); symlinkSync(root, alias)
  const operatorHome = new OperatorHome()
  operatorHome.pin(alias, root)
  const snapshot = { connection: 'connected', runs: [] }
  let ended = false, cleanupCalls = 0, reads = 0
  const app = { snapshot, runtime: { directory: root }, supportsLifecycle: () => true,
    lifecycleAgents() { reads++; return [{ id, kind: 'durable', name: 'Fixture', state: ended ? 'ended' : 'waiting', generation: 'one' }] },
    async applyLifecycle(_intent: LifecycleIntent, guard: () => void, close: (file: string) => Promise<void>) {
      guard(); ended = true
      renameSync(root, join(dir, 'admitted')); mkdirSync(root, { mode: 0o700 })
      writeFileSync(join(root, 'session'), 'Successor fixture')
      try { await close(join(root, 'session')) } catch {
        throw Object.assign(Error('Unconfirmed'), { code: 'END_CLEANUP_UNCONFIRMED', persisted: { id, state: 'ended' } })
      }
      return {}
    },
  }
  const owner = { snapshot, state: { state: 'live' }, captureExecution: () => ({ app, home: root, epoch: 'unchanged' }) } as unknown as Pick<HomeOwner, 'state' | 'snapshot' | 'captureExecution'>
  const options = { owner, root, dataRoot: root, operatorHome, home: () => realpathSync(alias), native: false,
    modelProblem: () => null, claudeMissing: async () => 'Unavailable', onEnd: async () => { cleanupCalls++ } }
  const seat = agentOperatorSeat(options, async () => true)
  const token = 'fixture-pin-token', serve = agentLifecycleHttp(token, seat.captureLifecycle, seat.lifecycle)
  const server = createServer((req, res) => { if (!serve(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => new Promise<void>(resolve => server.close(() => resolve())))
  const request = async (args: object) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/agents/lifecycle`, { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(root) },
      body: JSON.stringify({ v: 1, id, action: 'end', ...args }) })
    return { status: response.status, body: await response.json() }
  }
  const preview = await request({ preview: true })
  assert.equal(preview.status, 200, 'symlink alias to the original directory remains admitted')
  const applied = await request({ preview: false, binding: preview.body.binding })
  assert.equal(ended, true)
  assert.equal(cleanupCalls, 0, 'never consult the host-wide process pool at the reused path')
  assert.deepEqual(applied, { status: 503, body: { ok: false, error: { code: 'unconfirmed' }, persisted: { id, state: 'ended' } } })
  const after = reads
  assert.deepEqual(await request({ action: 'show', preview: true }), { status: 409, body: { ok: false, error: { code: 'stale' } } })
  assert.equal(seat.launch.capture(), null)
  assert.equal(reads, after, 'rejected before runtime inventory is read')
  assert.deepEqual(readdirSync(root), ['session']); assert.equal(readFileSync(join(root, 'session'), 'utf8'), 'Successor fixture')
})
