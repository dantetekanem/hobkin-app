import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { autoRouteHandler, type AutoSources, type RouteWorker } from '../src/auto-route.ts'
import { runCommand } from '../src/commands.ts'
import type { AutoLaunch, FirstIntent } from '#shared/protocol/auto.ts'

const worker = (name: string, free: number): RouteWorker => ({ name, workerId: randomUUID(), pairedAt: '2026-12-03T00:00:00.000Z', pairingId: '1'.repeat(64), endpointId: 'e'.repeat(64), projects: ['/code/Atlas'], free, ready: true, capabilities: ['workspace-chat-v1', 'test-chat-v1'] })
const project = { id: 'atlas', label: 'Atlas', path: '/code/Atlas' }
const intent: FirstIntent = { kind: 'work', tier: 'mid', projectIds: ['atlas'], scratch: false, testing: false }
function fixture(result: FirstIntent = intent) {
  const launched: AutoLaunch[] = []
  const state = { projects: [project], workers: [worker('alpha', 0), worker('beta', 1)], cached: ['alpha', 'beta'], head: 'a'.repeat(40), inputs: [] as string[], workerReads: 0 }
  const app = {
    findAutoTurn: async () => null,
    startAutoTurn: async (args: AutoLaunch) => { launched.push(args); return { id: 'cafe0001', run: 'first-turn' } },
  }
  const sources: AutoSources = {
    seat: () => ({ root: '/fixture', home: '/home/test', app }),
    projects: () => state.projects,
    workers: () => { state.workerReads++; return state.workers },
    head: () => state.head,
    existing: async (_root, { machine }) => state.cached.includes(machine.name) ? { name: 'approved-snapshot' } : null,
    classify: async ({ text, projects }) => { state.inputs.push(text); assert.ok(projects.every(p => !('path' in p))); return result },
  }
  const handler = autoRouteHandler(sources)
  const request = { requestId: randomUUID(), text: 'Read the Atlas project', allowExternal: true }
  return { state, sources, app, handler, request, launched }
}

test('first Send selects an existing copy, breaks ties by free slots, and starts the prompt once across retries', async () => {
  const { handler, request, state, launched } = fixture()
  const [a, b] = await Promise.all([handler(request), handler({ ...request })])
  assert.deepEqual(a, { kind: 'started', id: 'cafe0001', run: 'first-turn' })
  assert.deepEqual(b, a)
  assert.equal(state.inputs.length, 1)
  assert.equal(launched.length, 1)
  assert.equal(launched[0].machine?.name, 'beta')
  assert.equal(launched[0].workspace?.source, 'existing')
  assert.equal(launched[0].workspace?.name, 'approved-snapshot')
  assert.equal(launched[0].expectedRevision, state.head)
  assert.equal(launched[0].text, request.text)
  await assert.rejects(handler({ ...request, allowExternal: false }), /different|changed/)
})

test('an unchecked run does not read the pool; Fast answers directly without an external turn', async () => {
  const f = fixture({ kind: 'answer', text: 'Four.' })
  await f.handler({ ...f.request, text: 'What is two plus two?', allowExternal: false })
  assert.equal(f.state.workerReads, 0)
  assert.equal(f.launched.length, 1)
  assert.deepEqual(f.launched[0].engine, { kind: 'tier', tier: 'fast' })
  assert.equal(f.launched[0].answer, 'Four.')
  assert.equal(f.launched[0].machine, undefined)
})

test('standalone work stays empty even if the prompt also mentions another project', async () => {
  const f = fixture({ ...intent, projectIds: [], scratch: true })
  await f.handler({ ...f.request, text: 'Make a standalone scratchpad like Atlas without using its files' })
  assert.equal(f.launched[0].workspace?.source, 'empty')
  assert.equal(f.launched[0].cwd, '/home/test')
  assert.equal(f.launched[0].expectedRevision, undefined)
})

test('a retry never extends the original authorization to a replacement worker', async () => {
  const f = fixture()
  f.sources.classify = async () => { throw Error('Fast failed before returning a suggestion') }
  await assert.rejects(f.handler(f.request), /Fast failed/)
  f.state.workers = [worker('replacement', 1)]
  f.state.cached = ['replacement']
  f.sources.classify = async () => intent
  const next = await f.handler(f.request)
  assert.equal(next.kind, 'choose')
  assert.deepEqual(next.options.map(o => o.label), ['Run on This Mac instead'])
  assert.deepEqual(f.launched, [])
})

test('mentioning a project is not enough when Fast could not identify which checkout is needed', async () => {
  const f = fixture({ ...intent, projectIds: [] })
  const result = await f.handler({ ...f.request, text: 'Fix the project related to Atlas' })
  assert.equal(result.kind, 'choose')
  assert.match(result.question, /which project/i)
  assert.deepEqual(f.launched, [])
})

test('two projects with the same label need an explicit choice before any launch', async () => {
  const f = fixture()
  f.state.projects.push({ id: 'atlas-2', label: 'Atlas', path: '/different/Atlas' })
  const request = { ...f.request, allowExternal: false }
  const choice = await f.handler(request)
  assert.equal(choice.kind, 'choose')
  assert.equal(choice.options.length, 2)
  assert.notEqual(choice.options[0].label, choice.options[1].label)
  assert.equal(f.launched.length, 0)
  await f.handler({ ...request, selection: choice.options.find(o => o.label.includes('/different/Atlas'))!.id })
  assert.equal(f.launched[0].cwd, '/different/Atlas')
})

