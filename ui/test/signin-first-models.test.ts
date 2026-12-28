import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStore } from 'zustand/vanilla'
import { initialHostState, type HostState } from '../src/lib/host/state.ts'
import { readViews } from './view-draws.ts'
import type { ModelsState, ProviderAccess } from '../../shared/protocol/models.ts'
import type { SignInState } from '#shared/protocol/signin.ts'
import { connectedLater, newAccount } from '../src/features/signin/connect.ts'

const provider = (id: string, connected: boolean): ProviderAccess => ({ id, name: id, connected })
const slice = (connected: string[], ids = ['anthropic', 'openai-codex']): ModelsState => ({
  providers: ids.map((id) => provider(id, connected.includes(id))),
  models: connected.map((id) => ({ id: `${id}-model`, provider: id, name: 'Model', thinking: ['off'], contextWindow: null })),
})

test('only a newly usable account gets another offer, including a second provider or a change to a key', () => {
  const none = { models: slice([]) }
  const one = { models: slice(['openai-codex']) }
  const both = { models: slice(['openai-codex', 'anthropic']) }
  assert.equal(newAccount({ models: null }, one), null)
  assert.equal(newAccount(none, one)?.id, 'openai-codex')
  assert.equal(newAccount(one, both)?.id, 'anthropic')
  assert.equal(newAccount(both, { models: structuredClone(both.models) }), null)
  assert.equal(newAccount(both, one), null)
  const key = { models: { ...one.models, providers: one.models.providers.map(p => ({ ...p, connectedBy: 'key' as const })) } }
  const signed = { models: { ...one.models, providers: one.models.providers.map(p => ({ ...p, connectedBy: 'sign-in' as const })) } }
  assert.equal(newAccount(signed, key)?.id, 'openai-codex')
  const pending = { models: { ...both.models, models: one.models.models } }
  assert.equal(newAccount(one, pending), null)
  assert.equal(newAccount(pending, both)?.id, 'anthropic')
  assert.equal(newAccount(one, { ...both, signIn: { status: 'signed-in', problem: { code: 'failed', provider: 'anthropic', message: 'failed' } } }), null)
  const recovering = { ...one, signIn: { status: 'signing-in' as const, provider: 'anthropic', chat: true as const, lines: [] } }
  assert.equal(newAccount(recovering, { ...both, signIn: { status: 'signed-in', chatLogin: { provider: 'anthropic', failure: 'old', outcome: 'completed' } } }), null)
  assert.equal(newAccount(recovering, { ...both, signIn: { status: 'signed-in', chatLogin: { provider: 'anthropic', outcome: 'completed' } } })?.id, 'anthropic')
})

test('explicit sign-in offers again even if the catalog arrived before completion; a repair or focus refresh does not', () => {
  const models = slice(['openai-codex'])
  const before = { models, signIn: { status: 'signing-in' as const, provider: 'openai-codex', finishing: true as const, lines: [] } }
  const signed = { models, signIn: { status: 'signed-in' as const } }
  assert.equal(newAccount(before, signed)?.id, 'openai-codex')
  assert.equal(connectedLater(before, signed), null)
  assert.equal(newAccount(signed, signed), null)
  const cancelled = { models, signIn: { status: 'signing-in' as const, provider: 'openai-codex', lines: [] } }
  assert.equal(newAccount(cancelled, signed), null)
  assert.equal(newAccount(before, { models, signIn: { status: 'signed-in', problem: { code: 'failed', provider: 'openai-codex', message: 'failed' } } }), null)
  assert.equal(newAccount({ ...before, signIn: { ...before.signIn, chat: true } },
    { models, signIn: { status: 'signed-in', chatLogin: { provider: 'openai-codex', outcome: 'completed', failure: 'repair' } } }), null)
})

test('checking again after a committed login confirms just that account, not an unrelated provider', () => {
  const models = slice(['anthropic', 'openai-codex'])
  const before = { models, signIn: { status: 'signed-out' as const,
    problem: { code: 'catalog' as const, provider: 'openai-codex', message: 'Check again' } } }
  const confirmed = { models, signIn: { status: 'signed-in' as const } }
  assert.equal(newAccount(before, confirmed)?.id, 'openai-codex')
  assert.equal(newAccount(before, { ...confirmed, models: slice(['anthropic']) }), null)
  assert.equal(newAccount(confirmed, { ...confirmed, models: structuredClone(models) }), null)
})

test('launcher models belong to their account even when Pi uses another runtime provider', () => {
  const launch = { models: slice(['launcher'], ['launcher']) }
  launch.models.models[0] = { ...launch.models.models[0]!, accountId: 'launcher', provider: 'internal' }
  assert.equal(newAccount({ models: slice([]) }, launch)?.id, 'launcher')
  assert.equal(connectedLater({ models: slice([]) }, launch), 'launcher')
})

