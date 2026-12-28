import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountView, readViews } from './view-draws.ts'
import { create } from 'zustand'
import { DEFAULT_REVIEW_TIERS, type HostTiers, type TiersConfig } from '#shared/tiers/tiers.ts'

const config = {
  lead: { model: 'openai-codex/sol', effort: 'medium' },
  tiers: {
    fast: { model: 'openai-codex/luna', effort: 'low' },
    mid: { model: 'openai-codex/sol', effort: 'medium' },
    high: { model: 'openai-codex/astra', effort: 'high' },
    max: { model: 'openai-codex/astra', effort: 'max' },
  },
} satisfies TiersConfig

test('one read after setup, never a sample or a previous connection’s late reply', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: { getItem: () => null } } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const host = create(() => ({ home: '/test', epoch: 1, link: 'open' }))
  const setup = create(() => ({ open: true, choosingModels: true }))
  const later = create(() => ({ state: 'idle' }))
  const replies: ((value: HostTiers) => void)[] = []
  readViews({
    'lib/host/index.ts': { useHost: host, isLive: () => true, useHasHost: () => true },
    'lib/host/client.ts': { readTiers: () => new Promise<HostTiers>(resolve => replies.push(resolve)) },
    'features/onboarding/store.ts': { useSetup: setup },
    'features/signin/first-models.ts': { useFirstModelsNote: later },
  })
  const { useTiers } = await import('../src/features/tiers/store.ts')
  const savedSettings: object[] = []
  useTiers.persist.setOptions({ storage: {
    getItem: () => null,
    setItem: (_key, value) => { savedSettings.push(value.state) },
    removeItem: () => {},
  } })
  const { useHostTiers } = await import('../src/features/tiers/use-host-tiers.ts')
  const view = await mountView(() => { useHostTiers(); return null })
  const saved: HostTiers = {
    lead: config.lead, review: DEFAULT_REVIEW_TIERS,
    tiers: {
      fast: { ...config.tiers.fast, follows: null }, mid: { ...config.tiers.mid, follows: null },
      high: { ...config.tiers.high, follows: null }, max: { ...config.tiers.max, follows: null },
    },
  }
  try {
    await view.change(() => setup.setState({ open: false }))
    assert.equal(replies.length, 0, 'a fast skip must not race the save')
    await view.change(() => setup.setState({ choosingModels: false }))
    assert.equal(replies.length, 1)
    await view.change(() => host.setState({ epoch: 2 }))
    assert.equal(replies.length, 2)
    await view.change(() => replies[0]!(saved))
    assert.equal(useTiers.getState().source, null)
    await view.change(() => replies[1]!({ ...saved, lead: { model: null, effort: 'medium' } }))
    assert.deepEqual(useTiers.getState().source, { identity: '/test\n2', hasLead: false })
    await view.change(() => later.setState({ state: 'asking' }))
    assert.equal(replies.length, 2)
    await view.change(() => later.setState({ state: 'said' }))
    assert.equal(replies.length, 3)
    await view.change(() => replies[2]!(saved))
    assert.deepEqual(useTiers.getState().source, { identity: '/test\n2', hasLead: true })
    assert.deepEqual(useTiers.getState().config, config)
    for (const settings of savedSettings) assert.ok(!Object.hasOwn(settings, 'source'))
  } finally {
    await view.unmount()
  }
})
