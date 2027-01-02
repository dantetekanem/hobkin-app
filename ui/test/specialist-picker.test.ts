import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SPECIALIST_ID, type SpecialistSettings } from '#shared/tiers/specialists.ts'
import { MOST_TIER_MODELS, type ModelChoice, type TierModel } from '#shared/tiers/tiers.ts'
import { changePicked, freeId, listedModels, otherModels, pickerCatalog, pickerProviders, specialistsChange, specialtyProblem, withRole } from '../src/features/tiers/specialist-picker.ts'

const sol: ModelChoice = { id: 'openai/sol', name: 'Sol', provider: 'OpenAI', efforts: ['low', 'medium', 'high'] }
const luna: ModelChoice = { id: 'openai/luna', name: 'Luna', provider: 'OpenAI', efforts: ['low'] }
const plain: ModelChoice = { id: 'local/plain', name: 'Plain', provider: 'Local', efforts: [] }
const opus: ModelChoice = { id: 'claude-code/opus', name: 'opus', provider: 'Claude Code', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
const neon: ModelChoice = { id: 'antigravity/gemini-4-neon', name: 'Gemini 4 Neon', provider: 'Antigravity', efforts: ['xhigh'] }
const CATALOG = [sol, luna, plain, opus, neon]

const onSol: TierModel = { engine: 'pi', model: 'openai/sol', effort: 'high' }
const onOpus: TierModel = { engine: 'claude', model: 'opus', effort: 'high' }
const onNeon: TierModel = { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }

test('several models are picked on the engine that runs each, at high or the nearest level they have', () => {
  const picked = [sol, opus, neon, plain].reduce<TierModel[]>((models, choice) => changePicked(models, { do: 'toggle', choice }), [])
  assert.deepEqual(picked, [onSol, onOpus, onNeon, { engine: 'pi', model: 'local/plain', effort: 'off' }])
  assert.deepEqual(changePicked(picked, { do: 'toggle', choice: opus }).map(({ model }) => model), ['openai/sol', 'gemini-4-neon', 'local/plain'])
})

test('each picked model keeps an effort of its own, and only one it supports', () => {
  const picked = changePicked([onSol, onOpus], { do: 'effort', choice: opus, effort: 'max' })
  assert.deepEqual(picked, [onSol, { ...onOpus, effort: 'max' }])
  const same = [onSol]
  assert.equal(changePicked(same, { do: 'effort', choice: sol, effort: 'max' }), same)
  assert.equal(changePicked(same, { do: 'effort', choice: opus, effort: 'low' }), same, 'a model that is not picked takes no effort')
})

test('the preferred model is first, and the others keep their order', () => {
  assert.deepEqual(changePicked([onSol, onOpus, onNeon], { do: 'prefer', choice: neon }), [onNeon, onSol, onOpus])
})

test('one model replaces the other where only one is allowed, keeping its effort when it can', () => {
  const medium: TierModel[] = [{ engine: 'pi', model: 'openai/sol', effort: 'medium' }]
  assert.equal(changePicked(medium, { do: 'only', choice: sol }), medium, 'the chosen one cannot be taken off')
  assert.deepEqual(changePicked(medium, { do: 'only', choice: luna }), [{ engine: 'pi', model: 'openai/luna', effort: 'low' }])
})

test('the list holds the whole catalog in the order it was given, the current models first', () => {
  const many = Array.from({ length: 400 }, (_, at): ModelChoice => ({ id: `big/${(at * 7) % 400}`, name: `Model ${(at * 7) % 400}`, provider: 'Big', efforts: ['low'] }))
  const groups = listedModels([...CATALOG, ...many], { current: [opus.id, sol.id], provider: null, search: '', only: null })
  assert.deepEqual(groups.map(({ provider, models }) => [provider, models.length]), [[null, 2], ['OpenAI', 1], ['Local', 1], ['Antigravity', 1], ['Big', 400]])
  assert.deepEqual(groups[0]!.models, [opus, sol])
  assert.deepEqual(groups.at(-1)!.models, many)
})

test('Newest first sorts across providers, keeps the saved preference pinned and puts undated routes last', () => {
  const old = { ...sol, id: 'openai-codex/gpt-6-sol' }
  const latest = { ...sol, id: 'openai-codex/gpt-6.3-astra' }
  const catalog = [old, plain, neon, opus, latest]
  const { choices } = pickerCatalog(catalog, [])
  const groups = listedModels(choices, { current: [old.id], provider: null, search: '', only: null, newest: true })
  assert.deepEqual(groups.map(group => group.models.map(model => model.id)), [[old.id], [latest.id, neon.id], [plain.id, opus.id]])
  assert.deepEqual(listedModels(choices, { current: [], provider: 'OpenAI', search: '', only: null, newest: true })[0]?.models.map(m => m.id), [latest.id, old.id])
  assert.deepEqual(listedModels(choices, { current: [], provider: null, search: '', only: [old.id, latest.id], newest: true })[0]?.models.map(m => m.id), [old.id, latest.id])
  assert.deepEqual(catalog, [old, plain, neon, opus, latest])
})

test('a search, a provider and the selected-only list narrow the same catalog together', () => {
  const ids = (look: Partial<Parameters<typeof listedModels>[1]>) =>
    listedModels(CATALOG, { current: [sol.id], provider: null, search: '', only: null, ...look }).flatMap(({ models }) => models.map(({ id }) => id))
  assert.deepEqual(ids({ search: 'claude' }), [opus.id])
  assert.deepEqual(ids({ provider: 'OpenAI' }), [sol.id, luna.id])
  assert.deepEqual(ids({ provider: 'OpenAI', search: 'luna' }), [luna.id])
  assert.deepEqual(ids({ only: [neon.id, sol.id] }), [neon.id, sol.id])
  assert.deepEqual(ids({ only: [neon.id, sol.id], search: 'neon' }), [neon.id])
  assert.deepEqual(pickerProviders(CATALOG), [{ name: 'OpenAI', count: 2 }, { name: 'Local', count: 1 }, { name: 'Claude Code', count: 1 }, { name: 'Antigravity', count: 1 }])
})

test('a saved model the catalog has not got stays in the list, so it can be seen and removed', () => {
  const gone: TierModel = { engine: 'pi', model: 'old/retired', effort: 'medium' }
  const { choices, missing } = pickerCatalog(CATALOG, [onSol, gone])
  assert.deepEqual(choices.map(({ released: _date, ...choice }) => choice), [...CATALOG, { id: 'old/retired', name: 'retired', provider: 'old', efforts: ['medium'] }])
  assert.deepEqual([...missing], ['old/retired'])
  assert.deepEqual(changePicked([onSol, gone], { do: 'toggle', choice: choices.at(-1)! }), [onSol])
})

test('a card names the other models in a few words', () => {
  assert.equal(otherModels([onSol], CATALOG), 'Only this model')
  assert.equal(otherModels([onSol, onOpus, onNeon], CATALOG), 'Also: opus, Gemini 4 Neon')
  assert.equal(otherModels([onSol, onOpus, onNeon, onSol], CATALOG), 'Also: opus, Gemini 4 Neon +1')
})

const SAVED: SpecialistSettings = {
  mode: 'specialists',
  balance: false,
  roles: [{ id: 'lead', label: 'Team lead', models: [onSol] }, { id: 'coding', label: 'Coding', models: [onNeon, onSol] }],
}

test('a role’s models are replaced in place, and a new specialty goes last', () => {
  assert.deepEqual(withRole(SAVED, { ...SAVED.roles[0]!, models: [onSol] }), SAVED)
  const added = withRole(SAVED, { id: 'maps', label: 'Maps', models: [onOpus] })
  assert.deepEqual(added.roles.map(({ id }) => id), ['lead', 'coding', 'maps'])
  assert.deepEqual(SAVED.roles.length, 2)
})

test('only a real change is sent, and it carries the whole settings', () => {
  assert.equal(specialistsChange(SAVED, structuredClone(SAVED)), null)
  // The host may answer with its keys in another order, and that is no change.
  const reordered = { roles: SAVED.roles.map(({ models, label, id }) => ({ models: models.map(({ effort, model, engine }) => ({ effort, model, engine }) as TierModel), label, id })), balance: false, mode: 'specialists' as const }
  assert.equal(specialistsChange(SAVED, reordered), null)
  const back = { ...SAVED, mode: 'tiers' as const }
  assert.deepEqual(specialistsChange(SAVED, back), back, 'the specialists stay saved while the tiers are in use')
})

test('a new specialty needs a name nobody has, and room', () => {
  assert.match(specialtyProblem('  ', SAVED.roles, 32)!, /name/i)
  assert.match(specialtyProblem(' coding ', SAVED.roles, 32)!, /already/)
  assert.match(specialtyProblem('Maps', SAVED.roles, 2)!, /2/)
  assert.equal(specialtyProblem('Maps', SAVED.roles, 32), null)
})

test('a new specialty never takes the id of another, such as the team lead’s', () => {
  assert.equal(freeId('maps', SAVED.roles), 'maps')
  assert.equal(freeId('lead', SAVED.roles), 'lead-2')
  const long = 'a'.repeat(48)
  const next = freeId(long, [...SAVED.roles, { id: long, label: 'A', models: [onSol] }])
  assert.match(next, SPECIALIST_ID)
  assert.notEqual(next, long)
})

test('a role holds as many models as Hobkin saves, and no more', () => {
  const many = Array.from({ length: MOST_TIER_MODELS + 1 }, (_, at): ModelChoice => ({ ...sol, id: `openai/${at}` }))
  const full = many.reduce<TierModel[]>((models, choice) => changePicked(models, { do: 'toggle', choice }), [])
  assert.equal(full.length, MOST_TIER_MODELS)
  assert.equal(changePicked(full, { do: 'toggle', choice: many[0]! }).length, MOST_TIER_MODELS - 1)
})
