import assert from 'node:assert/strict'
import { test, mock } from 'node:test'
import { mountView, passing, readViews } from './view-draws.ts'
import { fixturePart } from './integration-fixture.ts'
import { setWindowParts } from '../src/integration/registry.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { inMenu } from '../src/app/screens.ts'
import { useSettings } from '../src/features/settings/store.ts'
import { HostConnection } from '../src/lib/host/connection.ts'

const reveal = { ...await import('../src/app/Reveal.tsx') }
const switchModule = { ...await import('../src/components/ui/switch.tsx') }
const standIns = { 'app/Reveal.tsx': { ...reveal, Hero: passing, Rise: passing }, 'components/ui/switch.tsx': { Switch: (props: { checked: boolean; onCheckedChange(value: boolean): void; 'aria-label': string; disabled?: boolean }) =>
  <button role="switch" aria-label={props['aria-label']} aria-checked={props.checked ? 'true' : 'false'} disabled={props.disabled} onClick={() => props.onCheckedChange(!props.checked)} /> } }
readViews(standIns)
const { InstalledIntegrations } = await import('../src/features/integrations/InstalledIntegrations.tsx')
const { ConferenceRoomTile } = await import('../src/features/settings/ConferenceRoomTile.tsx')
const entry = (id: string, running: boolean) => ({ id, name: id === 'github' ? 'Forge' : 'Background reader', line: 'Data from the host', running })

test('Settings can resume installed parts without mounting them and never claims a rejected change', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const before = hostStore.getState()
  const oldPins = useSettings.getState().screensOutOfMenu
  const run = mock.method(HostConnection.prototype, 'command', async () => { throw Error('Could not save this choice') })
  setWindowParts([{ ...fixturePart, card: () => <p>Live card actions</p> }])
  useSettings.setState({ screensOutOfMenu: ['github'] })
  const catalog = [entry('github', false), entry('reader', true)]
  hostStore.setState({ home: '/fixture', link: 'open', owner: { state: 'live', limits: { images: 0, imageBytes: 0 } }, snapshotReady: true, integrationCatalog: catalog, reviewedScreens: [] })
  const mounted = await mountView(() => <InstalledIntegrations still />)
  const all = (node: typeof mounted.container): (typeof mounted.container)[] => [node, ...node.childNodes.flatMap(all)]
  const switches = () => all(mounted.container).filter(n => n.attributes.role === 'switch')
  try {
    assert.equal(switches().length, 2, 'includes a headless integration')
    assert.doesNotMatch(mounted.container.textContent, /Live card actions/)
    const resume = switches().find(n => n.attributes['aria-label']?.includes('Forge'))!
    assert.equal(resume.attributes['aria-checked'], 'false')
    await mounted.change(() => resume.click())
    assert.deepEqual(run.mock.calls[0]?.arguments, ['integrations.setRunning', { id: 'github', running: true }])
    assert.match(mounted.container.textContent, /Could not save this choice/)
    assert.doesNotMatch(mounted.container.textContent, /Live card actions/)
    await mounted.change(() => hostStore.setState({ integrationCatalog: [entry('github', true), entry('reader', true)] }))
    assert.match(mounted.container.textContent, /Live card actions/)
    assert.equal(switches().find(n => n.attributes['aria-label']?.includes('Forge')), resume, 'the focused switch survives the transition')
    assert.equal(resume.attributes['aria-checked'], 'true')
    assert.equal(inMenu('github', useSettings.getState().screensOutOfMenu), false, 'resuming does not repin')
    await mounted.change(() => hostStore.setState({ link: 'lost' }))
    assert.notEqual(resume.attributes.disabled, undefined, 'a retained catalog is not a connected runtime')
    await mounted.change(() => resume.click())
    assert.equal(run.mock.callCount(), 1)
    await mounted.change(() => hostStore.setState({ integrationCatalog: undefined }))
    assert.equal(switches().some(n => n.attributes['aria-label']?.startsWith('Run ')), false, 'older hosts cannot change runtime state')
  } finally {
    await mounted.unmount()
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
    run.mock.restore()
    hostStore.setState(before, true)
    useSettings.setState({ screensOutOfMenu: oldPins })
    readViews({ 'app/Reveal.tsx': reveal, 'components/ui/switch.tsx': switchModule })
    setWindowParts([])
  }
})

