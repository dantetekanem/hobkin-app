import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Puzzle } from 'lucide-react'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useSettings } from '../src/features/settings/store.ts'
import { useView } from '../src/app/view-store.ts'
import { setWindowParts, windowParts } from '../src/integration/registry.ts'
import { integrationDestination, openIntegration, changeIntegrationMenu, mountedIntegrationContent } from '../src/app/integration-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'

const screen = (id: string) => ({ id, label: id, line: 'Fixture', keywords: [] })
const component = () => null
const rows = ['fixture-one', 'fixture-two'].map(screen)
const part = { manifest: defineIntegration({ id: 'disposable', name: 'Disposable', line: 'Fixture', commands: {}, screens: rows }), unknown: null, sample: () => null, screens: rows.map(({id}) => ({ id, component, icon: Puzzle })) }
const entry = (id: string, running = true) => ({ id, running, name: 'Fixture', line: 'Fixture' })
const reviewed = { ...screen('fixture-frame'), integration: 'frame-fixture', url: `http://127.0.0.1:1234/reviewed-window/${'a'.repeat(64)}#fixture-frame` }
const drawn = (node: Element | null | undefined): node is HTMLElement => node != null
const observation = (routeKey: string, owner: object, screen = 'integration-screen'): UiDriveObservation => ({ screen, routeKey, owner, visible: true, focus: 'screen', overlay: null, controls: [], selection: null })

test('open picks only a unique admitted screen, not management or the first of multiple pages, and never repins', () => {
  const oldHost = hostStore.getState(), oldView = useView.getState(), oldParts = windowParts(), oldSettings = useSettings.getState()
  try {
    setWindowParts([part])
    const integrationCatalog = [entry('disposable'), entry('frame-fixture'), entry('headless')]
    hostStore.setState({ link: 'open', owner: {state:'live', limits:{images:0,imageBytes:0}}, snapshotReady: true, snapshot: {...oldHost.snapshot, connection:'connected'}, integrationCatalog, reviewedScreens: [reviewed] })
    useView.setState({ screen: 'home' })
    useSettings.setState({ screensOutOfMenu: ['fixture-one', 'other'] })
    assert.equal(openIntegration('disposable', undefined, drawn), undefined)
    assert.equal(openIntegration('headless', undefined, drawn), undefined)
    assert.equal(openIntegration('disposable', 'fixture-frame', drawn), undefined)
    assert.equal(useView.getState().screen, 'home')
    const landed = openIntegration('disposable', 'fixture-one', drawn)!
    assert.equal(useView.getState().screen, 'fixture-one')
    assert.deepEqual(useSettings.getState().screensOutOfMenu, ['fixture-one', 'other'])
    const owner = {}
    assert.equal(landed(observation('fixture-one', owner)), false, 'route alone is insufficient')
    mountedIntegrationContent.set(owner, integrationDestination('disposable', 'fixture-one')!)
    assert.equal(landed(observation('fixture-two', owner)), false)
    assert.equal(landed(observation('fixture-one', owner, 'integrations')), false)
    assert.equal(landed(observation('fixture-one', owner)), true)
    const alreadyOpen = openIntegration('disposable', 'fixture-one', drawn)!
    assert.equal(alreadyOpen(observation('fixture-one', {})), false, 'no-op open still requires the committed owner')
    assert.equal(alreadyOpen(observation('fixture-one', owner)), true)
    hostStore.setState({ integrationCatalog: [entry('disposable', false), ...integrationCatalog.slice(1)] })
    assert.equal(landed(observation('fixture-one', owner)), false)
    assert.equal(openIntegration('disposable', 'fixture-one', drawn), undefined)
    hostStore.setState({ integrationCatalog })
    const landedFrame = openIntegration('frame-fixture', undefined, drawn)!
    let url = 'wrong', sandbox = 'allow-scripts'
    const frame = { getAttribute: (name: string) => name === 'src' ? url : name === 'sandbox' ? sandbox : null }
    const frameOwner = { querySelector: () => frame }
    mountedIntegrationContent.set(frameOwner, integrationDestination('frame-fixture')!)
    assert.equal(landedFrame(observation('fixture-frame', frameOwner)), false)
    url = reviewed.url
    assert.equal(landedFrame(observation('fixture-frame', frameOwner)), true)
    hostStore.setState({ reviewedScreens: [{...reviewed, url: reviewed.url.replace('a'.repeat(64), 'b'.repeat(64))}] })
    assert.equal(landedFrame(observation('fixture-frame', frameOwner)), false, 'replacement review is not the old mounted iframe')
    hostStore.setState({ reviewedScreens: [reviewed] })
    sandbox = 'allow-scripts allow-same-origin'
    assert.equal(landedFrame(observation('fixture-frame', frameOwner)), false)
  } finally {
    hostStore.setState(oldHost, true); setWindowParts(oldParts); useView.setState(oldView, true); useSettings.setState(oldSettings, true)
  }
})

test('pin changes attest only the specified tab in the mounted menu; unrelated pins and route stay intact', () => {
  const oldHost = hostStore.getState(), oldView = useView.getState(), oldParts = windowParts(), oldSettings = useSettings.getState()
  try {
    setWindowParts([part])
    const catalog = [entry('disposable')]
    hostStore.setState({ link: 'open', owner: {state:'live', limits:{images:0,imageBytes:0}}, snapshotReady: true, snapshot: {...oldHost.snapshot, connection:'connected'}, integrationCatalog: catalog })
    useSettings.setState({ screensOutOfMenu: ['unrelated', 'fixture-one', 'fixture-two'] })
    useView.setState({ screen: 'home' })
    const before = observation('home', {}, 'home')
    const tab = { dataset: { uiDriveIntegration: 'disposable', uiDriveIntegrationTab: 'fixture-one' } }
    let tabs: object[] = []
    const nav = { querySelectorAll: () => tabs } as unknown as HTMLElement
    const show = changeIntegrationMenu('disposable', 'fixture-one', true, before, () => nav, drawn)!
    assert.equal(show(before), false, 'do not acknowledge before the tab renders')
    tabs = [tab]
    assert.equal(show(before), true)
    const alreadyShown = changeIntegrationMenu('disposable', 'fixture-one', true, before, () => nav, drawn)!
    tabs = []
    assert.equal(alreadyShown(before), false, 'an already-enabled preference is not mounted evidence')
    tabs = [tab]
    assert.equal(alreadyShown(before), true)
    assert.deepEqual(useSettings.getState().screensOutOfMenu, ['unrelated', 'fixture-two'])
    const hide = changeIntegrationMenu('disposable', 'fixture-one', false, before, () => nav, drawn)!
    assert.equal(hide(before), false, 'do not acknowledge while the tab remains mounted')
    tabs = []
    assert.equal(hide(before), true)
    assert.equal(hide({...before, owner:{}}), false)
    assert.equal(changeIntegrationMenu('disposable', 'not-admitted', true, before, () => nav, drawn), undefined)
    assert.deepEqual(useSettings.getState().screensOutOfMenu, ['unrelated', 'fixture-two', 'fixture-one'])
    assert.equal(hostStore.getState().integrationCatalog, catalog)
    assert.equal(useView.getState().screen, 'home')
  } finally {
    hostStore.setState(oldHost, true); setWindowParts(oldParts); useView.setState(oldView, true); useSettings.setState(oldSettings, true)
  }
})
