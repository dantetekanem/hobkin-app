import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Type } from 'typebox'
import { isCommand, isScreen } from '#shared/commands/registry.ts'
import { IntegrationHost, type IntegrationModule } from '../src/integration-host.ts'

const command = (runs: 'host' | 'view') => ({ description: 'Fixture', args: Type.Object({}), runs })
const screen = (id: string) => ({ id, label: id, line: '', keywords: [] })
const drop = (id: string, host: IntegrationModule['host']): IntegrationModule => ({
  folder: id, manifest: { id, name: id, line: 'Fixture', commands: { [`${id}.probe`]: command('host') }, screens: [screen(`${id}-page`)] }, host,
})

/** Only injected modules and a disposable pause store; no app, desktop, network, or reviewed launch setting. */
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-adapter-'))
  let owner: IntegrationHost | undefined
  t.after(() => { owner?.close(); rmSync(root, { recursive: true, force: true }) })
  const directory = join(root, 'client', 'paused-integrations')
  const pause = (id: string) => {
    mkdirSync(directory, { recursive: true })
    const marker = join(directory, id)
    writeFileSync(marker, 'original marker') // Only presence matters, but a replacement is detectable.
    return marker
  }
  const load = async (integrations: IntegrationModule[] | string, changed = () => {}) => {
    owner = await IntegrationHost.load({
      integrations, live: false, changed, connected: () => true, dataRoot: () => root,
      hobkin: () => { throw Error('This fixture has no application.') }, snapshotWork: () => undefined,
    })
    return owner
  }
  return { root, pause, load }
}

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

test('inventory projects only admitted declarations and this part’s current dispatch entries', async t => {
  const { root, pause, load } = fixture(t)
  const a = 'adapter-active', b = 'adapter-external'
  const handled = `${a}.handled`, missing = `${a}.missing`, view = `${a}.view`
  const marker = pause(b)
  let builds = 0, calls = 0, reads = 0
  const unused = () => { calls++; throw Error('Inventory must not call a contribution.') }
  const active = drop(a, () => ({ handlers: { [++builds === 1 ? handled : missing]: unused }, state: unused }))
  const definition = command('host')
  active.manifest = { ...active.manifest, screens: [screen(`${a}-one`), screen(`${a}-two`)], commands: {
    get [handled]() { reads++; return definition }, [missing]: command('host'), [view]: command('view'),
  } }
  const external = drop(b, unused)
  external.external = true // No window or screen; provenance does not depend on either.
  external.manifest = { ...external.manifest, screens: [] }
  external.workflows = join(root, 'workflows')
  mkdirSync(external.workflows)
  const owner = await load([external, active, { ...drop('adapter-refused', unused), folder: 'wrong-folder' }])
  const admissionReads = reads
  const expected = [
    { id: a, paused: false, external: false, declaredScreens: [`${a}-one`, `${a}-two`], commands: [
      { id: handled, runs: 'host', available: true }, { id: missing, runs: 'host', available: false }, { id: view, runs: 'view', available: null },
    ], workflowFolder: false },
    { id: b, paused: true, external: true, declaredScreens: [], commands: [{ id: `${b}.probe`, runs: 'host', available: false }], workflowFolder: true },
  ]
  const rows = owner.inventoryDetails()
  assert.deepEqual(rows, expected)
  rows[0].declaredScreens.pop()
  rows[0].commands[0].available = false
  assert.deepEqual(owner.inventoryDetails(), expected, 'callers cannot change the admitted projection')
  assert.equal(reads, admissionReads, 'inspection must not call even a getter on a module’s declarations')
  assert.ok(isCommand(missing), 'a registered definition is not necessarily a host handler')
  assert.equal(isCommand(`${b}.probe`), false)
  assert.equal(readFileSync(marker, 'utf8'), 'original marker')
  assert.equal(builds, 1)
  rmSync(marker) // Inactive without a saved pause is not the same state as paused.
  assert.equal(owner.inventoryDetails()[1].paused, false)
  assert.equal(owner.inventoryDetails()[1].commands[0].available, false)
  assert.deepEqual(owner.ids(), [a])
  await owner.setRunning(a, false)
  assert.equal(owner.inventoryDetails()[0].paused, true)
  assert.deepEqual(owner.inventoryDetails()[0].commands.map(row => row.available), [false, false, false])
  await owner.setRunning(a, true)
  assert.equal(owner.inventoryDetails()[0].paused, false)
  assert.deepEqual(owner.inventoryDetails()[0].commands.map(row => row.available), [false, true, null])
  assert.equal(builds, 2)
  assert.equal(calls, 0)
})

