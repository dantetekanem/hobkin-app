import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { test } from 'node:test'
import type { LudicrousPhase, LudicrousState, LudicrousTierAgents } from '#shared/protocol/ludicrous.ts'
import { ludicrousOperationsHttp } from '../src/ludicrous-operations-http.ts'
import { LudicrousOperations, parseLudicrousOperation, type LudicrousOperationsConductor, type LudicrousOperationsSeat } from '../src/ludicrous-operations.ts'

const token = 'synthetic-credential'
const home = '/fixture/operator', root = '/fixture/migrated/data', folder = '/fixture/code'
const runId = 'run-one', slug = 'example', head = 'a'.repeat(40)
const remote = { name: 'studio', workerId: 'abcd1234-1111-4444-8888-123456789012', pairedAt: '2026-12-10T00:00:00.000Z', pairingId: 'b'.repeat(64) }
const privateData = 'SYNTHETIC-PRIVATE-COMMAND'
const plan = {
  areas: [{ id: 'foundation', name: 'Foundation', depends: [], summary: 'Base interfaces', checks: [privateData] }],
  questions: ['scope', 'storage'].map(id => ({ id, question: `Choose ${id}`, options: [{ id: 'small', label: 'Small', command: privateData }, { id: 'large', label: 'Large' }], pick: 'small', why: null })),
}
const state = (): LudicrousState => ({ machine: { picked: 30, perAgentMb: 100, spareMb: 4000, checks: 1, tiers: ([30, 50, 100] as LudicrousTierAgents[]).map(agents => ({ agents, needsMb: agents * 100, fits: agents === 30, line: 'Measured', risk: agents === 30 ? null : 'May swap' })) }, run: {
  id: runId, slug, name: 'Project', branch: 'ludicrous/example', idea: privateData, tier: 30, phase: 'plan-ready', step: 'settle', round: null, planned: true, compiling: null, waitingUntil: null, pr: null,
  lines: [privateData], running: 2, spawned: 4, tokens: 500, buildingMs: 8000, areas: [{ id: 'foundation', name: 'Foundation', depends: [], open: true, done: false, steps: { done: 1, total: 2 }, agents: 2, leader: true }], plan,
  history: [{ at: '2026-12-10T00:00:00.000Z', running: 2, spawned: 4 }],
} })
type Asked = Parameters<LudicrousOperationsConductor['previewControl']>[0]
type Display = Awaited<ReturnType<LudicrousOperationsConductor['previewControl']>>['display']
type Confirmation = (prompt: string, signal: AbortSignal) => Promise<boolean>
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }

