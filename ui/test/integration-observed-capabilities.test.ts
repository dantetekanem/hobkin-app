import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { useReports } from '../src/features/reports/store.ts'
import { useHomeModel } from '../src/features/home/use-home.ts'
import { useSpotlightTargets } from '../src/app/spotlight-entries.ts'
import { useView } from '../src/app/view-store.ts'
import { mountCounting } from './render-count.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { homeContributions } from '../src/integration/home.ts'
import { setWindowParts, windowParts } from '../src/integration/registry.ts'
import { commitHomeBatch, commitSpotlightBatch, currentContributionObservations, observeSpotlightContribution, observedIntegrationCapabilities } from '../src/integration/observed-capabilities.ts'
import { fixturePart } from './integration-fixture.ts'

test('closed evidence distinguishes persisted pin, rendered tab, reviewed handoff, and unobserved surfaces', () => {
  const registration = {}, generation = {}
  const current = { registration, generation }
  const evidence = {
    integration: 'github', running: true, ...current,
    screens: [
      { id: 'github', pinned: true, rendered: true, kind: 'bundled' as const, indicator: {
        badge: 'private badge', progress: 0.5, title: 'private title', tone: 'ok' as const,
        items: [{ label: 'private row', ask: 'private prompt', tone: 'warn' as const }, { label: 'private read' }],
        ask: { label: 'private label', prompt: 'private footer' },
      } },
      { id: 'second', pinned: true, rendered: false, kind: 'bundled' as const, indicator: null },
      { id: 'reviewed', pinned: false, rendered: false, kind: 'reviewed' as const },
    ],
  }
  assert.deepEqual(observedIntegrationCapabilities('github', current, evidence), {
    integration: 'github', screens: [
      { id: 'github', pinned: true, rendered: true, kind: 'bundled', indicator: {
        icon: null, tone: 'ok', badge: true, progress: true, rows: [{ kind: 'ask', tone: 'warn' }, { kind: 'read', tone: null }], footerAsk: true,
      } },
      { id: 'second', pinned: true, rendered: false, kind: 'bundled' },
      { id: 'reviewed', pinned: false, rendered: false, kind: 'reviewed', handoff: 'human' },
    ], home: null, spotlight: null,
  })
  assert.equal(observedIntegrationCapabilities('other', current, evidence), undefined)
  assert.equal(observedIntegrationCapabilities('github', undefined, evidence), undefined)
  assert.equal(observedIntegrationCapabilities('github', current, undefined), undefined)
  assert.equal(observedIntegrationCapabilities('github', current, { ...evidence, running: false }), undefined)
  assert.equal(observedIntegrationCapabilities('github', { registration: {}, generation }, evidence), undefined)
  assert.equal(observedIntegrationCapabilities('github', { registration, generation: {} }, evidence), undefined)
  assert.equal(observedIntegrationCapabilities('github', current, { ...evidence, screens: [...evidence.screens, evidence.screens[0]!] }), undefined)
  assert.equal(observedIntegrationCapabilities('github', current, { ...evidence, screens: Array.from({ length: 65 }, (_, i) => ({ id: `screen-${i}`, pinned: true, rendered: true, kind: 'bundled' })) }), undefined)
})

