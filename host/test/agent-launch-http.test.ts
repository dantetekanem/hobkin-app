import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { agentLaunchHttp, type AgentLaunchSeat } from '../src/agent-launch-http.ts'
import { temporaryDirectory } from './support.ts'

const token = 'fixture-api-token'
function http(seat: AgentLaunchSeat, observeResponse?: (response: ServerResponse) => void) {
  const handler = agentLaunchHttp(token, seat)
  return async (path: string, body: object | null, headers: Record<string, string> = {}) => {
    const binding = seat.capture()!
    const request = Object.assign(new EventEmitter(), { url: path, method: body ? 'POST' : 'GET', socket: { localPort: 4320, remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:4320', authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(binding.home), 'x-hobkin-data-root': encodeURIComponent(realpathSync(binding.dataRoot)), ...headers } })
    const response = new EventEmitter() as ServerResponse
    const result = new Promise<Record<string, unknown>>(resolve => {
      Object.assign(response, { writeHead: () => response, end: (value: string) => { resolve(JSON.parse(value)); return response } })
    })
    assert.equal(handler(request as unknown as IncomingMessage, response), true)
    observeResponse?.(response)
    if (body) { request.emit('data', Buffer.from(JSON.stringify(body))); request.emit('end') }
    return await result
  }
}

test('ordinary launch needs native consent and binds message, engine and home; receipt is exact', async t => {
  const root = temporaryDirectory(t)
  let epoch = 'one', approval = false, prompts = 0, starts = 0, drift = false
  const input = { cwd: root, engine: { kind: 'pi', model: 'test/model', effort: 'low' }, grant: 'none' }
  const seat: AgentLaunchSeat = {
    capture: () => ({ home: root, dataRoot: root, epoch }), pool: () => ({ machines: [], jobs: [] }), resolveEngine: engine => engine,
    confirm: async prompt => { prompts++; assert.match(prompt, /Create this exact ordinary agent/); if (drift) epoch = 'two'; return approval },
    start: args => { starts++; return { id: 'deadbeef', run: args.text ? 'hobkin:deadbeef:1' : null } },
  }
  const request = http(seat)
  const preview = await request('/agents/new/preview', input)
  assert.equal(preview.status, 'preview')
  assert.equal(prompts, 0)
  assert.equal(starts, 0)
  let action = { ...input, version: preview.version }
  assert.deepEqual(await request('/agents/new', { ...action, approved: true }), { status: 'invalid' })
  assert.deepEqual(await request('/agents/new', { ...action, text: 'do not send' }), { status: 'conflict' })
  assert.deepEqual(await request('/agents/new', action), { status: 'refused' })
  assert.equal(starts, 0)
  approval = true; drift = true
  assert.deepEqual(await request('/agents/new', action), { status: 'refused' })
  assert.equal(starts, 0)
  drift = false
  action = { ...input, version: (await request('/agents/new/preview', input)).version }
  assert.deepEqual(await request('/agents/new', action), { status: 'created', id: 'durable:deadbeef', run: null })
  const message = { ...input, text: 'First words staying within this fixture' }
  const sending = await request('/agents/new/preview', message)
  assert.equal(JSON.stringify(sending).includes(message.text), false)
  assert.deepEqual(await request('/agents/new', { ...message, version: sending.version }), { status: 'created', id: 'durable:deadbeef', run: 'hobkin:deadbeef:1' })
  assert.equal(starts, 2)
})

test('remote preview identifies exact pairing, project commit and grant; changed commit or worker refuses', async t => {
  const root = temporaryDirectory(t)
  const project = join(root, 'project'), dataRoot = join(root, 'data'), userHome = join(root, 'home')
  for (const path of [project, dataRoot, userHome]) mkdirSync(path)
  const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init'); writeFileSync(join(project, 'fixture.txt'), 'fixture'); git('add', '.'); git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'first')
  const target = { name: 'fixture', pairedAt: '2025-01-01T00:00:00.000Z', workerId: '12345678-1234-1234-1234-123456789abc', pairingId: 'f'.repeat(64) }
  let revoked = false, drift = false, starts = 0, confirms = 0, pin = 'a'.repeat(64)
  const request = http({
    userHome, canPinRemote: true, pinPlacement: () => pin, capture: () => ({ home: root, dataRoot, epoch: 'one' }),
    resolveEngine: engine => engine,
    pool: () => ({ machines: [{ ...target, eligible: !revoked, revoked, reachable: true, free: 1, occupied: 0, slots: 1, capabilities: ['test-chat-v1', 'owned-subagent-v1', 'workspace-chat-v1'] }], jobs: [] }),
    confirm: async () => { confirms++; if (drift) git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'second'); return true },
    start: () => { starts++; return { id: 'deadbeef', run: null } },
  })
  const input = { cwd: project, engine: { kind: 'pi', model: 'test/model', effort: 'low' }, grant: 'project', machine: target, workspace: { name: 'fixture', source: 'project', testing: true } }
  assert.equal((await request('/agents/compute', null)).status, 'available')
  assert.deepEqual(await request('/agents/new/preview', { ...input, grant: 'none' }), { status: 'invalid' })
  const preview = await request('/agents/new/preview', input)
  assert.equal(preview.status, 'preview')
  assert.equal((preview.plan as Record<string, unknown>).revision, git('rev-parse', 'HEAD'))
  assert.equal((preview.plan as Record<string, unknown>).project, realpathSync(project))
  assert.equal(starts, 0)
  assert.equal(confirms, 0)
  assert.equal(JSON.stringify(preview).includes(pin), false)
  pin = 'b'.repeat(64)
  assert.deepEqual(await request('/agents/new', { ...input, version: preview.version }), { status: 'conflict' })
  pin = 'a'.repeat(64)
  revoked = true
  assert.deepEqual(await request('/agents/new', { ...input, version: preview.version }), { status: 'refused' })
  revoked = false; drift = true
  assert.deepEqual(await request('/agents/new', { ...input, version: preview.version }), { status: 'conflict' })
  assert.equal(starts, 0)
  assert.equal(confirms, 1)
  // Empty workspace has no checkout transfer and cannot smuggle a seeded source without explicit grant.
  const empty = { ...input, cwd: '~', grant: 'none', workspace: { name: 'fixture', source: 'empty', testing: false } }
  assert.equal((await request('/agents/new/preview', empty)).status, 'preview')
})

test('compute reports only public cached facts; unguarded worker action remains preview-only', async t => {
  const root = temporaryDirectory(t)
  const userHome = join(root, 'user'), dataRoot = join(root, 'data')
  mkdirSync(userHome); mkdirSync(dataRoot)
  const target = { name: 'fixture', pairedAt: '2025-01-01T00:00:00.000Z', workerId: '12345678-1234-1234-1234-123456789abc', pairingId: 'f'.repeat(64) }
  writeFileSync(join(dataRoot, 'ui-settings.json'), JSON.stringify({ lastCompute: [{ project: join(root, 'private-project'), form: 'chat', machine: target, workspace: { name: 'remembered', source: 'project', testing: true } }] }))
  let starts = 0, confirmations = 0
  const request = http({ userHome, capture: () => ({ home: root, dataRoot, epoch: 'one' }), resolveEngine: engine => engine,
    pool: () => ({ machines: [{ ...target, eligible: true, revoked: false, reachable: true, free: 1, occupied: 0, slots: 1, capabilities: ['workspace-chat-v1'], endpoint: 'private-endpoint' }], jobs: [{ id: 'private-id', title: 'private-title', state: 'queued', pin: 'private-pin', machine: 'fixture', contactLost: false, cancelPending: false }] }),
    confirm: async () => { confirmations++; return true }, start: () => { starts++; return { id: 'deadbeef', run: null } },
  })
  const available = await request('/agents/compute', null)
  assert.equal(available.status, 'available')
  assert.equal(JSON.stringify(available).includes('private-'), false)
  assert.deepEqual(available.defaults, [{ scope: 'project', machine: target, subagents: null, workspace: { name: 'remembered', source: 'project', testing: false } }])
  const input = { cwd: '~', engine: { kind: 'pi', model: 'test/model', effort: 'low' }, grant: 'none', machine: target, workspace: { name: 'fixture', source: 'empty', testing: false } }
  const preview = await request('/agents/new/preview', input)
  assert.equal(preview.status, 'preview')
  assert.equal(preview.executionAvailable, false)
  assert.deepEqual(await request('/agents/new', { ...input, version: preview.version }), { status: 'refused' })
  assert.equal(starts, 0)
  assert.equal(confirmations, 0)
})

test('headless refuses actual; an exception after launch dispatch is indeterminate', async t => {
  const root = temporaryDirectory(t)
  let starts = 0
  const seat: AgentLaunchSeat = { capture: () => ({ home: root, dataRoot: root, epoch: 'one' }), pool: () => ({ machines: [], jobs: [] }), resolveEngine: () => ({ kind: 'pi', model: 'test/model', effort: 'low' }), start: () => { starts++; throw Error('receipt lost') } }
  const input = { cwd: root, engine: { kind: 'tier', tier: 'fast' }, grant: 'none' }
  let request = http(seat)
  const preview = await request('/agents/new/preview', input)
  assert.deepEqual(await request('/agents/new', { ...input, version: preview.version }), { status: 'refused' })
  assert.equal(starts, 0)
  request = http({ ...seat, confirm: async () => true })
  assert.deepEqual(await request('/agents/new', { ...input, version: preview.version }), { status: 'indeterminate' })
  assert.equal(starts, 1)
})

test('disconnect crosses the private approval boundary and precommit refusal differs from uncertain dispatch', async t => {
  const root = temporaryDirectory(t)
  let close: () => unknown, committed = 0, alreadyCommitted = false, approvedSignal: AbortSignal | undefined
  const request = http({
    capture: () => ({ home: root, dataRoot: root, epoch: 'one' }), pool: () => ({ machines: [], jobs: [] }), resolveEngine: engine => engine,
    confirm: async (_prompt, signal) => { approvedSignal = signal; return true },
    start: async (_args, _binding, _plan, _pin, signal) => {
      assert.equal(signal, approvedSignal)
      assert.equal(signal.aborted, false)
      if (alreadyCommitted) committed++
      await Promise.resolve()
      // The fake response still captures the reply; the close event models the real client disconnect.
      close()
      assert.equal(signal.aborted, true)
      if (!alreadyCommitted) throw Object.assign(Error('No admission'), { code: 'LAUNCH_REFUSED' })
      return { id: 'deadbeef', run: null }
    },
  }, response => { close = () => response.emit('close') })
  const input = { cwd: root, engine: { kind: 'pi', model: 'test/model', effort: 'low' }, grant: 'none' }
  const { version } = await request('/agents/new/preview', input)
  assert.deepEqual(await request('/agents/new', { ...input, version }), { status: 'conflict' })
  assert.equal(committed, 0)
  alreadyCommitted = true
  assert.deepEqual(await request('/agents/new', { ...input, version }), { status: 'indeterminate' })
  assert.equal(committed, 1)
})

test('launch refusal surfaces confirmation-timed-out and confirmation-unavailable reasons clearly', async t => {
  const root = temporaryDirectory(t)
  const input = { cwd: root, engine: { kind: 'antigravity' as const }, grant: 'none' as const }
  const makeRequest = (confirm: AgentLaunchSeat['confirm'], confirmTimeoutMs = 60_000) => {
    const handler = agentLaunchHttp(token, {
      capture: () => ({ home: root, dataRoot: root, epoch: 'one' }),
      pool: () => ({ machines: [], jobs: [] }),
      resolveEngine: engine => engine,
      confirm,
      start: () => ({ id: 'deadbeef', run: null }),
    }, 2000, confirmTimeoutMs)
    return async (path: string, body: object) => {
      const req = Object.assign(new EventEmitter(), {
        url: path,
        method: 'POST',
        socket: { localPort: 4320, remoteAddress: '127.0.0.1' },
        headers: {
          host: '127.0.0.1:4320',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-hobkin-home': encodeURIComponent(root),
          'x-hobkin-data-root': encodeURIComponent(realpathSync(root)),
        },
      })
      const res = new EventEmitter() as ServerResponse
      const result = new Promise<Record<string, unknown>>(resolve => {
        Object.assign(res, { writeHead: () => res, end: (value: string) => { resolve(JSON.parse(value)); return res } })
      })
      handler(req as unknown as IncomingMessage, res)
      req.emit('data', Buffer.from(JSON.stringify(body)))
      req.emit('end')
      return await result
    }
  }

  const timedOutReq = makeRequest((_prompt, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve(false), { once: true })
  }), 25)
  const preview1 = await timedOutReq('/agents/new/preview', input)
  assert.deepEqual(await timedOutReq('/agents/new', { ...input, version: preview1.version }), { status: 'refused', reason: 'confirmation-timed-out' })

  const unavailableReq = makeRequest(async () => { throw Error('No single Hobkin window available.') })
  const preview2 = await unavailableReq('/agents/new/preview', input)
  assert.deepEqual(await unavailableReq('/agents/new', { ...input, version: preview2.version }), { status: 'refused', reason: 'confirmation-unavailable' })
})