/** No agents, files, timers, network workers or Git. The fixture invokes the real operator guard from inside its commit. */
function fixture(headless = false) {
  let now = 1, accepted = false, identity = 'first', phase: LudicrousPhase = 'plan-ready'
  let confirm: Confirmation = async () => accepted, queued = async () => {}, afterEffect = () => {}, replaceDisplay = (d: Display) => d
  const prompts: string[] = [], effects: string[] = [], asks: Asked[] = [], pins = new WeakMap<object, { asked: Asked; identity: string }>()
  const conductor: LudicrousOperationsConductor = {
    async previewControl(asked) {
      asks.push(asked)
      const pin = Object.freeze({ internal: privateData })
      pins.set(pin, { asked, identity })
      return { pin, display: replaceDisplay({ action: asked.action, slug, runId: asked.action === 'plan' ? null : runId, phase: asked.action === 'plan' ? null : phase, tier: 30,
        folder, branch: 'ludicrous/example', head, base: 'main', baseCommit: head, idea: asked.action === 'plan' ? asked.idea : '', approved: phase === 'building' || phase === 'stopped', hasRemote: true,
        plan: asked.action === 'go' || asked.action === 'resume' ? plan : null, workerMachine: 'machine' in asked && asked.machine || asked.action === 'resume' ? remote : null,
        answers: asked.action === 'go' ? asked.answers : asked.action === 'resume' ? { scope: 'large' } : {},
        bindings: Object.fromEntries(['max', 'high', 'mid', 'fast'].map(role => [role, { model: `fixture-${role}`, effort: 'high' }])),
      }) }
    },
    async commitControl(pin, guard) {
      await queued()
      guard()
      const record = pins.get(pin)
      assert(record)
      pins.delete(pin)
      if (record.identity !== identity) throw Object.assign(Error(privateData), { code: 'stale' })
      const action = record.asked.action
      effects.push(action)
      phase = action === 'plan' ? 'planning' : action === 'stop' ? (phase === 'building' ? 'compiling' : 'stopped') : 'building'
      afterEffect()
      return { slug, runId, phase }
    },
  }
  const seat: LudicrousOperationsSeat = { home, root, epoch: 'A', state: state(), conductor }
  let current: LudicrousOperationsSeat | null = seat
  const capture = () => current
  const operations = new LudicrousOperations({ capture, now: () => now, confirm: headless ? undefined : async (prompt, signal) => { prompts.push(prompt); return confirm(prompt, signal) } })
  async function run(path: string, body: object, signal = new AbortController().signal) {
    const request = parseLudicrousOperation(`/ludicrous/${path}`, body)
    assert(request)
    return operations.run(request, seat, signal)
  }
  async function preview(path: string, body: object) {
    const receipt = await run(path, body)
    assert(receipt.ok && 'ticket' in receipt && typeof receipt.ticket === 'string', JSON.stringify(receipt))
    assert(!JSON.stringify(receipt).includes(privateData))
    return receipt
  }
  return { run, preview, operations, capture, seat, prompts, effects, asks, allow: () => { accepted = true }, edit: () => { identity += '!' }, advance: () => { now += 120_001 }, epoch: () => { current = { ...seat, epoch: 'B' } },
    setPhase: (p: LudicrousPhase) => { phase = p }, onConfirm: (f: Confirmation) => { confirm = f }, onCommit: (f: () => Promise<void>) => { queued = f }, afterEffect: (f: () => void) => { afterEffect = f }, display: (f: (d: Display) => Display) => { replaceDisplay = f } }
}
const start = { project: slug, idea: 'A local fixture', tier: 30 }
const answers = { run: runId, answers: { scope: 'large' }, machine: remote.name }

test('preflight never starts a planner, plan never builds; explicit answers and omitted picks precede an independent Go', async () => {
  const f = fixture()
  const check = await f.preview('preflight', { ...start, machine: remote.name })
  assert.deepEqual(check.machine, remote); assert.equal(check.plan, null); assert.equal(check.advice?.tiers.length, 3)
  assert.equal(f.effects.length, 0); assert.equal(f.prompts.length, 0)
  assert.deepEqual(await f.run('plan/start', { project: slug, ticket: check.ticket }), { ok: false, code: 'cancelled' })
  f.allow()
  assert.deepEqual(await f.run('plan/start', { project: slug, ticket: check.ticket }), { ok: false, code: 'stale' })
  const fresh = await f.preview('preflight', start)
  assert.deepEqual(await f.run('plan/start', { project: slug, ticket: fresh.ticket }), { ok: true, home, action: 'plan', project: slug, run: runId, phase: 'planning' })
  assert.match(f.prompts.at(-1)!, /planning ONLY.*Five planners.*four rounds/s)
  assert.ok(f.prompts.at(-1)!.includes(folder)); assert.ok(f.prompts.at(-1)!.includes(head))
  f.setPhase('plan-ready') // scripted publication, no planner or model call
  const preview = await f.preview('answers', answers)
  assert.deepEqual(preview.selected, { scope: 'large' }); assert.deepEqual(preview.defaults, { storage: 'small' }); assert.deepEqual(preview.machine, remote)
  assert.deepEqual(f.effects, ['plan']); assert.equal(f.prompts.length, 2)
  const receipt = await f.run('go', { run: runId, ticket: preview.ticket })
  assert.deepEqual(receipt, { ok: true, home, action: 'go', project: slug, run: runId, phase: 'building' })
  const prompt = f.prompts.at(-1)!
  for (const phrase of ['Go: build', 'can push', 'does not merge', 'receive project source', 'scope:', '(selected)', 'storage:', '(planner default)', remote.pairingId, 'Base interfaces']) assert.ok(prompt.includes(phrase), phrase)
  assert(!prompt.includes(privateData)); assert.deepEqual(f.effects, ['plan', 'go'])
  assert.deepEqual(await f.run('go', { run: runId, ticket: preview.ticket }), { ok: false, code: 'stale' })
})

