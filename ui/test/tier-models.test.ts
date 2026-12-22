import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelChoice, TierModel } from '#shared/tiers/tiers.ts'
import { addable, antigravityModelChoices, choiceId, modelWords, modelsChange, offered, tierModel, tradePlaces, type Own, type TierModels } from '../src/features/tiers/tier-models.ts'

const pi: ModelChoice = { id: 'openai/sol', name: 'Sol', provider: 'OpenAI', efforts: ['low', 'medium', 'high'] }
const opus: ModelChoice = { id: 'claude-code/opus', name: 'opus', provider: 'Claude Code', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
const neon: ModelChoice = { id: 'antigravity/gemini-4-neon', name: 'Gemini 4 Neon', provider: 'Antigravity', efforts: ['high', 'xhigh'] }
const CHOICES = [pi, opus, neon]

const onClaude: TierModel = { engine: 'claude', model: 'opus', effort: 'high' }
const onAntigravity: TierModel = { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }
const own: Own = { model: 'openai/sol', effort: 'medium' }
const SAVED: TierModels = { fast: [], mid: [{ ...onClaude, name: 'opus' }, { ...onAntigravity, name: 'neon' }], high: [], max: [] }
const always = (setting: Own) => () => setting

test('a choice becomes a model on the engine that runs it, at the nearest level it has', () => {
  assert.deepEqual(tierModel(pi, 'max'), { engine: 'pi', model: 'openai/sol', effort: 'high' })
  assert.deepEqual(tierModel(opus, 'minimal'), { engine: 'claude', model: 'opus', effort: 'low' })
  assert.deepEqual(tierModel(neon, 'medium'), { engine: 'antigravity', model: 'gemini-4-neon', effort: 'high' })
  assert.deepEqual([tierModel(pi, 'low'), onClaude, onAntigravity].map(choiceId), CHOICES.map(({ id }) => id))
})

test('a tier offers what the draft lists, never the model it runs by itself', () => {
  assert.deepEqual(offered(SAVED, {}, 'mid', own), [onClaude, onAntigravity])
  assert.deepEqual(offered(SAVED, {}, 'mid', { model: 'claude-code/opus', effort: 'high' }), [onAntigravity])
  assert.deepEqual(offered(SAVED, { mid: [onAntigravity] }, 'mid', own), [onAntigravity])
  assert.deepEqual(offered(undefined, {}, 'mid', own), [])
})

test('only a model the tier has not got can be added', () => {
  assert.deepEqual(addable(CHOICES, [onClaude], own), [neon])
})

test('a model picked from the list as the tier’s own trades places with the one it replaces', () => {
  assert.deepEqual(tradePlaces([onAntigravity, onClaude], opus, own, CHOICES), [onAntigravity, { engine: 'pi', model: 'openai/sol', effort: 'medium' }])
  assert.equal(tradePlaces([onAntigravity], opus, own, CHOICES), null, 'a model that was not in the list replaces the old one')
  assert.equal(tradePlaces([onClaude], opus, { model: null, effort: null }, CHOICES), null)
})

test('a list is saved when it changed, or when the own model it starts with did', () => {
  const same = always(own)
  assert.equal(modelsChange(SAVED, {}, same, same), null)
  assert.equal(modelsChange(SAVED, { mid: [onClaude, onAntigravity] }, same, same), null, 'put back as it was')
  assert.deepEqual(modelsChange(SAVED, { mid: [onClaude], high: [onClaude] }, same, same), { mid: [onClaude], high: [onClaude] })
  assert.deepEqual(modelsChange(SAVED, { mid: [] }, same, same), { mid: [] })
  assert.deepEqual(modelsChange(SAVED, {}, same, always({ model: 'openai/sol', effort: 'high' })), { mid: [onClaude, onAntigravity] }, 'a tier that offers nothing gets no list')
  assert.equal(modelsChange(undefined, { mid: [onClaude] }, same, same), null, 'a host that keeps no lists is sent none')
})

test('a model the window cannot name is said by its id and engine', () => {
  assert.deepEqual(modelWords(onAntigravity, CHOICES), { name: 'Gemini 4 Neon', from: 'Antigravity' })
  assert.deepEqual(modelWords(onAntigravity, []), { name: 'gemini-4-neon', from: 'Antigravity' })
  assert.deepEqual(modelWords({ engine: 'pi', model: 'private/team/large', effort: 'low' }, []), { name: 'team/large', from: 'private' })
})

test('an Antigravity model can be added only with a package that runs it, a signed-in CLI and levels of its own', () => {
  const models = [
    { id: 'default', name: 'Account default', efforts: ['xhigh'], explicitEfforts: ['xhigh'] },
    { id: 'orchestrator', name: 'Orchestrator', efforts: [] },
    { id: 'unproven', name: 'Unproven', efforts: ['xhigh'] },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['high', 'xhigh'], explicitEfforts: ['xhigh'] },
  ] as const
  const supported = { supported: true } as const
  const status = { installed: true, signedIn: true, models }
  assert.deepEqual(antigravityModelChoices(undefined, status).models, [])
  assert.deepEqual(antigravityModelChoices({ supported: false, needs: 'Teams lacks it' }, status), { models: [], note: 'Teams lacks it' })
  assert.deepEqual(antigravityModelChoices(supported, { ...status, signedIn: false }).models, [])
  assert.deepEqual(antigravityModelChoices(supported, status).models.map(({ id, efforts }) => ({ id, efforts })), [{ id: 'antigravity/gemini-4-neon', efforts: ['xhigh'] }])
})
