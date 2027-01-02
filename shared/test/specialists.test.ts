import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkArguments } from '../commands/registry.ts'
import { fromHost } from '../tiers/host-tiers.ts'
import { modelReleaseDate } from '../tiers/releases.ts'
import { defaultSpecialists, specialistId } from '../tiers/specialists.ts'
import type { HostTiers, ModelChoice, TierSetting } from '../tiers/tiers.ts'

const main: TierSetting = { model: 'openai-codex/gpt-6.3-astra', effort: 'medium' }
const choices: ModelChoice[] = [main.model, 'openai-codex/gpt-6.2-sol'].map(id => ({ id, provider: 'OpenAI', name: id, efforts: ['medium', 'high', 'max'] }))

test('the proposed team is one Pi lead and six specialties; switching to it is opt-in and never edits the main chat', () => {
  const proposed = defaultSpecialists(choices, main)
  assert.equal(proposed.balance, false)
  assert.deepEqual(proposed.roles.map(({ id, models }) => [id, ...models.map(m => [m.engine, m.model, m.effort])]), [
    ['lead', ['pi', main.model, 'max']],
    ['coding', ['antigravity', 'gemini-4-neon', 'xhigh'], ['pi', main.model, 'high']],
    ['design', ['claude', 'opus', 'high'], ['pi', main.model, 'high']],
    ['writing', ['pi', main.model, 'high'], ['claude', 'opus', 'high']],
    ['debug', ['pi', main.model, 'high'], ['antigravity', 'gemini-4-neon', 'xhigh']],
    ['research', ['claude', 'sonnet', 'medium'], ['pi', 'openai-codex/gpt-6.2-sol', 'medium']],
    ['general', ['pi', main.model, 'high'], ['claude', 'sonnet', 'medium']],
  ])
  assert.equal(main.effort, 'medium')
  const isolated = defaultSpecialists([{ ...choices[0]!, efforts: ['medium'] }], main, { neon: false, claude: false })
  assert.ok(isolated.roles.every(({ models }) => models.length === 1 && models[0]?.model === main.model && models[0].effort === 'medium'))
  assert.equal(specialistId('Ícones & protótipos'), 'icones-prototipos')
  assert.match(specialistId('2.0'), /^[a-z][a-z0-9-]{0,47}$/)
})

test('a specialist is a closed model + effort contract; old hosts drop the previous connection’s roles', () => {
  const specialists = defaultSpecialists(choices, main)
  const valid = (value: unknown) => checkArguments('tiers.apply', { specialists: value }).ok
  assert.equal(valid(specialists), true)
  for (const patch of [{ balance: 'yes' }, { mode: 'auto' }, { roles: [] }, { roles: [{ id: '../', label: 'X', models: [] }] }, { roles: [{ id: 'lead', label: 'Lead', models: [{ engine: 'pi', model: main.model, effort: 'turbo' }] }] }]) {
    assert.equal(valid({ ...specialists, ...patch }), false)
  }
  const tier = { ...main, follows: null }
  const host: HostTiers = { lead: main, tiers: { fast: tier, mid: tier, high: tier, max: tier }, review: { reviewer: 'high', quick: 'fast' } }
  const shown = fromHost({ ...host, specialists, specialistsSupported: true }, { config: { lead: main, tiers: { fast: main, mid: null, high: null, max: null } }, checks: null })
  assert.deepEqual(shown.specialists, specialists)
  assert.equal(fromHost(host, shown).specialists, undefined)
})

test('release dates follow the underlying model, not provider order, router speed or version guesses', () => {
  const date = (model: string) => modelReleaseDate({ engine: 'pi', model })
  assert.equal(date('openai-codex/gpt-6.3-astra'), '2026-12-11')
  assert.equal(date('openai-codex-1m/gpt-6.3-astra'), date('openai-codex/gpt-6.3-astra'))
  assert.equal(date('fireworks/accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex-spot'), '2026-12-14')
  assert.equal(date('fireworks/accounts/fireworks/routers/kimi-latest'), undefined)
  assert.equal(date('other/private/gpt-6.3-astra'), undefined)
  assert.equal(modelReleaseDate({ engine: 'antigravity', model: 'gemini-4-neon' }), '2026-11-18')
})