test('refuses wrong action/run, headless approval, stale ticket, cancelled owner and producer changes even after the prompt', async () => {
  const unavailable = fixture(true)
  const denied = await unavailable.preview('answers', answers)
  assert.deepEqual(await unavailable.run('go', { run: runId, ticket: denied.ticket }), { ok: false, code: 'unavailable' })
  for (const changed of ['wrong-action', 'wrong-run', 'expired', 'replaced-owner', 'owner-in-queue', 'pin-in-queue', 'disconnect', 'lost-receipt']) {
    const f = fixture(), c = new AbortController(), receipt = await f.preview('answers', answers)
    f.allow()
    if (changed === 'expired') f.advance()
    if (changed === 'replaced-owner') f.epoch()
    if (changed === 'owner-in-queue') f.onCommit(async () => { f.epoch() })
    if (changed === 'pin-in-queue') f.onCommit(async () => { f.edit() })
    if (changed === 'disconnect') f.onConfirm(async () => { c.abort(); return true })
    if (changed === 'lost-receipt') f.afterEffect(() => f.epoch())
    const result = await f.run(changed === 'wrong-action' ? 'stop' : 'go', { run: changed === 'wrong-run' ? 'other' : runId, ticket: receipt.ticket }, c.signal)
    assert.deepEqual(result, { ok: false, code: changed === 'disconnect' ? 'cancelled' : changed === 'lost-receipt' ? 'unconfirmed' : 'stale' }, changed)
    assert.deepEqual(f.effects, changed === 'lost-receipt' ? ['go'] : [], changed)
    assert.deepEqual(await f.run('go', { run: runId, ticket: receipt.ticket }), { ok: false, code: 'stale' })
  }
})

test('one waiting native dialog, no duplicate delivery or effect after an expired confirmation', async () => {
  const f = fixture(), shown = deferred(), decide = deferred()
  const first = await f.preview('answers', answers), second = await f.preview('answers', answers)
  f.onConfirm(async () => { shown.resolve(); await decide.promise; return true })
  const pending = f.run('go', { run: runId, ticket: first.ticket })
  await shown.promise
  assert.deepEqual(await f.run('go', { run: runId, ticket: first.ticket }), { ok: false, code: 'stale' })
  assert.deepEqual(await f.run('go', { run: runId, ticket: second.ticket }), { ok: false, code: 'busy' })
  f.advance(); decide.resolve()
  assert.deepEqual(await pending, { ok: false, code: 'stale' }); assert.deepEqual(f.effects, [])
})

test('rejects a silently changed worker, missing plan, unknown answer or a phase mismatch; Stop is not Resume', async () => {
  const f = fixture()
  for (const edit of [ (d: Display) => ({ ...d, workerMachine: null }), (d: Display) => ({ ...d, plan: null }), (d: Display) => ({ ...d, runId: 'other' }), (d: Display) => ({ ...d, answers: { scope: 'small' } }) ]) {
    f.display(edit); assert.deepEqual(await f.run('answers', answers), { ok: false, code: 'unavailable' })
  }
  f.display(d => d)
  assert.deepEqual(await f.run('answers', { ...answers, answers: { missing: 'small' } }), { ok: false, code: 'unavailable' })
  const stopBeforeGo = await f.preview('stop', { run: runId }); f.allow()
  assert.deepEqual(await f.run('stop', { run: runId, ticket: stopBeforeGo.ticket }), { ok: true, home, action: 'stop', project: slug, run: runId, phase: 'stopped' }); assert.match(f.prompts.at(-1)!, /without starting a compile/)
  f.setPhase('building')
  assert.deepEqual(await f.run('resume', { run: runId }), { ok: false, code: 'unavailable' })
  const stopBuild = await f.preview('stop', { run: runId })
  assert.deepEqual(await f.run('stop', { run: runId, ticket: stopBuild.ticket }), { ok: true, home, action: 'stop', project: slug, run: runId, phase: 'compiling' })
  assert.deepEqual(await f.run('stop', { run: runId }), { ok: false, code: 'unavailable' })
  f.setPhase('stopped')
  f.display(d => ({ ...d, plan: null })); assert.deepEqual(await f.run('resume', { run: runId }), { ok: false, code: 'unavailable' })
  f.display(d => d); const resume = await f.preview('resume', { run: runId })
  assert.deepEqual(resume.selected, { scope: 'large' }); assert.deepEqual(resume.machine, remote)
  assert.deepEqual(await f.run('resume', { run: runId, ticket: resume.ticket }), { ok: true, home, action: 'resume', project: slug, run: runId, phase: 'building' })
})

