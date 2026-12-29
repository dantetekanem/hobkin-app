import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ModelsState } from '#shared/protocol/models.ts'
import type { HostTiers, TiersChange } from '#shared/tiers/tiers.ts'
import { neverChosen, setFirstModels, type FirstDefaults, saveDefaults } from '../src/first-models.ts'
import { applyHostTiers, readGuardedHostTiers, readHostTiers } from '../src/tiers.ts'
import { HomeOwner } from '../src/owner.ts'
import { temporaryDirectory } from './support.ts'

// What Hobkin's config holds on a new home: nothing named for the chat, the checks or a tier.
const NEW_HOME: HostTiers = {
  lead: { model: null, effort: 'medium' },
  tiers: {
    fast: { model: null, effort: 'medium', follows: 'background' },
    mid: { model: null, effort: 'medium', follows: 'main' },
    high: { model: null, effort: 'medium', follows: 'main' },
    max: { model: null, effort: 'medium', follows: 'main' },
  },
  review: { reviewer: 'high', quick: 'fast' },
}

const ALL = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const CODEX: ModelsState = {
  providers: [{ id: 'openai-codex', name: 'OpenAI Codex', signIn: { label: 'Sign in', subscription: true }, connected: true, connectedBy: 'sign-in', defaultModel: 'gpt-6.1-sol' }],
  models: [
    { id: 'gpt-6-luna', provider: 'openai-codex', name: 'GPT-6 Luna', thinking: ALL, contextWindow: null, cost: { input: 0.1, output: 0.5 } },
    { id: 'gpt-6.1-sol', provider: 'openai-codex', name: 'GPT-6.1 Sol', thinking: ALL.slice(1), contextWindow: null, cost: { input: 2, output: 10 } },
  ],
}

/** The host as `setFirstModels` sees it, keeping what it was asked to save. */
function fakeHost(tiers: HostTiers, models: ModelsState = CODEX) {
  const calls: string[] = []
  const saved: { main?: [string, string]; checks?: [string, string]; tiers?: TiersChange } = {}
  return {
    calls,
    saved,
    deps: {
      models: async () => {
        calls.push('models')
        return models
      },
      tiers: async () => tiers,
      commit: async ({ lead, checks, tiers }: FirstDefaults) => {
        calls.push('commit')
        saved.main = [lead.model, lead.effort]
        saved.checks = [checks.model, checks.effort]
        saved.tiers = { tiers }
        return { applied: true }
      },
    },
  }
}

test("a new home gets Hobkin's model, the checks' and every tier from the account, the chat's first, and hears what was set", async () => {
  const host = fakeHost(NEW_HOME)
  const answer = await setFirstModels(host.deps)

  assert.deepEqual(host.calls, ['models', 'commit'])
  assert.deepEqual(host.saved.main, ['openai-codex/gpt-6.1-sol', 'medium'])
  assert.deepEqual(host.saved.checks, ['openai-codex/gpt-6.1-sol', 'medium'], 'the mid pick')
  assert.deepEqual(host.saved.tiers, {
    tiers: {
      fast: { model: 'openai-codex/gpt-6-luna', effort: 'low' },
      mid: { model: 'openai-codex/gpt-6.1-sol', effort: 'medium' },
      high: { model: 'openai-codex/gpt-6.1-sol', effort: 'high' },
      max: { model: 'openai-codex/gpt-6.1-sol', effort: 'max' },
    },
  })
  assert.ok(answer.set)
  assert.deepEqual(answer.provider, { id: 'openai-codex', name: 'OpenAI Codex' })
  assert.deepEqual(answer.lead, { model: 'openai-codex/gpt-6.1-sol', name: 'GPT-6.1 Sol', effort: 'medium' })
  assert.equal(answer.tiers.fast.name, 'GPT-6 Luna')
})

