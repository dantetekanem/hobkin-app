import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Type } from 'typebox'
import type { IntegrationScreen, ReviewedControlDescriptor } from '#shared/integration/manifest.ts'
import { IntegrationHost, type IntegrationModule } from '../src/integration-host.ts'
import { ReviewedWindow } from '../src/reviewed-window.ts'
import { reviewedDigest } from '../src/reviewed-source.ts'

const tab: ReviewedControlDescriptor = { id: 'today', label: 'Today', role: 'tab' }
const screen = (id: string, controls?: readonly ReviewedControlDescriptor[]): IntegrationScreen => ({ id, label: 'Fixture', line: 'A fixture', keywords: [], ...(controls ? { controls } : {}) })
const manifest = (screens: readonly IntegrationScreen[]) => ({ id: 'fixture', name: 'Fixture', line: 'Fixture', commands: {}, screens })

function fixture(t: TestContext) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'reviewed-controls-'))
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }))
  mkdirSync(join(dataRoot, 'reviewed-window'))
  writeFileSync(join(dataRoot, 'reviewed-window', 'window.js'), '')
  const window = new ReviewedWindow(dataRoot)
  const logs: string[] = []
  const load = (module: IntegrationModule) => IntegrationHost.load({ integrations: [module], live: false,
    changed: () => {}, connected: () => false, dataRoot: () => dataRoot, hobkin: () => { throw Error('no app') }, snapshotWork: () => undefined, log: line => logs.push(line) })
  return { window, logs, load }
}