test('follow projects observed area, chart, packet and PR data only for the exact published run', async () => {
  const f = fixture(), run = f.seat.state!.run!
  Object.assign(run, { phase: 'compiling', compiling: 'stop', workerMachine: remote, packetWorkers: { queued: 0, running: 1, unknown: 2, credential: privateData }, pr: { url: 'https://github.com/example/demo/pull/4', draft: true, credential: privateData } })
  const result = await f.run('follow', { run: runId })
  assert(result.ok && 'activity' in result); assert.equal(result.activity?.areas[0]?.steps.done, 1); assert.deepEqual(result.activity?.history, run.history)
  assert.deepEqual(result.packetWorkers, { queued: 0, running: 1, unknown: 2 }); assert.deepEqual(result.pr, { url: 'https://github.com/example/demo/pull/4', draft: true }); assert(!JSON.stringify(result).includes(privateData))
  assert.deepEqual(await f.run('follow', { run: 'another' }), { ok: false, code: 'not-found' })
  run.pr!.url = 'https://github.com/owner/../pull/4'; assert.deepEqual(await f.run('follow', { run: runId }), { ok: false, code: 'unavailable' })
  f.seat.state = undefined; assert.deepEqual(await f.run('follow', { run: runId }), { ok: false, code: 'unavailable' }); assert.deepEqual(f.asks, []); assert.deepEqual(f.prompts, [])
})

test('operator routes require exact loopback authority, token, home/root and closed JSON; closing an effect request cancels it', async t => {
  const f = fixture(), route = ludicrousOperationsHttp(token, f.capture, f.operations)
  const server = createServer((req, res) => { if (!route(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const address = server.address(); assert(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}/ludicrous/`
  const auth = { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(root), 'content-type': 'application/json' }
  const request = async (path: string, body: object, headers: Record<string, string> = {}, method = 'POST') => {
    const res = await fetch(base + path, { method, headers: { ...auth, ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}), redirect: 'error' })
    const text = await res.text(); assert(!text.includes(token)); assert(!text.includes(privateData)); assert.equal(res.headers.get('cache-control'), 'no-store')
    return { status: res.status, body: JSON.parse(text) }
  }
  for (const [headers, status] of [[{ origin: 'https://example.invalid' }, 403], [{ host: 'example.invalid' }, 403], [{ authorization: 'Bearer wrong' }, 401], [{ 'x-hobkin-home': 'wrong' }, 409], [{ 'x-hobkin-data-root': 'wrong' }, 409], [{ 'content-type': 'text/plain' }, 415]] as const) assert.equal((await request('answers', answers, headers)).status, status)
  assert.equal((await request('answers', answers, {}, 'GET')).status, 405)
  for (const body of [{ ...start, approve: true }, { ...start, tier: 99 }, { ...start, idea: '\u202ebad' }, { ...start, idea: token }, { ...start, project: '../fixture' }]) assert.equal((await request('preflight', body)).status, 400)
  assert.equal((await request('preflight', { ...start, idea: 'x'.repeat(70_000) })).status, 413)
  assert.equal((await request('go', { run: runId, approved: true })).status, 400)
  assert.equal((await request('answers', { ...answers, answers: { constructor: 'large' } })).status, 400)
  assert.deepEqual(f.asks, []); assert.deepEqual(f.effects, [])
  const { status, body } = await request('answers', answers); assert.equal(status, 200); assert.equal(body.action, 'go')
  const shown = deferred(), closed = deferred()
  f.onConfirm((_prompt, signal) => new Promise(resolve => { shown.resolve(); signal.addEventListener('abort', () => { resolve(false); closed.resolve() }, { once: true }) }))
  const req = httpRequest(base + 'go', { method: 'POST', headers: auth }); req.once('error', () => {}); req.end(JSON.stringify({ run: runId, ticket: body.ticket }))
  await shown.promise; req.destroy(); await closed.promise
  assert.deepEqual(f.effects, []); assert.deepEqual((await request('go', { run: runId, ticket: body.ticket })).body, { ok: false, code: 'stale' })
})
