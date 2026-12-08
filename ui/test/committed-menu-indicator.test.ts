import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { CommittedMenuIndicator, currentMenuIndicator, isCurrentMenuTab } from '../src/integration/committed-menu-indicator.ts'
import { fixturePart } from './integration-fixture.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { setWindowParts, windowParts } from '../src/integration/registry.ts'
import { mountCounting } from './render-count.ts'

const testWindow = globalThis as unknown as { window?: Record<string, unknown> }
testWindow.window ??= {}
testWindow.window.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} }

const id = 'github', screen = 'github'
const catalog = [{ id, name: 'Fixture', line: 'Fixture integration', running: true }]
const owner = { state: 'live' as const, limits: { images: 0, imageBytes: 0 } }

function setup() {
  const before = hostStore.getState(), beforeParts = windowParts()
  setWindowParts([fixturePart])
  hostStore.setState({
    ...before, link: 'open', owner, snapshotReady: true, epoch: before.epoch + 1,
    integrationCatalog: catalog, reviewedScreens: [], slices: { github: { menu: { badge: 'private badge', title: 'private title', progress: 0.4, tone: 'warn', items: [{ label: 'private row', value: 'secret value', ask: 'secret prompt' }] } } },
  }, true)
  const nav = { isConnected: true }
  const tab = {
    dataset: { uiDriveIntegration: id, uiDriveIntegrationTab: screen },
    closest: (selector: string) => selector === 'nav[aria-label="Screens"]' ? nav : null,
  }
  const nodes = { current: new Map([[screen, tab as unknown as HTMLButtonElement]]) }
  const receipt = () => createElement(CommittedMenuIndicator, {
    id, screen, nodes,
    indicator: { badge: 'private badge', title: 'private title', progress: 0.4, tone: 'warn', items: [{ label: 'private row', value: 'secret value', ask: 'secret prompt' }] },
    source: hostStore.getState(),
  })
  return {
    tab: tab as unknown as HTMLElement,
    nav: nav as unknown as HTMLElement,
    receipt,
    close() { hostStore.setState(before, true); setWindowParts(beforeParts) },
  }
}

test('React-committed menu receipt is bounded and goes stale on slice changes without a React commit', async () => {
  const f = setup()
  const mounted = await mountCounting(f.receipt)
  try {
    assert.equal(isCurrentMenuTab(id, screen, f.tab, f.nav), true)
    const evidence = currentMenuIndicator(id, screen, f.tab, f.nav)
    assert.deepEqual(evidence, {
      icon: null, tone: 'warn', badge: true, progress: true,
      rows: [{ kind: 'ask', tone: null }], footerAsk: false,
    })
    assert.equal(JSON.stringify(evidence).includes('private'), false)
    await mounted.change(() => hostStore.setState({ slices: { github: { menu: { badge: 'changed without React' } } } }))
    assert.equal(isCurrentMenuTab(id, screen, f.tab, f.nav), true, 'the mounted tab is a separate rendered fact')
    assert.equal(currentMenuIndicator(id, screen, f.tab, f.nav), undefined, 'raw host updates cannot impersonate a React commit')
    await mounted.unmount()
    assert.equal(isCurrentMenuTab(id, screen, f.tab, f.nav), false, 'unmount retracts the exact tab receipt')
    assert.equal(currentMenuIndicator(id, screen, f.tab, f.nav), undefined)
  } finally {
    f.close()
  }
})

test('known no-indicator differs from unobserved and owner or registration replacement invalidates a receipt', async () => {
  const f = setup()
  hostStore.setState({ slices: { github: {} } })
  const first = await mountCounting(() => createElement(CommittedMenuIndicator, {
    id, screen, nodes: { current: new Map([[screen, f.tab as HTMLButtonElement]]) }, indicator: null, source: hostStore.getState(),
  }))
  try {
    assert.equal(isCurrentMenuTab(id, screen, f.tab, f.nav), true)
    assert.equal(currentMenuIndicator(id, screen, f.tab, f.nav), null)
    await first.unmount()
    assert.equal(currentMenuIndicator(id, screen, f.tab, f.nav), undefined)

    const second = await mountCounting(f.receipt)
    try {
      hostStore.setState({ owner: { state: 'live', limits: { images: 0, imageBytes: 0 } } })
      assert.equal(isCurrentMenuTab(id, screen, f.tab, f.nav), false, 'a new owner generation cannot inherit the previous commit')
      assert.equal(currentMenuIndicator(id, screen, f.tab, f.nav), undefined)
    } finally { await second.unmount() }
  } finally {
    f.close()
  }
})

test('a replaced registration cannot reuse an earlier committed menu receipt', async () => {
  const f = setup()
  const mounted = await mountCounting(f.receipt)
  try {
    assert.equal(isCurrentMenuTab(id, screen, f.tab, f.nav), true)
    setWindowParts([{ ...fixturePart }])
    assert.equal(isCurrentMenuTab(id, screen, f.tab, f.nav), false)
    assert.equal(currentMenuIndicator(id, screen, f.tab, f.nav), undefined)
  } finally {
    await mounted.unmount()
    f.close()
  }
})