test('only committed contributions are returned; cleanup, source changes and replaced registrations retract evidence without handlers', () => {
  const before = hostStore.getState(), beforeParts = windowParts()
  let called = 0, went = 0
  const part = { ...fixturePart, home: () => { called++; return { cards: [] } } }
  const entry = { id: 'github', name: 'Fixture', line: '', running: true }
  const source = { epoch: before.epoch + 1, integrationCatalog: [entry], slices: { github: {} } }
  const generation = {}
  setWindowParts([part])
  hostStore.setState({ ...source, link: 'open', snapshotReady: true })
  try {
    const values = homeContributions(0, () => ({}), source.integrationCatalog)
    assert.equal(called, 1)
    assert.equal(currentContributionObservations('github', generation).home, undefined)
    const cleanup = commitHomeBatch(values, source)
    const targets = [{ id: 'private id', title: 'private title', kind: 'pull' as const, go: () => { went++ } }]
    const close = commitSpotlightBatch([{ part, receipts: observeSpotlightContribution(targets) }], source)
    try {
      const evidence = currentContributionObservations('github', generation)
      assert.deepEqual(evidence.home?.receipts, [])
      assert.deepEqual(evidence.spotlight?.receipts, [{ kind: 'pull', ref: 0 }])
      assert.equal(currentContributionObservations('other', generation).home, undefined)
      assert.equal(called, 1)
      assert.equal(went, 0)
      hostStore.setState({ slices: { github: {} } })
      assert.equal(currentContributionObservations('github', generation).home, undefined)
      hostStore.setState({ slices: source.slices })
      setWindowParts([{ ...part }])
      assert.equal(currentContributionObservations('github', generation).spotlight, undefined)
      setWindowParts([part])
      hostStore.setState({ integrationCatalog: [{ ...entry, running: false }] })
      assert.equal(currentContributionObservations('github', generation).home, undefined)
      hostStore.setState({ integrationCatalog: source.integrationCatalog })
    } finally {
      cleanup()
      close()
    }
    assert.equal(currentContributionObservations('github', generation).home, undefined)
    assert.equal(currentContributionObservations('github', generation).spotlight, undefined)
  } finally {
    setWindowParts(beforeParts)
    hostStore.setState(before, true)
  }
})

test('mounted Home publishes current contributed kinds without source identifiers and clears on unmount', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const before = hostStore.getState(), beforeParts = windowParts(), reports = useReports.getState()
  const generation = {}
  const part = { ...fixturePart, home: () => ({ cards: [{ id: 'private-card', title: 'private title', label: 'private label', reason: 'private reason', tone: 'ok' as const, detail: null, primary: { label: 'private action', target: { to: 'url' as const, url: 'https://example.invalid/private' } } }] }) }
  setWindowParts([part])
  hostStore.setState({ link: 'open', home: '/fixture', snapshotReady: true, epoch: before.epoch + 1, integrationCatalog: [{ id: 'github', name: 'Fixture', line: '', running: true }] })
  useReports.setState({ ready: true, sample: false })
  const Home = () => { useHomeModel(); return null }
  const mounted = await mountCounting(() => createElement(Home))
  try {
    assert.deepEqual(currentContributionObservations('github', generation).home?.receipts, [{ kind: 'card', ref: 0 }])
  } finally {
    await mounted.unmount()
    assert.equal(currentContributionObservations('github', generation).home, undefined)
    useReports.setState(reports, true)
    setWindowParts(beforeParts)
    hostStore.setState(before, true)
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
  }
})

test('mounted Spotlight publishes its existing targets only while open, without executing them', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const before = hostStore.getState(), beforeParts = windowParts(), view = useView.getState()
  let went = 0
  const part = { ...fixturePart, spotlight: () => [{ id: 'private content', kind: 'issue' as const, title: 'private title', mark: { icon: fixturePart.screens![0]!.icon }, go: () => { went++ } }] }
  const generation = {}
  setWindowParts([part])
  hostStore.setState({ link: 'open', home: '/fixture', snapshotReady: true, epoch: before.epoch + 1, integrationCatalog: [{ id: 'github', name: 'Fixture', line: '', running: true }] })
  useView.getState().openSpotlight()
  const Panel = () => { useSpotlightTargets(); return null }
  const mounted = await mountCounting(() => createElement(Panel))
  try {
    assert.deepEqual(currentContributionObservations('github', generation).spotlight?.receipts, [{ kind: 'issue', ref: 0 }])
    await mounted.change(() => useView.getState().closeSpotlight())
    assert.equal(currentContributionObservations('github', generation).spotlight, undefined)
    await mounted.change(() => useView.getState().openSpotlight())
    assert.deepEqual(currentContributionObservations('github', generation).spotlight?.receipts, [{ kind: 'issue', ref: 0 }])
    assert.equal(went, 0)
  } finally {
    await mounted.unmount()
    assert.equal(currentContributionObservations('github', generation).spotlight, undefined)
    useView.setState(view, true)
    setWindowParts(beforeParts)
    hostStore.setState(before, true)
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
  }
})
