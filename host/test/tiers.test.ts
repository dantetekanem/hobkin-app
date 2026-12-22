import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyHostTiers, readHostTiers } from '../src/tiers.ts'
import { temporaryDirectory } from './support.ts'

/** A home as hobkin makes one, with a chat model and a checks model. */
async function home(t: Parameters<typeof temporaryDirectory>[0]): Promise<string> {
  const root = temporaryDirectory(t)
  const { initialize } = await import('hobkin/src/cli/config.mjs')
  initialize(root, { cwd: root })
  const file = join(root, 'config.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...config, main: { ...config.main, model: 'fake/chat', effort: 'high' }, background: { harness: 'pi', model: 'fake/checks', effort: 'low' } }))
  return root
}

/** Pi's catalog with one more model in it, which offers every thinking level but xhigh. */
const catalog = {
  getModel: (provider: string, id: string) => (provider === 'fake' && id === 'strong' ? { provider, id, reasoning: true } : undefined),
}

test("the window reads hobkin's own tiers: the chat's model, each tier as it runs now, and the review's two tiers", async (t) => {
  const root = await home(t)
  const { slots, ...runTiers } = await readHostTiers(root)
  assert.deepEqual(slots?.fast.write, { engine: 'pi', model: 'fake/checks', effort: 'low', follows: 'tier', runs: true })
  assert.deepEqual(runTiers, {
    lead: { model: 'fake/chat', effort: 'high' },
    tiers: {
      fast: { model: 'fake/checks', effort: 'low', follows: 'background' },
      mid: { model: 'fake/chat', effort: 'high', follows: 'main' },
      high: { model: 'fake/chat', effort: 'high', follows: 'main' },
      max: { model: 'fake/chat', effort: 'high', follows: 'main' },
    },
    review: { reviewer: 'high', quick: 'fast' },
  })
})

test('a change is saved by hobkin in its config.json and read back, and a refused one saves nothing', async (t) => {
  const root = await home(t)
  const saved = await applyHostTiers(root, { tiers: { high: { model: 'fake/strong', effort: 'high' } }, review: { reviewer: 'max' } }, catalog)
  assert.deepEqual(saved.tiers.high, { model: 'fake/strong', effort: 'high', follows: null })
  assert.deepEqual(saved.review, { reviewer: 'max', quick: 'fast' })
  assert.deepEqual(saved, await readHostTiers(root))
  const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
  assert.deepEqual([config.tiers, config.review], [{ high: { model: 'fake/strong', effort: 'high' } }, { reviewer: 'max', quick: 'fast' }])

  const before = readFileSync(join(root, 'config.json'), 'utf8')
  await assert.rejects(applyHostTiers(root, { tiers: { mid: { model: 'fake/missing', effort: 'low' } }, review: { quick: 'mid' } }, catalog), /not installed/)
  assert.equal(readFileSync(join(root, 'config.json'), 'utf8'), before)
  // Following again: the tier has no setting of its own any more.
  assert.deepEqual((await applyHostTiers(root, { tiers: { high: null } }, catalog)).tiers.high, { model: 'fake/chat', effort: 'high', follows: 'main' })
})

test('the window saves role patches without changing runs; the very next child sees its new favorite', async (t) => {
  const root = await home(t)
  const user = temporaryDirectory(t)
  const file = join(user, '.pi', 'agent', 'pi-extended-teams', 'settings.json')
  const before = await readHostTiers(root, user)
  const read = { engine: 'claude', model: 'haiku', effort: 'low' } as const
  const write = { engine: 'pi', model: 'fake/strong', effort: 'high' } as const
  const saved = await applyHostTiers(root, { slots: { fast: { read, write } } }, catalog, user)
  assert.deepEqual(saved.tiers, before.tiers)
  assert.deepEqual(saved.lead, before.lead)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')).slots, { fast: { read, write } })
  assert.deepEqual(saved.slots?.fast.write, { ...write, follows: null, runs: true })
  assert.equal(saved.slots?.fast.read.engine, 'claude')
  assert.equal(saved.slots?.fast.read.runs, false)
  assert.match(saved.slots?.fast.read.runs === false ? saved.slots.fast.read.needs : '', /process transport.*2.8.1/)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).favoriteModels['read-collect'].harness, 'hobkin-haiku-low')
  await assert.rejects(applyHostTiers(root, { slots: { fast: { read: null, write: { ...write, model: 'unavailable/api' } } } }, catalog, user), /not installed/)
  assert.deepEqual(await readHostTiers(root, user), saved)
  const reset = await applyHostTiers(root, { slots: { fast: { write: null } } }, catalog, user)
  assert.deepEqual(reset.slots?.fast.write, { ...saved.slots?.fast.read, follows: 'read' })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).favoriteModels['write-patch'].harness, 'hobkin-haiku-low')
  assert.deepEqual(await applyHostTiers(root, { slots: { fast: { read: null } } }, catalog, user), before)
})