test('before a first login the owner has no startup to join and must not open or read a new home', async t => {
  const root = join(temporaryDirectory(t), 'empty')
  const owner = new HomeOwner({ root, real: false, live: true, onChange() {}, onSessionEvent() {} })
  assert.deepEqual(await owner.firstModels(async () => { throw Error('unexpected discovery') }), { set: false, why: 'no-model' })
})

test('first defaults reuse an exact live match, reject a different effort and never target a replacement chat', async t => {
  const { initialize, loadConfig } = await import('hobkin/src/cli/config.mjs')
  for (const path of ['match', 'wrong effort', 'replaced', 'replaced after save']) {
    const root = temporaryDirectory(t)
    const config = initialize(root, { cwd: root })
    const model = CODEX.models[1]!
    const calls: string[] = []
    const session = {
      model, thinkingLevel: path === 'wrong effort' ? 'low' : 'medium',
      modelCatalog: async () => { calls.push('catalog'); return { getModel: () => model } },
      apply: async () => { calls.push('apply'); return { model: 'openai-codex/gpt-6.1-sol', effort: 'low' } },
    }
    const runtime = { main: session }
    const app = { config, runtime, refresh: async () => {
      calls.push('refresh')
      if (path === 'replaced after save') runtime.main = { ...session }
    } }
    const owner = new HomeOwner({ root, real: false, live: true, onChange() {}, onSessionEvent() {} })
    Object.assign(owner, { app, main: session, state: { state: 'live' } })
    const result = owner.firstModels(async () => {
      if (path === 'replaced') runtime.main = { ...session }
      return CODEX
    })
    if (path === 'replaced') {
      await assert.rejects(result, /conversation changed/)
      assert.equal(loadConfig(root).main.model, null)
      assert.deepEqual(calls, [])
    } else {
      const answer = await result
      assert.ok(answer.set)
      assert.equal(answer.applied, path === 'match')
      assert.equal(loadConfig(root).main.effort, 'medium')
      assert.deepEqual(calls, path === 'wrong effort' ? ['catalog', 'apply', 'refresh'] : ['refresh'])
    }
  }
})

test("a provider connected later, outside the setup, gives a new home Pi's default for it everywhere, each level kept", async () => {
  const host = fakeHost(NEW_HOME)
  const answer = await setFirstModels(host.deps, 'openai-codex')

  assert.deepEqual(host.calls, ['models', 'commit'])
  assert.deepEqual(host.saved.main, ['openai-codex/gpt-6.1-sol', 'medium'])
  assert.deepEqual(host.saved.checks, ['openai-codex/gpt-6.1-sol', 'medium'])
  const onDefault = { model: 'openai-codex/gpt-6.1-sol', effort: 'medium' }
  assert.deepEqual(host.saved.tiers, { tiers: { fast: onDefault, mid: onDefault, high: onDefault, max: onDefault } })
  assert.ok(answer.set)
  assert.equal(answer.tiers.fast.name, 'GPT-6.1 Sol')
})

test('a model chosen before, for the chat, the checks or any tier, is never overwritten', async () => {
  const chat = { ...NEW_HOME, lead: { model: 'anthropic/claude-opus-5-5', effort: 'high' as const } }
  const checks = { ...NEW_HOME, tiers: { ...NEW_HOME.tiers, fast: { model: 'anthropic/claude-haiku-5-5', effort: 'low' as const, follows: 'background' as const } } }
  const tier = { ...NEW_HOME, tiers: { ...NEW_HOME.tiers, max: { model: 'anthropic/claude-fable-5', effort: 'max' as const, follows: null } } }

  for (const chosen of [chat, checks, tier]) {
    const host = fakeHost(chosen)
    assert.deepEqual(await setFirstModels(host.deps), { set: false, why: 'chosen' })
    assert.deepEqual(await setFirstModels(host.deps, 'openai-codex'), { set: false, why: 'chosen' })
    assert.deepEqual(host.calls, [], 'nothing is read of Pi or saved')
  }
})

