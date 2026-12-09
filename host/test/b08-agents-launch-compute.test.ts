import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { agentLaunchHttp, type AgentLaunchSeat } from '../src/agent-launch-http.ts'
import { temporaryDirectory } from './support.ts'

const launchPlacementMod = await import('../../packages/hobkin/src/cli/pool/launch-placement.mjs' as string) as {
  checkLaunchPlacement: (...args: unknown[]) => void
  launchPlacementPin: (root: string, target: unknown) => string | null
  launchProjectSource: (root: string, home: string, cwd: string) => { project: string; revision: string; relativeCwd: string }
}
const machinesMod = await import('../../packages/hobkin/src/cli/pool/machines.mjs' as string) as {
  poolMachines: (root: string) => Record<string, { pairingId: string }>
  writeContact: (root: string, contact: Record<string, unknown>) => void
}
const profileWireMod = await import('../../packages/hobkin/src/cli/pool/profile-wire.mjs' as string) as {
  fingerprint: (v: unknown) => string
  projectIdentity: (hash: string, project: string) => string
}
const protocolMod = await import('../../packages/hobkin/src/cli/pool/protocol.mjs' as string) as {
  CHAT: string; CHILD: string; TEST_CHAT: string; WORKSPACE_CHAT: string; tokenHash: (token: string) => string
}
const placementMod = await import('../../packages/hobkin/src/cli/pool/placement.mjs' as string) as {
  emptyScope: (thread: string) => string
}
const { checkLaunchPlacement, launchPlacementPin, launchProjectSource } = launchPlacementMod
const { poolMachines, writeContact } = machinesMod
const { fingerprint, projectIdentity } = profileWireMod
const { CHAT, CHILD, TEST_CHAT, WORKSPACE_CHAT, tokenHash } = protocolMod
const { emptyScope } = placementMod

const token = 'fixture-b08-token'

function http(seat: AgentLaunchSeat) {
  const handler = agentLaunchHttp(token, seat)
  return async (path: string, body: object | null) => {
    const binding = seat.capture()!
    const request = Object.assign(new EventEmitter(), {
      url: path,
      method: body ? 'POST' : 'GET',
      socket: { localPort: 4321, remoteAddress: '127.0.0.1' },
      headers: {
        host: '127.0.0.1:4321',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-hobkin-home': encodeURIComponent(binding.home),
        'x-hobkin-data-root': encodeURIComponent(realpathSync(binding.dataRoot)),
      },
    })
    const response = new EventEmitter() as ServerResponse
    const result = new Promise<Record<string, unknown>>(resolve => {
      Object.assign(response, { writeHead: () => response, end: (value: string) => { resolve(JSON.parse(value)); return response } })
    })
    assert.equal(handler(request as unknown as IncomingMessage, response), true)
    if (body) { request.emit('data', Buffer.from(JSON.stringify(body))); request.emit('end') }
    return await result
  }
}