test('only rebinding that exact slot replaces a personal favorite', async (t) => {
  const root = await home(t)
  const user = temporaryDirectory(t)
  const file = join(user, '.pi', 'agent', 'pi-extended-teams', 'settings.json')
  const pi = { engine: 'pi', model: 'fake/strong', effort: 'high' } as const
  const apply = (slots: NonNullable<Parameters<typeof applyHostTiers>[1]['slots']>) => applyHostTiers(root, { slots }, catalog, user)
  await apply({ fast: { read: pi } })
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  settings.favoriteModels['read-collect'].harness = 'personal'
  settings.externalHarnesses = { personal: { kind: 'claude' } }
  writeFileSync(file, JSON.stringify(settings))
  assert.equal((await apply({ mid: { write: pi } })).slots?.fast.read.engine, 'external')
  assert.equal((await apply({ fast: { read: pi } })).slots?.fast.read.engine, 'pi')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).externalHarnesses, settings.externalHarnesses)
})

test('a broken teams projection reports the problem once without refusing the config save', async (t) => {
  const root = await home(t)
  const user = temporaryDirectory(t)
  const folder = join(user, '.pi', 'agent', 'pi-extended-teams')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, 'settings.json')
  writeFileSync(file, '{broken')
  const write = { engine: 'claude', model: 'opus', effort: 'max' } as const
  for (let turn = 0; turn < 2; turn++) {
    const saved = await applyHostTiers(root, { slots: { max: { write } } }, catalog, user)
    const slot = saved.slots?.max.write
    assert.match(slot?.runs === false ? slot.needs : '', /not valid JSON/)
  }
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')).slots, { max: { write } })
  assert.equal(readFileSync(file, 'utf8'), '{broken')
  assert.equal(readFileSync(join(root, 'runtime', 'client-notices.jsonl'), 'utf8').trim().split('\n').length, 1)
})

test('the models a tier offers are saved beside its own, and Antigravity ones need a package that runs them', async (t) => {
  const root = await home(t)
  const user = temporaryDirectory(t)
  assert.equal((await readHostTiers(root)).models, undefined, 'a home with nowhere to keep them offers none')
  const saved = await applyHostTiers(root, { models: { mid: [{ engine: 'claude', model: 'opus', effort: 'high' }, { engine: 'pi', model: 'fake/strong', effort: 'high' }] } }, catalog, user)
  assert.deepEqual(saved.models, {
    fast: [], high: [], max: [],
    mid: [{ name: 'opus', engine: 'claude', model: 'opus', effort: 'high' }, { name: 'strong', engine: 'pi', model: 'fake/strong', effort: 'high' }],
  })
  assert.deepEqual(saved, await readHostTiers(root, user))

  const neon = { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' } as const
  const antigravityModels = async () => [{ id: 'gemini-4-neon', name: 'Neon', efforts: ['xhigh'], explicitEfforts: ['xhigh'] }] as const
  await assert.rejects(applyHostTiers(root, { models: { mid: [neon] } }, catalog, user, undefined, { antigravityModels }), /pi-extended-teams package/)
  assert.deepEqual(await readHostTiers(root, user), saved)
})