test('a guard that expires in the transition queue prevents a resume, a pause and a no-op', async t => {
  const { load, pause } = fixture(t)
  const slow = 'adapter-blocking', target = 'adapter-queued'
  const slowMarker = pause(slow), targetMarker = pause(target)
  const entered = gate(), finish = gate()
  let fresh = true, targetBuilds = 0, closes = 0, publishes = 0
  const owner = await load([
    drop(slow, async () => { entered.release(); await finish.wait; return { close: () => { closes++ } } }),
    drop(target, () => { targetBuilds++; return {} }),
  ], () => { publishes++ })
  const blocker = owner.setRunning(slow, true)
  await entered.wait
  const guard = () => { if (!fresh) throw Error('consent is stale') }
  const queued = [owner.setRunning(target, true, guard), owner.setRunning(slow, false, guard), owner.setRunning(slow, true, guard)]
  fresh = false
  finish.release()
  await blocker
  for (const attempt of queued) await assert.rejects(attempt, /consent is stale/)
  assert.deepEqual(owner.ids(), [slow])
  assert.equal(targetBuilds, 0)
  assert.equal(closes, 0)
  assert.equal(publishes, 1, 'only the independently authorized blocker published')
  assert.equal(existsSync(slowMarker), false)
  assert.equal(readFileSync(targetMarker, 'utf8'), 'original marker')
})

test('an admitted folder stays unimported on inspection; stale consent during import never enters its factory', async t => {
  const { root, load, pause } = fixture(t)
  const id = 'adapter-import', marker = pause(id)
  const drops = join(root, 'drops'), folder = join(drops, id)
  const expired = join(root, 'expired'), built = join(root, 'built')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'integration.ts'), `export default ${JSON.stringify(drop(id, undefined).manifest)}`)
  writeFileSync(join(folder, 'host.ts'), `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(expired)}, '')\nexport default () => { writeFileSync(${JSON.stringify(built)}, ''); return {} }`)
  let publishes = 0
  const owner = await load(drops, () => { publishes++ })
  assert.deepEqual(owner.inventoryDetails().map(row => [row.id, row.paused, row.external]), [[id, true, false]])
  assert.equal(existsSync(expired), false)
  await assert.rejects(owner.setRunning(id, true, () => { if (existsSync(expired)) throw Error('consent is stale') }), /consent is stale/)
  assert.equal(existsSync(expired), true)
  assert.equal(existsSync(built), false)
  assert.equal(isCommand(`${id}.probe`), false)
  assert.equal(readFileSync(marker, 'utf8'), 'original marker')
  assert.equal(publishes, 0)
})

test('guarded changes publish with the authorized commit, not in a later owner after activation or teardown', async t => {
  const { load, pause } = fixture(t)
  const id = 'adapter-publication'
  pause(id)
  let epoch = 1, starting = false
  const closing = gate(), finish = gate(), published: number[] = []
  t.after(finish.release)
  const module = drop(id, () => ({ start: () => { starting = true }, close: () => { closing.release(); return finish.wait } }))
  const definition = command('host')
  // Registration is synchronous. Schedule a new owner in the first microtask after the resume commits.
  module.manifest = { ...module.manifest, commands: { get [`${id}.probe`]() {
    if (starting) { starting = false; queueMicrotask(() => { epoch++ }) }
    return definition
  } } }
  const owner = await load([module], () => { published.push(epoch) })
  owner.start()
  const current = (expected: number) => () => { if (epoch !== expected) throw Error('consent is stale') }
  await owner.setRunning(id, true, current(1))
  assert.equal(epoch, 2)
  const stop = owner.setRunning(id, false, current(2))
  await closing.wait
  epoch++
  finish.release()
  await stop
  assert.deepEqual(published, [1, 2], 'each committed change published only in the owner that authorized it')
})

for (const phase of ['factory', 'start'] as const) {
  test(`a guard that expires during ${phase} cleans up without registering, saving or publishing`, async t => {
    const { load, pause } = fixture(t)
    const id = `adapter-stale-${phase}`
    const marker = pause(id)
    const entered = gate(), finish = gate()
    let fresh = true, starts = 0, closes = 0, publishes = 0
    let connected = () => true
    const owner = await load([drop(id, async context => {
      connected = context.connected
      if (phase === 'factory') { entered.release(); await finish.wait }
      return {
        start: async () => { starts++; if (phase === 'start') { entered.release(); await finish.wait } },
        close: () => { closes++; context.changed() },
      }
    })], () => { publishes++ })
    owner.start()
    const guard = () => { if (!fresh) throw Error('consent is stale') }
    const resume = owner.setRunning(id, true, guard)
    await entered.wait
    fresh = false
    finish.release()
    await assert.rejects(resume, /consent is stale/)
    assert.equal(starts, phase === 'start' ? 1 : 0)
    assert.equal(closes, 1)
    assert.equal(connected(), false, 'the discarded part’s lifetime is over')
    assert.equal(publishes, 0)
    assert.equal(isCommand(`${id}.probe`), false)
    assert.equal(isScreen(`${id}-page`), false)
    assert.deepEqual(owner.ids(), [])
    assert.equal(owner.inventoryDetails()[0].paused, true)
    assert.equal(readFileSync(marker, 'utf8'), 'original marker')
    fresh = true
    await owner.setRunning(id, true, guard)
    assert.equal(publishes, 1)
    assert.ok(isCommand(`${id}.probe`))
    assert.equal(existsSync(marker), false)
  })
}