test('B08b AG-02: supports Pi, tier, eligible Claude Code and Antigravity; refuses unavailable engine without fallback; separates wait vs first-message', async t => {
  const root = temporaryDirectory(t)
  let claudeReady = true, agyReady = true
  const launches: Array<{ kind: string; text?: string }> = []
  const seat: AgentLaunchSeat = {
    capture: () => ({ home: root, dataRoot: root, epoch: 'e1' }),
    pool: () => ({ machines: [], jobs: [] }),
    resolveEngine: engine => {
      if (engine.kind === 'tier') return { kind: 'pi', model: 'openai/gpt-5.4', effort: 'medium' }
      if (engine.kind === 'claude') return claudeReady ? engine : null
      if (engine.kind === 'antigravity') return agyReady ? engine : null
      return engine
    },
    confirm: async () => true,
    start: args => {
      launches.push({ kind: args.engine.kind, text: args.text })
      const id = `0000000${launches.length}`.slice(-8)
      return { id, run: args.text ? `hobkin:${id}:1` : null }
    },
  }
  const request = http(seat)

  // Tier create-and-wait
  const tierInput = { cwd: root, engine: { kind: 'tier', tier: 'mid' }, grant: 'none' }
  const tierPreview = await request('/agents/new/preview', tierInput)
  assert.equal(tierPreview.status, 'preview')
  assert.deepEqual(await request('/agents/new', { ...tierInput, version: tierPreview.version }), { status: 'created', id: 'durable:00000001', run: null })

  // Eligible Claude Code create-and-send
  const claudeInput = { cwd: root, engine: { kind: 'claude', model: 'sonnet', effort: 'medium' }, grant: 'none', text: 'First Claude turn' }
  const claudePreview = await request('/agents/new/preview', claudeInput)
  assert.equal(claudePreview.status, 'preview')
  assert.deepEqual(await request('/agents/new', { ...claudeInput, version: claudePreview.version }), { status: 'created', id: 'durable:00000002', run: 'hobkin:00000002:1' })

  // Eligible Antigravity create-and-wait
  const agyInput = { cwd: root, engine: { kind: 'antigravity', model: 'default', effort: 'default' }, grant: 'none' }
  const agyPreview = await request('/agents/new/preview', agyInput)
  assert.equal(agyPreview.status, 'preview')
  assert.deepEqual(await request('/agents/new', { ...agyInput, version: agyPreview.version }), { status: 'created', id: 'durable:00000003', run: null })

  // Unavailable Claude Code or Antigravity refuses cleanly with ZERO silent fallback to Pi
  const beforeCount = launches.length
  claudeReady = false
  assert.equal((await request('/agents/new/preview', claudeInput)).status, 'refused')
  agyReady = false
  assert.equal((await request('/agents/new/preview', agyInput)).status, 'refused')
  assert.equal(launches.length, beforeCount)
})