test('with no account Pi can use, nothing is set', async () => {
  const host = fakeHost(NEW_HOME, { providers: [{ ...CODEX.providers[0]!, connected: false }], models: [] })
  assert.deepEqual(await setFirstModels(host.deps), { set: false, why: 'no-model' })
  assert.deepEqual(await setFirstModels(host.deps, 'openai-codex'), { set: false, why: 'no-model' })
  assert.deepEqual(host.calls, ['models', 'models'])
})

test("Hobkin's own config tells a new home from one where a model was chosen", async (t) => {
  const root = temporaryDirectory(t)
  const { initialize } = await import('hobkin/src/cli/config.mjs')
  initialize(root, { cwd: root })
  assert.equal(neverChosen(await readHostTiers(root)), true, 'as Hobkin makes a home')

  // A tier given a model of its own.
  const catalog = { getModel: (provider: string, id: string) => (provider === 'fake' && id === 'strong' ? { provider, id, reasoning: true } : undefined) }
  await applyHostTiers(root, { tiers: { high: { model: 'fake/strong', effort: 'high' } } }, catalog)
  assert.equal(neverChosen(await readHostTiers(root)), false)
  await applyHostTiers(root, { tiers: { high: null } }, catalog)
  assert.equal(neverChosen(await readHostTiers(root)), true, 'following again names nothing')

  // The chat's model, or the checks', as Hobkin's own settings save them.
  const file = join(root, 'config.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...config, main: { ...config.main, model: 'fake/chat' } }))
  assert.equal(neverChosen(await readHostTiers(root)), false)
  writeFileSync(file, JSON.stringify({ ...config, background: { ...config.background, model: 'fake/checks' } }))
  assert.equal(neverChosen(await readHostTiers(root)), false)
})

test('a failed defaults commit leaves no partial choice, and a retry saves all six without claiming live application', async t => {
  const root = temporaryDirectory(t)
  const { initialize, loadConfig } = await import('hobkin/src/cli/config.mjs')
  const before = initialize(root, { cwd: root })
  const deps = {
    tiers: () => readGuardedHostTiers(root),
    models: async () => CODEX,
    commit: async (change: FirstDefaults, observed: HostTiers) => {
      await saveDefaults(root, change, observed)
      return { applied: false }
    },
  }
  await assert.rejects(setFirstModels({ ...deps, commit: (change, observed) =>
    deps.commit({ ...change, checks: { ...change.checks, effort: 'bad' as never } }, observed) }))
  assert.deepEqual(loadConfig(root), before)
  const result = await setFirstModels(deps)
  assert.ok(result.set && !result.applied)
  const after = loadConfig(root)
  assert.ok(after.main.model && after.background?.model)
  assert.equal(Object.keys(after.tiers as object).length, 4)
  assert.deepEqual(await setFirstModels(deps), { set: false, why: 'chosen' })
})

test('a later choice wins over stale discovery, including a launcher pick', async t => {
  const root = temporaryDirectory(t)
  const { initialize, updateConfig, loadConfig } = await import('hobkin/src/cli/config.mjs')
  initialize(root, { cwd: root })
  const before = await readGuardedHostTiers(root)
  const launcher = { providers: [{ id: 'launcher', name: 'Work', connected: true }], models: [{ ...CODEX.models[0]!, accountId: 'launcher' }] }
  const commit = async (change: FirstDefaults, observed: HostTiers) => {
    await saveDefaults(root, change, observed)
    return { applied: true }
  }
  const answer = await setFirstModels({ tiers: async () => before, models: async () => launcher, commit })
  assert.ok(answer.set)
  assert.equal(loadConfig(root).main.model, 'openai-codex/gpt-6-luna')
  const chosen = updateConfig(root, current => ({ ...current, main: { ...current.main, model: 'user/chosen' } }))
  await assert.rejects(setFirstModels({ tiers: async () => before, models: async () => CODEX, commit }), /changed/)
  assert.deepEqual(loadConfig(root), chosen)
})