test('only explicitly reviewed descriptors accompany the matching running screen, without live state or extra fields', async t => {
  const { load, window } = fixture(t)
  const descriptors: ReviewedControlDescriptor[] = [{ ...tab }, { id: 'mic', role: 'audio-permission', label: 'Microphone' }]
  const reviewed = { ...screen('fixture', descriptors), privateValue: 'hidden-data' }
  const other = screen('fixture-other')
  const host = await load({ folder: 'fixture', external: true, window, manifest: manifest([reviewed, other]), host: () => {
    descriptors[0] = { ...tab, label: 'Private mutated label' }
    return { state: () => ({ value: 'private-slice-value' }) }
  } })
  t.after(() => host.close())
  const pages = host.reviewedScreens(123)
  assert.deepEqual(pages.map(({ id, controls }) => ({ id, controls })), [
    { id: 'fixture', controls: [tab, { id: 'mic', role: 'audio-permission', label: 'Microphone' }] },
    { id: 'fixture-other', controls: undefined },
  ])
  assert.equal('controls' in pages[1]!, false)
  assert.match(pages[0]!.url, /#fixture$/)
  assert.ok(!/hidden-data|private-slice-value|Private mutated label/.test(JSON.stringify(pages)))
  assert.ok(!JSON.stringify(host.inventoryDetails()).includes('Microphone'))
  assert.ok(!JSON.stringify(host.catalog()).includes('Microphone'))
  await host.setRunning('fixture', false)
  assert.deepEqual(host.reviewedScreens(123), [])
  await host.setRunning('fixture', true)
  assert.deepEqual(host.reviewedScreens(123).map(({ controls }) => controls), pages.map(({ controls }) => controls))
})

test('the native timeline reads only an explicitly reviewed, private activity command', async t => {
  const { load, window } = fixture(t)
  const screens = [{ ...screen('timeline'), agentActivity: true as const }]
  const app = manifest(screens)
  const command = { description: 'Agent activity', runs: 'host' as const, args: Type.Object({ id: Type.String() }) }
  const part = async (privateWindow?: true) => load({ folder:'fixture', external:true, window,
    manifest: { ...app, commands:{ 'fixture.agent-activity': { ...command, privateWindow } } },
    host: () => ({ handlers: { 'fixture.agent-activity': () => ({ items: [] }) } }),
  })
  const unguarded = await part()
  assert.deepEqual(unguarded.reviewedScreens(123), [])
  await unguarded.close()
  const guarded = await part(true)
  t.after(() => guarded.close())
  assert.equal(guarded.reviewedScreens(123)[0]?.agentActivity, true)
  await guarded.setRunning('fixture', false)
  assert.deepEqual(guarded.reviewedScreens(123), [])
})

test('same-label reviewed controls survive by distinct ids while duplicate ids are rejected', async t => {
  const { load, window } = fixture(t)
  const controls: ReviewedControlDescriptor[] = [
    { id: 'details-primary', label: 'Details', role: 'tab' },
    { id: 'details-secondary', label: 'Details', role: 'tab' },
  ]
  const host = await load({ folder: 'fixture', external: true, window, manifest: manifest([screen('fixture', controls)]), host: () => ({}) })
  t.after(() => host.close())
  assert.deepEqual(host.reviewedScreens(123).map(({ controls: reviewed }) => reviewed), [controls])

  const duplicateIds = [controls[0]!, { id: controls[0]!.id, label: 'Other details', role: 'tab' as const }]
  const rejected = await load({ folder: 'fixture', external: true, window, manifest: manifest([screen('fixture', duplicateIds)]), host: () => ({}) })
  assert.deepEqual(rejected.ids(), [])
  assert.deepEqual(rejected.reviewedScreens(123), [])
  await rejected.close()
})

test('launch discovery carries descriptors only from bytes explicitly reviewed for screens', async t => {
  const root = mkdtempSync(join(tmpdir(), 'reviewed-control-launch-'))
  const folder = join(root, 'control-fixture')
  mkdirSync(join(folder, 'reviewed-window'), { recursive: true })
  writeFileSync(join(folder, 'reviewed-window', 'window.js'), '')
  writeFileSync(join(folder, 'window.tsx'), 'export default {}')
  writeFileSync(join(folder, 'integration.ts'), `export default ${JSON.stringify({ ...manifest([screen('control-fixture', [tab])]), id: 'control-fixture' })}`)
  const previous = process.env.HOBKIN_REVIEWED_INTEGRATIONS
  t.after(() => {
    if (previous === undefined) delete process.env.HOBKIN_REVIEWED_INTEGRATIONS
    else process.env.HOBKIN_REVIEWED_INTEGRATIONS = previous
    rmSync(root, { recursive: true, force: true })
  })
  const digest = reviewedDigest(folder)
  const discover = async (screens: boolean) => {
    process.env.HOBKIN_REVIEWED_INTEGRATIONS = JSON.stringify([{ folder, sha256: digest, screens }])
    const host = await IntegrationHost.load({ realMacDesktop: false, live: false, shouldStart: id => id === 'control-fixture',
      changed: () => {}, connected: () => false, dataRoot: () => root, hobkin: () => { throw Error('no app') }, snapshotWork: () => undefined })
    try { return host.reviewedScreens(123).filter(page => page.integration === 'control-fixture') }
    finally { await host.close() }
  }
  assert.deepEqual(await discover(false), [])
  assert.deepEqual((await discover(true)).map(page => page.controls), [[tab]])
  writeFileSync(join(folder, 'reviewed-window', 'window.js'), 'changed')
  assert.deepEqual(await discover(true), [], 'old review must not admit different bytes')
})

test('invalid or ambiguous opt-ins are left out before activating code, with no descriptor values in diagnostics', async t => {
  const { load, window, logs } = fixture(t)
  const rejected: unknown[] = [null, [], [null], [tab, tab],
    [{ ...tab, id: 'private token' }], [{ ...tab, label: 'Visible\nprivate-value' }], [{ ...tab, label: 'x'.repeat(65) }],
    [{ ...tab, role: 'command' }], [{ ...tab, value: 'private-value' }], [{ ...tab, id: 'x'.repeat(33) }],
    Array.from({ length: 25 }, (_, i) => ({ ...tab, id: `tab-${i}`, label: `Tab ${i}` }))]
  let activations = 0
  for (const controls of rejected) {
    const invalid = { ...screen('fixture'), controls } as IntegrationScreen
    const host = await load({ folder: 'fixture', window, external: true, manifest: manifest([invalid]), host: () => { activations++; return {} } })
    assert.deepEqual(host.ids(), [])
    assert.deepEqual(host.reviewedScreens(123), [])
    await host.close()
  }
  for (const module of [
    { folder: 'fixture', window, manifest: manifest([screen('fixture', [tab])]) },
    { folder: 'fixture', external: true, manifest: manifest([screen('fixture', [tab])]) },
    { folder: 'fixture', external: true, window, manifest: manifest([screen('fixture', [tab]), screen('fixture')]) },
  ]) {
    const host = await load({ ...module, host: () => { activations++; return {} } })
    assert.deepEqual(host.catalog(), [])
    await host.close()
  }
  assert.equal(activations, 0)
  assert.ok(logs.length > 0)
  assert.ok(!JSON.stringify(logs).includes('private-value'))
})
