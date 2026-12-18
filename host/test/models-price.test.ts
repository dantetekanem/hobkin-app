import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelChoiceOf } from '../src/model-access.ts'

test("the models slice carries Pi's price for a model, when Pi knows one", () => {
  const priced = modelChoiceOf({ id: 'sol', provider: 'p', name: 'Sol', contextWindow: 1000, cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0 } }, ['low'])
  assert.deepEqual(priced, { id: 'sol', provider: 'p', name: 'Sol', thinking: ['low'], contextWindow: 1000, cost: { input: 2, output: 10 } })
  // Pi says nothing costs nothing when it knows no price, as for a model of a provider's own extension.
  assert.equal('cost' in modelChoiceOf({ id: 'free', provider: 'p', name: 'Free', cost: { input: 0, output: 0 } }, ['off']), false)
  assert.equal('cost' in modelChoiceOf({ id: 'plain', provider: 'p', name: 'Plain' }, ['off']), false)
})

test('only native Astra on the official Responses routes advertises Persistent', () => {
  const api = { id: 'gpt-6.3-astra', provider: 'openai', name: 'Astra', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1/' }
  const codex = { ...api, provider: 'openai-codex', api: 'openai-codex-responses', baseUrl: 'https://chatgpt.com/backend-api' }
  for (const model of [api, codex]) {
    const choice = modelChoiceOf(model, ['off', 'high'], true)
    assert.equal(choice.persistent, true)
    assert.deepEqual(choice.thinking, ['off', 'high'])
    assert.equal(modelChoiceOf(model, ['high']).persistent, undefined)
  }
  for (const patch of [
    { id: 'gpt-6.3-astra-preview' }, { provider: 'openrouter' }, { api: 'openai-completions' },
    { baseUrl: 'https://example.test/v1' }, { baseUrl: 'https://api.openai.com/v1?override=true' },
  ]) assert.equal(modelChoiceOf({ ...api, ...patch }, ['high'], true).persistent, undefined)
})