test('B08c AG-03: matches local, remote workspace (project/empty, testing yes/no) and remote subagent grants through checkLaunchPlacement before first fake transfer', async t => {
  const root = temporaryDirectory(t)
  const dataRoot = join(root, 'data'), userHome = join(root, 'home'), project = join(root, 'repo')
  for (const dir of [dataRoot, userHome, project]) mkdirSync(dir, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init')
  writeFileSync(join(project, 'app.ts'), 'export const ok = true\n')
  git('add', '.')
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'init')

  const coordinator = randomUUID()
  const workerId = randomUUID()
  const workerToken = 'secret-fixture-worker-token'
  const link = { transport: 'ssh', host: 'worker.local', user: 'dev', port: 22 }
  const poolDir = join(dataRoot, 'runtime', 'pool')
  mkdirSync(poolDir, { recursive: true })
  writeFileSync(join(poolDir, 'coordinator.json'), JSON.stringify({ id: coordinator, createdAt: '2026-01-01T00:00:00.000Z' }))
  writeFileSync(join(poolDir, 'machines.json'), JSON.stringify({
    box: {
      name: 'box',
      workerId,
      pairedAt: '2026-01-01T00:00:00.000Z',
      token: workerToken,
      link,
      slots: 2,
    },
  }))
  writeContact(dataRoot, {
    box: { reachable: true, at: '2026-01-01T00:00:00.000Z', facts: { capabilities: [CHAT, WORKSPACE_CHAT, TEST_CHAT, CHILD] } },
  })
  const pairingId = poolMachines(dataRoot).box!.pairingId

  const target = { name: 'box', workerId, pairedAt: '2026-01-01T00:00:00.000Z', pairingId }
  const endpointId = fingerprint(link)
  const pin = launchPlacementPin(dataRoot, target)
  assert.ok(pin, 'expected sealed placement pin for paired machine')
  const source = launchProjectSource(dataRoot, userHome, project)
  const binding = { harness: 'pi', model: 'openai/gpt-5.4', effort: 'medium' }
  const engine = { kind: 'pi' as const, model: 'openai/gpt-5.4', effort: 'medium' }

  // 1. Remote project workspace with testing=true matches grant through first fake transfer
  const transfers: string[] = []
  const projectPlan = {
    cwd: realpathSync(project), title: undefined, firstMessage: 'wait' as const, engine,
    machine: target, subagentMachine: null, workspace: { name: 'ws-one', source: 'project' as const, testing: true },
    grant: 'project' as const, project: source.project, revision: source.revision,
  }
  const projectCompute = {
    coordinator, binding,
    machine: { ...target, endpointId, projectId: projectIdentity(tokenHash(workerToken), source.project) },
    subagentMachine: null,
    workspace: { name: 'ws-one', source: 'project' as const, testing: true },
    ...source,
  }
  checkLaunchPlacement(dataRoot, realpathSync(userHome), { cwd: project, engine, machine: target, subagentMachine: null, workspace: projectPlan.workspace }, projectCompute, binding, { plan: projectPlan, assertCurrent: () => undefined, placementPin: pin })
  transfers.push(`workspace:${source.revision}`)

  // Mutating testing flag, source, or revision at dispatch must refuse before transfer
  assert.throws(() => checkLaunchPlacement(dataRoot, realpathSync(userHome), { cwd: project, engine, machine: target, subagentMachine: null, workspace: { name: 'ws-one', source: 'project', testing: false } }, projectCompute, binding, { plan: projectPlan, assertCurrent: () => undefined, placementPin: pin }))
  assert.throws(() => checkLaunchPlacement(dataRoot, realpathSync(userHome), { cwd: project, engine, machine: target, subagentMachine: null, workspace: projectPlan.workspace }, { ...projectCompute, revision: '0'.repeat(40) }, binding, { plan: projectPlan, assertCurrent: () => undefined, placementPin: pin }))
  assert.throws(() => checkLaunchPlacement(dataRoot, realpathSync(userHome), { cwd: project, engine, machine: target, subagentMachine: null, workspace: projectPlan.workspace }, projectCompute, binding, { plan: projectPlan, assertCurrent: () => undefined, placementPin: '0'.repeat(64) }))

  // 2. Remote empty workspace requires home cwd + grant 'none' + null revision
  const thread = randomUUID()
  const emptyPlan = {
    cwd: realpathSync(userHome), title: undefined, firstMessage: 'wait' as const, engine,
    machine: target, subagentMachine: null, workspace: { name: 'ws-empty', source: 'empty' as const, testing: false },
    grant: 'none' as const, project: undefined, revision: undefined,
  }
  const emptyCompute = {
    coordinator, binding, thread,
    machine: { ...target, endpointId, projectId: projectIdentity(tokenHash(workerToken), emptyScope(thread)) },
    subagentMachine: null,
    workspace: { name: 'ws-empty', source: 'empty' as const, testing: false },
    project: emptyScope(thread), revision: null, relativeCwd: '.',
  }
  checkLaunchPlacement(dataRoot, realpathSync(userHome), { cwd: userHome, engine, machine: target, subagentMachine: null, workspace: emptyPlan.workspace }, emptyCompute, binding, { plan: emptyPlan, assertCurrent: () => undefined, placementPin: pin })
  transfers.push(`empty:${thread}`)

  // 3. Remote subagents grant requires project source + no main machine workspace
  const subagentPlan = {
    cwd: realpathSync(project), title: undefined, firstMessage: 'wait' as const, engine,
    machine: null, subagentMachine: target, workspace: undefined,
    grant: 'project' as const, project: source.project, revision: source.revision,
  }
  const subagentCompute = {
    coordinator, binding,
    machine: null,
    subagentMachine: { ...target, endpointId },
    workspace: undefined,
    ...source,
  }
  checkLaunchPlacement(dataRoot, realpathSync(userHome), { cwd: project, engine, machine: null, subagentMachine: target, workspace: undefined }, subagentCompute, binding, { plan: subagentPlan, assertCurrent: () => undefined, placementPin: pin })
  transfers.push(`subagents:${source.revision}`)

  assert.equal(transfers.length, 3)
})