test('Conference Room is opt-in through Experimental only, and the host owns the switch state', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const before = hostStore.getState()
  const room = { id: 'conference-room', name: 'Conference Room', line: 'A place to discuss', experimental: true } as const
  let enableSaved!: () => void
  const pendingEnable = new Promise<void>(resolve => { enableSaved = resolve })
  const run = mock.method(HostConnection.prototype, 'command', async (_name: string, args: { running: boolean }) => {
    if (!args.running) throw Error('A conference is still active.')
    await pendingEnable
  })
  setWindowParts([{
    ...fixturePart,
    manifest: { ...fixturePart.manifest, ...room, screens: [{ id: room.id, label: room.name, line: room.line, keywords: [] }] },
    screens: fixturePart.screens?.map(screen => ({ ...screen, id: room.id })),
  }])
  hostStore.setState({ home: '/fixture', link: 'open', owner: { state: 'live', limits: { images: 0, imageBytes: 0 } }, snapshotReady: true, integrationCatalog: [{ ...room, running: false }], reviewedScreens: [] })
  readViews(standIns)
  const mounted = await mountView(() => <><ConferenceRoomTile /><InstalledIntegrations still /></>)
  const { container } = mounted
  const running = '[role="switch"][aria-label="Run Conference Room"]'
  try {
    const tile = container.querySelector('section[aria-label="Conference Room"]')!
    const toggle = tile.querySelector(running)!
    assert.ok(toggle)
    assert.equal(toggle.attributes['aria-checked'], 'false')
    assert.equal(container.querySelector('section[aria-label="Full integrations"]'), null)
    assert.equal(run.mock.callCount(), 0, 'mounting never enables the feature')

    await mounted.change(() => { toggle.click(); toggle.click() })
    assert.equal(run.mock.callCount(), 1, 'duplicate input while saving is ignored')
    assert.deepEqual(run.mock.calls[0]?.arguments, ['integrations.setRunning', { id: room.id, running: true }])
    assert.equal(toggle.attributes['aria-checked'], 'false')
    await mounted.change(() => enableSaved())
    assert.equal(toggle.attributes['aria-checked'], 'false', 'even success waits for the catalog')

    await mounted.change(() => hostStore.setState({ integrationCatalog: [{ ...room, running: true }] }))
    assert.equal(toggle.attributes['aria-checked'], 'true')
    const full = container.querySelector('section[aria-label="Full integrations"]')!
    assert.ok(full.querySelector('button[aria-label="Open Conference Room"]'))
    assert.ok(full.querySelector('[role="switch"][aria-label="Show Conference Room in the menu"]'))
    assert.equal(container.querySelectorAll(running).length, 1)
    await mounted.change(() => toggle.click())
    assert.deepEqual(run.mock.calls[1]?.arguments, ['integrations.setRunning', { id: room.id, running: false }])
    assert.equal(tile.querySelector('[role="alert"]')?.textContent, 'A conference is still active.')
    assert.equal(toggle.attributes['aria-checked'], 'true')

    await mounted.change(() => hostStore.setState({ link: 'lost' }))
    assert.ok(toggle.hasAttribute('disabled'), 'the last host value stays visible but cannot be changed while disconnected')
    await mounted.change(() => toggle.click())
    assert.equal(run.mock.callCount(), 2)

    await mounted.change(() => hostStore.setState({ integrationCatalog: [{ id: room.id, name: room.name, line: room.line, running: true }] }))
    assert.equal(tile.querySelector(running), null, 'an unmarked host entry is not experimental')
    assert.ok(full.querySelector(running), 'unmarked integrations retain the ordinary running switch')
  } finally {
    await mounted.unmount()
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
    run.mock.restore()
    hostStore.setState(before, true)
    readViews({ 'app/Reveal.tsx': reveal, 'components/ui/switch.tsx': switchModule })
    setWindowParts([])
  }
})

test('ConferenceRoomTile renders the integration settings panel only while Conference Room is running', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const before = hostStore.getState()
  const room = { id: 'conference-room', name: 'Conference Room', line: 'A place to discuss', experimental: true } as const
  setWindowParts([{
    ...fixturePart,
    manifest: { ...fixturePart.manifest, ...room, screens: [{ id: room.id, label: room.name, line: room.line, keywords: [] }] },
    screens: fixturePart.screens?.map(screen => ({ ...screen, id: room.id })),
    settings: () => <div data-test-cr-settings="">Debate settings mounted</div>,
  }])
  hostStore.setState({ home: '/fixture', link: 'open', owner: { state: 'live', limits: { images: 0, imageBytes: 0 } }, snapshotReady: true, integrationCatalog: [{ ...room, running: false }], reviewedScreens: [] })
  readViews(standIns)
  const mounted = await mountView(() => <ConferenceRoomTile />)
  try {
    assert.equal(mounted.container.querySelector('[data-test-cr-settings]'), null)
    await mounted.change(() => hostStore.setState({ integrationCatalog: [{ ...room, running: true }] }))
    assert.equal(mounted.container.querySelector('[data-test-cr-settings]')?.textContent, 'Debate settings mounted')
    await mounted.change(() => hostStore.setState({ integrationCatalog: [{ ...room, running: false }] }))
    assert.equal(mounted.container.querySelector('[data-test-cr-settings]'), null)
  } finally {
    await mounted.unmount()
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
    hostStore.setState(before, true)
    readViews({ 'app/Reveal.tsx': reveal, 'components/ui/switch.tsx': switchModule })
    setWindowParts([])
  }
})
