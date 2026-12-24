import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Type } from 'typebox'
import { isCommand } from '#shared/commands/registry.ts'
import { IntegrationControl } from '../src/integration-control.ts'
import { IntegrationHost, type IntegrationModule } from '../src/integration-host.ts'
import { temporaryDirectory } from './support.ts'

const id = 'trial-notes'
const manifest = { id, name: 'Notes', line: 'Discuss', experimental: true, screens: [], commands: {} } as const

async function load(t: TestContext, home: string, module: Partial<IntegrationModule> = {}, override?: () => boolean) {
  const host = await IntegrationHost.load({
    integrations: [{ folder: id, manifest, ...module }], live: false,
    shouldStart: override, dataRoot: () => home, changed() {}, connected: () => true,
    hobkin: () => { throw Error('not open') }, snapshotWork: () => undefined,
  })
  t.after(() => host.close())
  host.start()
  return host
}

test('experimental host code needs explicit per-home consent, even if normal integrations start automatically', async t => {
  const home = temporaryDirectory(t)
  let starts = 0
  const part = { host: () => { starts++; return { state: () => 'active' } } }
  const first = await load(t, home, part, () => true)
  assert.equal(starts, 0)
  assert.deepEqual(first.catalog(), [{ id, name:'Notes', line:'Discuss', experimental:true, running:false }])
  assert.equal(first.inventoryDetails()[0]?.paused, true)
  assert.deepEqual(first.slices(), {})
  await first.setRunning(id, true)
  assert.equal(starts, 1)
  assert.equal(first.slices()[id], 'active')
  assert.equal(first.inventoryDetails()[0]?.paused, false)
  first.close()
  const second = await load(t, home, part)
  assert.deepEqual(second.ids(), [id])
  assert.deepEqual((await load(t, temporaryDirectory(t), part)).ids(), [])
  await second.setRunning(id, false)
  assert.equal(second.inventoryDetails()[0]?.paused, true)
  second.close()
  assert.deepEqual((await load(t, home, part)).ids(), [])
  assert.equal(starts, 2)
})

test('only a bundled experiment can offer the native opt-in; CLI control cannot bypass Settings', async t => {
  const home = temporaryDirectory(t)
  const external = await load(t, home, { external: true })
  assert.deepEqual(external.catalog(), [])
  const host = await load(t, home)
  const control = new IntegrationControl({
    capture: () => ({ home, epoch: 'one', catalog: host.catalog() }),
    setRunning: () => { throw Error('unexpected mutation') },
    confirm: async () => { throw Error('unexpected confirmation') },
  })
  const result = await control.run({ v:1, id, running:true, preview:false }, home, new AbortController().signal, 'one')
  assert.deepEqual(result, { ok:false, error:{code:'forbidden'} })
})

test('a failed start saves no permission and an active session vetoes pausing before any state is changed', async t => {
  const home = temporaryDirectory(t)
  let busy = true
  let failed = true
  const part = { host: () => ({
    start() { if (failed) throw Error('Not ready') },
    pauseBlocker: () => busy ? 'Session in progress' : undefined,
  }) }
  const first = await load(t, home, part)
  await assert.rejects(first.setRunning(id, true), /Not ready/)
  first.close()
  failed = false
  const next = await load(t, home, part)
  assert.deepEqual(next.ids(), [])
  await next.setRunning(id, true)
  await assert.rejects(next.setRunning(id, false), /Session in progress/)
  assert.deepEqual(next.ids(), [id])
  assert.equal(next.inventoryDetails()[0]?.paused, false)
  busy = false
  await next.setRunning(id, false)
  assert.deepEqual(next.ids(), [])
})

test('a bundled timeline needs a guarded host read and only advertises it while running', async t => {
  const home = temporaryDirectory(t)
  const command = id + '.agent-activity'
  const part = (privateWindow?: true) => ({ manifest: {
    ...manifest, screens:[{id, label:'Notes', line:'Discuss', keywords:[], agentActivity:true as const}],
    commands: { [command]: { args:Type.Object({}), runs:'host' as const, description:'Read', privateWindow } },
  }, host: () => ({ handlers: { [command]: () => 'private' } }) })
  assert.deepEqual((await load(t, home, part())).catalog(), [])
  const host = await load(t, home, part(true))
  assert.equal(host.catalog()[0]?.agentActivity, undefined)
  await host.setRunning(id, true)
  assert.equal(host.catalog()[0]?.agentActivity, true)
  assert.equal(isCommand(command), true)
  assert.deepEqual(host.reviewedScreens(1234), [])
  await host.setRunning(id, false)
  assert.equal(host.catalog()[0]?.agentActivity, undefined)
  assert.equal(isCommand(command), false)
})