test('no remote copy exists: only the displayed commit and pairing can be approved for transfer', async () => {
  const f = fixture()
  f.state.cached = []
  const choice = await f.handler(f.request)
  assert.equal(choice.kind, 'choose')
  assert.equal(f.launched.length, 0)
  const copy = choice.options.find(o => o.label.includes('beta') && o.label.includes(f.state.head))!
  assert.ok(copy)
  await assert.rejects(f.handler({ ...f.request, selection: 'invalid' }), /choice|option/i)
  await f.handler({ ...f.request, selection: copy.id })
  assert.equal(f.launched[0].workspace?.source, 'project')
  assert.equal(f.launched[0].expectedRevision, f.state.head)
})

for (const changed of ['revision', 'grant', 'pairing'] as const) {
  test(`a changed ${changed} refuses an old copy approval without fallback`, async () => {
    const f = fixture()
    f.state.cached = []
    const choice = await f.handler(f.request)
    assert.equal(choice.kind, 'choose')
    const copy = choice.options.find(o => o.label.includes('beta'))!
    if (changed === 'revision') f.state.head = 'b'.repeat(40)
    if (changed === 'grant') f.state.workers[1].projects = []
    if (changed === 'pairing') f.state.workers[1].pairingId = '2'.repeat(64)
    await assert.rejects(f.handler({ ...f.request, selection: copy.id }), /changed|unavailable|no longer/i)
    assert.equal(f.launched.length, 0)
  })
}

test('a model recommendation cannot grant the build/test role or launch an unrelated local fallback', async () => {
  const f = fixture({ ...intent, testing: true })
  const choice = await f.handler(f.request)
  assert.equal(choice.kind, 'choose')
  const tests = choice.options.find(o => o.label.includes('beta') && /test/i.test(o.label))!
  assert.ok(tests)
  assert.equal(f.launched.length, 0)
  await f.handler({ ...f.request, selection: tests.id })
  assert.equal(f.launched[0].workspace?.testing, true)
  assert.equal(f.launched[0].workspace?.source, 'existing')
  assert.deepEqual(f.state.inputs, [f.request.text])
})

test('a Fast suggestion cannot silently use Max or substitute a hidden Pi model for a Claude-backed tier', async () => {
  const f = fixture({ ...intent, tier: 'max' })
  const request = { ...f.request, allowExternal: false }
  const question = await f.handler(request)
  assert.equal(question.kind, 'choose')
  assert.equal(f.launched.length, 0)
  f.sources.checkTier = tier => { if (tier === 'max') throw Error('This tier uses Claude Code; choose Manual.') }
  await assert.rejects(f.handler({ ...request, selection: question.options.find(o => o.label.includes('Max'))!.id }), /Manual/)
  assert.equal(f.launched.length, 0)
})

test('revocation during the Fast call cannot send the brief; pairing a replacement does not authorize it', async () => {
  const f = fixture()
  f.sources.classify = async () => { f.state.workers = [worker('beta', 1)]; return intent }
  const reply = await f.handler(f.request)
  assert.equal(reply.kind, 'choose')
  assert.deepEqual(reply.options.map(o => o.label), ['Run on This Mac instead'])
  assert.deepEqual(f.launched, [])
})

test('an expired approval cannot create a job on a reopened host; a previously admitted send finds its original chat', async () => {
  const f = fixture()
  f.state.cached = []
  const reply = await f.handler(f.request)
  assert.equal(reply.kind, 'choose')
  const reopened = autoRouteHandler(f.sources)
  await assert.rejects(reopened({ ...f.request, selection: reply.options[0].id }), /expired/)
  assert.equal(f.state.inputs.length, 1)
  const receipt = { id: '0badcafe', run: 'saved' }
  const recovered = autoRouteHandler({ ...f.sources, seat: () => ({ root: '/fixture', home: '/home/test', app: { ...f.app, findAutoTurn: async () => receipt } }) })
  // The owner identity must remain stable, as it does in the live host.
  const app = { ...f.app, findAutoTurn: async () => receipt }
  const find = autoRouteHandler({ ...f.sources, seat: () => ({ root: '/fixture', home: '/home/test', app }) })
  await assert.rejects(recovered(f.request), /reopened/)
  assert.deepEqual(await find({ ...f.request, selection: reply.options[0].id }), { kind: 'started', ...receipt })
  assert.equal(f.state.inputs.length, 1)
  assert.deepEqual(f.launched, [])
})

test('Auto is window-only and integrations cannot change the consent or learn the approval ids', async () => {
  const f = fixture()
  f.state.cached = []
  const handlers = { 'hobkin.auto': f.handler }
  const outcome = await runCommand(handlers, 'hobkin.auto', f.request, {
    from: 'window', before: async call => {
      assert.deepEqual(call.args, { allowExternal: true })
      Object.assign(call.args as object, { selection: 'copy', text: 'replace prompt', allowExternal: false })
      return null
    }, after: done => assert.deepEqual(done.outcome, { ok: true, value: null }),
  })
  assert.ok(outcome.ok)
  assert.deepEqual(f.state.inputs, [f.request.text])
  assert.equal(f.launched.length, 0)
  for (const from of [undefined, 'hobkin' as const]) {
    const hooks = from && { from, before: async () => null, after: () => {} }
    const refused = await runCommand(handlers, 'hobkin.auto', f.request, hooks)
    assert.equal(refused.ok, false)
  }
})

test('the command registry refuses client-supplied paths, tiers and grants', async () => {
  const f = fixture()
  const result = await runCommand({ 'hobkin.auto': f.handler }, 'hobkin.auto', { ...f.request, cwd: '/elsewhere', tier: 'max' })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'invalid-arguments')
  assert.equal(f.state.inputs.length, 0)
})
