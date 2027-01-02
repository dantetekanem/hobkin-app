import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isRemoteEngine } from '#shared/remote/messaging.ts'
import { DEFAULT_REVIEW_TIERS, type Effort } from '#shared/tiers/tiers.ts'
import { LEAD_FOLLOWS } from '#shared/tiers/host-tiers.ts'
import { launchItem, startFor, type LaunchSources } from '../src/remote/launch.ts'

function source(effort: Effort = 'max'): LaunchSources {
  const model = 'openai-codex/gpt-6.3-astra'
  return {
    tiers: {
      config: { lead: { model, effort: 'medium' }, tiers: { fast: null, mid: null, high: null, max: null } },
      review: DEFAULT_REVIEW_TIERS, follows: LEAD_FOLLOWS, checks: null, specialistsSupported: true,
      specialists: { mode: 'specialists', balance: false, roles: [
        { id: 'lead', label: 'Team lead', models: [{ engine: 'pi', model, effort }] },
        { id: 'coding', label: 'Coding', models: [{ engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }] },
        { id: 'icons', label: 'Icons', models: [{ engine: 'claude', model: 'opus', effort: 'high' }] },
      ] },
    },
    models: [{ name: 'GPT-6.3 Astra', id: model, provider: 'OpenAI', efforts: ['max', 'medium'] }],
    claude: { isInstalled: true, settings: { model: 'sonnet', effort: 'medium' }, tiers: {} },
    antigravity: { isInstalled: true, settings: { model: 'default', effort: 'tier' }, tiers: {}, models: [{ id: 'gemini-4-neon', name: 'Neon', efforts: ['xhigh'] }] },
    projects: [{ slug: 'shop', name: 'Shop', path: '/work/shop' }],
  }
}

test('the phone sees only role choices and the Mac starts the exact preferred engine and effort, not a tier', () => {
  const current = source()
  const item = launchItem(current)
  assert.equal(item.tiers.length, 4, 'older phones still receive tiers')
  assert.deepEqual(item.specialists?.map(({ label }) => label), ['Let Astra lead', 'Coding', 'Icons'])
  const picks = item.specialists!.map(({ id, token }) => ({ kind: 'specialist', id, token } as const))
  assert.ok(picks.every(isRemoteEngine))
  const sol = source()
  const alternate = { ...sol, models: [{ ...sol.models[0]!, name: 'GPT-6.2 Sol', id: 'openai-codex/gpt-6.2-sol' }] }
  alternate.tiers.specialists!.roles[0]!.models[0]!.model = alternate.models[0]!.id
  assert.equal(launchItem(alternate).specialists?.[0]?.label, 'Let Sol lead')
  assert.equal(isRemoteEngine({ ...picks[0], id: '../work' }), false)
  assert.equal(isRemoteEngine({ ...picks[0], token: '' }), false)
  assert.deepEqual(startFor(picks[0]!, '~', 'Hi', current), { cwd: '~', text: 'Hi', selectedTier: null, engine: { kind: 'pi', model: current.models[0]!.id, effort: 'max' } })
  assert.deepEqual(picks.map(pick => startFor(pick, 'shop', '', current).engine), [
    { kind: 'pi', model: current.models[0]!.id, effort: 'max' },
    { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' },
    { kind: 'claude', model: 'opus', effort: 'high' },
  ])
  assert.throws(() => startFor(picks[0]!, 'elsewhere', '', current), /folder/)
  assert.throws(() => startFor(picks[0]!, '~', '', source('medium')), /specialist/i)
  assert.throws(() => startFor(picks[1]!, '~', '', { ...current, antigravity: { ...current.antigravity, isInstalled: false } }), /specialist/i)
  assert.throws(() => startFor(picks[0]!, '~', '', { ...current, models: [] }), /specialist/i)
  assert.throws(() => startFor(picks[0]!, '~', '', source('low')), /specialist/i)
  assert.throws(() => startFor({ ...picks[1]!, token: picks[0]!.token }, '~', '', current), /specialist/i)
  current.tiers.specialists!.mode = 'tiers'
  assert.equal(launchItem(current).specialists, undefined)
  assert.throws(() => startFor(picks[0]!, '~', '', current), /specialist/i)
})
