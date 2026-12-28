import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountView, readViews } from './view-draws.ts'
import { create } from 'zustand'
import { DEFAULT_REVIEW_TIERS, type HostTiers } from '#shared/tiers/tiers.ts'
import { SetupChoices } from '../src/features/onboarding/SetupChoices.tsx'
import type { ModelsState } from '#shared/protocol/models.ts'
import type { TiersConfig } from '#shared/tiers/tiers.ts'

const catalog: ModelsState = {
  providers: [
    { id: 'openai-codex', name: 'OpenAI Codex', connected: true },
    { id: 'other', name: 'Other account', connected: true },
  ],
  models: ['Luna', 'Sol', 'Astra', 'Terra'].map(name => ({
    provider: name === 'Terra' ? 'other' : 'openai-codex', name, id: name.toLowerCase(),
    thinking: ['low', 'medium', 'high', 'max'], contextWindow: null,
  })),
}
const config = {
  lead: { model: 'openai-codex/sol', effort: 'medium' },
  tiers: {
    fast: { model: 'openai-codex/luna', effort: 'low' },
    mid: { model: 'openai-codex/sol', effort: 'medium' },
    high: { model: 'openai-codex/astra', effort: 'high' },
    max: { model: 'openai-codex/astra', effort: 'max' },
  },
} satisfies TiersConfig

test('the new-user card shows the saved roles, discloses unused models too, and opens controls only on request', async () => {
  const actions: string[] = []
  const view = await mountView(() => <SetupChoices catalog={catalog} config={config}
    onModels={() => actions.push('models')} onTheme={() => actions.push('theme')} onDismiss={() => actions.push('dismiss')} />)
  try {
    const panel = view.container
    const roles = panel.querySelector('dl')!
    assert.match(roles.textContent, /Chat.*Mid.*Sol/)
    assert.match(roles.textContent, /Fast.*Luna/)
    assert.match(roles.textContent, /High.*Astra.*high/)
    assert.match(roles.textContent, /Max.*Astra.*max/)
    const list = panel.querySelector('details')!
    await view.change(() => list.querySelector('summary')!.click())
    assert.ok(list.hasAttribute('open'))
    for (const { name } of [...catalog.providers, ...catalog.models]) assert.ok(list.textContent.includes(name), name)
    assert.deepEqual(actions, [])
    for (const name of ['Edit models', 'Change theme', 'Dismiss setup']) {
      await view.change(() => panel.querySelector(`button[aria-label="${name}"]`)!.click())
    }
    assert.deepEqual(actions, ['models', 'theme', 'dismiss'])
  } finally {
    await view.unmount()
  }
})

test('while a save is pending, the catalog is visible but the editor cannot open on sample defaults', async () => {
  const view = await mountView(() => <SetupChoices catalog={catalog} config={null}
    onModels={() => assert.fail('sample settings are not editable')} onTheme={() => {}} onDismiss={() => {}} />)
  try {
    const panel = view.container
    assert.match(panel.querySelector('details')!.textContent, /Astra/)
    assert.equal(panel.querySelector('dl'), null)
    assert.ok(panel.querySelector('button[aria-label="Edit models"]')?.hasAttribute('disabled'))
  } finally {
    await view.unmount()
  }
})

test('one read after setup, never a sample or a previous connection’s late reply', async () => {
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