test('the provider that gave Hobkin its first usable model is the news, and nothing else is', () => {
  const none = { models: slice([]) }
  const codex = { models: slice(['openai-codex']) }
  const both = { models: slice(['openai-codex', 'anthropic']) }

  assert.equal(connectedLater(none, codex), 'openai-codex')
  assert.equal(connectedLater(none, both), 'anthropic', "two at once: the first in Pi's order")
  // A second provider while one already answers: Connect a model was not up.
  assert.equal(connectedLater(codex, both), null)
  assert.equal(connectedLater(none, none), null)
  // The first slice the host sends is where things stand, not news.
  assert.equal(connectedLater({ models: null }, codex), null)
})

test('the window offers advice once per usable connection, even with saved choices, without resetting tiers', async () => {
  const hostStore = createStore<HostState>(() => ({ ...initialHostState, home: '/test', epoch: 1, link: 'open',
    snapshotReady: true, model: 'live', messages: [{ id: '1', role: 'user', content: 'Earlier conversation' }] }))
  const calls: string[] = []
  const pending = Promise.withResolvers<{ set: false; why: 'chosen' }>()
  readViews({
    'app/view-store.ts': { useView: { getState: () => ({ screen: 'home' }) } },
    'features/onboarding/store.ts': { useSetup: { getState: () => ({ open: false }) } },
    'features/chat/availability.ts': { needsSignInCanvas: () => true },
    'lib/host/index.ts': { hostStore, useHost: () => null, runCommand: (name: string) => { calls.push(name); return pending.promise } },
  })
  const { useFirstModelsNote } = await import('../src/features/signin/first-models.ts')
  const { useFirstVisit } = await import('../src/features/onboarding/welcome.ts')
  hostStore.setState({ models: slice([]) })
  assert.equal(useFirstVisit.getState(), null)
  hostStore.setState({ models: slice(['openai-codex']) })
  assert.equal(useFirstVisit.getState()?.account?.id, 'openai-codex')
  assert.equal(useFirstModelsNote.getState().state, 'asking')
  pending.resolve({ set: false, why: 'chosen' })
  await pending.promise
  assert.equal(useFirstModelsNote.getState().state, 'idle')
  assert.equal(useFirstVisit.getState()?.first, false)
  useFirstVisit.setState(null, true)
  hostStore.setState({ models: slice(['openai-codex']) })
  assert.equal(useFirstVisit.getState(), null)
  hostStore.setState({ signIn: { status: 'signing-in', provider: 'openai-codex', finishing: true, lines: [] } })
  assert.equal(useFirstVisit.getState(), null)
  hostStore.setState({ signIn: { status: 'signed-in' } })
  assert.equal(useFirstVisit.getState()?.account?.id, 'openai-codex')
  hostStore.setState({ models: slice(['openai-codex', 'anthropic']) })
  assert.equal(useFirstVisit.getState()?.account?.id, 'anthropic')
  assert.equal(useFirstVisit.getState()?.lastUser, '1')
  hostStore.setState({ messages: [{ id: '2', role: 'user', content: 'Another question' }] })
  assert.equal(useFirstVisit.getState(), null)
  hostStore.setState({ models: slice(['openai-codex']) })
  hostStore.setState({ models: slice(['openai-codex', 'anthropic']) })
  assert.equal(useFirstVisit.getState()?.account?.id, 'anthropic')
  hostStore.setState({ epoch: 2, models: slice([]) })
  assert.equal(useFirstVisit.getState(), null)
  hostStore.setState({ epoch: 3, models: slice(['openai-codex']) })
  assert.equal(useFirstVisit.getState(), null)
  assert.deepEqual(calls, ['tiers.first'])
})

test('a provider that turns connected without a model Pi lists for it is not the news', () => {
  const none = { models: slice([]) }
  const keyOnly: ModelsState = { providers: [provider('anthropic', true), provider('openai-codex', true)], models: [{ id: 'm', provider: 'openai-codex', name: 'M', thinking: ['off'], contextWindow: null }] }

  assert.equal(connectedLater(none, { models: keyOnly }), 'openai-codex')
})

test('chat sign-in never chooses first models while access refreshes or once it completes', () => {
  const chat: SignInState = { status: 'signing-in', provider: 'openai-codex', chat: true, finishing: true, lines: [] }
  const completed: SignInState = { status: 'signed-in', chatLogin: { provider: 'openai-codex', outcome: 'completed' } }
  const none = { models: slice([]) }
  const codex = { models: slice(['openai-codex']) }

  assert.equal(connectedLater({ ...none, signIn: chat }, { ...codex, signIn: chat }), null)
  assert.equal(connectedLater({ ...none, signIn: chat }, { ...codex, signIn: completed }), null)
  assert.equal(connectedLater({ ...none, signIn: { status: 'signing-in', provider: 'openai-codex', lines: [] } }, codex), 'openai-codex')
})
