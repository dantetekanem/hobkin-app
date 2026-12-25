import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkArguments } from '#shared/commands/registry.ts'
import type { ModelChoice } from '#shared/tiers/tiers.ts'
import { LEAD_FOLLOWS, type TiersView } from '../src/features/tiers/host-tiers.ts'
import { engineOf, engineOffers, shownChoice, startArgs, type EngineChoice } from '../src/features/hobkins/rules.ts'
import { choiceOnTab } from '../src/features/hobkins/sheet-keyboard.ts'

const models: ModelChoice[] = [
  { id: 'openai/gpt-5', name: 'GPT-5', provider: 'OpenAI', efforts: ['minimal', 'low', 'medium', 'high'] },
  { id: 'openai/gpt-5-mini', name: 'GPT-5 mini', provider: 'OpenAI', efforts: ['low', 'medium'] },
]

const tiers: Pick<TiersView, 'config' | 'follows' | 'checks'> = {
  config: {
    lead: { model: 'openai/gpt-5', effort: 'medium' },
    tiers: { fast: { model: 'openai/gpt-5-mini', effort: 'low' }, mid: null, high: { model: 'openai/gpt-5', effort: 'high' }, max: null },
  },
  follows: LEAD_FOLLOWS,
  checks: null,
}

// The user sends High to Claude Code, which pi-autoresearch cannot run on.
const claudeTiers = { high: { model: 'opus', effort: 'max' } } as const

test('Autoresearch is offered last, with every tier on its own Pi model, even a tier that goes to Claude Code', () => {
  const offers = engineOffers({ tiers, models, claudeInstalled: true, claudeTiers })
  assert.deepEqual(offers.map((offer) => offer.kind), ['tier', 'tier', 'tier', 'tier', 'claude', 'pi', 'autoresearch'])
  const autoresearch = offers.at(-1)!
  assert.ok(autoresearch.kind === 'autoresearch')
  assert.deepEqual(autoresearch.tiers.map(({ tier, model, effort }) => [tier, model, effort]), [
    ['fast', 'GPT-5 mini', 'low'],
    ['mid', 'GPT-5', 'medium'],
    ['high', 'GPT-5', 'high'],
    ['max', 'GPT-5', 'medium'],
  ])
  // Without Pi's models it still runs on the tiers, as the tiers themselves do.
  assert.equal(engineOffers({ tiers, models: [], claudeInstalled: false }).at(-1)?.kind, 'autoresearch')

  const high: EngineChoice = { kind: 'autoresearch', tier: 'high' }
  assert.deepEqual(engineOf(high, models, offers), { kind: 'tier', tier: 'high' }, 'its tier runs on Pi, never on Claude Code')
  assert.deepEqual(shownChoice(high, offers), high, 'an explicit selection stays active for this launch')
})

test('an Autoresearch launch never becomes the default, including after upgrading an old saved choice', async t => {
  const key = 'hobkin-client-new-hobkin'
  const research = { kind: 'autoresearch', tier: 'high' } as const
  const claude = { kind: 'claude', model: 'sonnet', effort: 'high' } as const
  const saved = new Map([[key, JSON.stringify({ version: 1, state: { last: { cwd: '/old', engine: research } } })]])
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, value: string) => saved.set(k, value) }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const { useNewHobkin: sheet } = await import('../src/features/hobkins/store.ts')
  const offers = engineOffers({ tiers, models, claudeInstalled: true })
  assert.deepEqual(shownChoice(sheet.getState().last.engine, offers), { kind: 'tier', tier: 'mid' })
  assert.equal(sheet.getState().last.cwd, '/old')
  assert.equal(JSON.parse(saved.get(key)!).state.last.engine, null)

  sheet.getState().remember({ id: 'first-experiment' }, '/old', research)
  assert.equal(sheet.getState().last.engine, null)
  sheet.getState().remember({ id: 'ordinary' }, '/first', claude)
  sheet.getState().remember({ id: 'experiment' }, '/second', research)
  sheet.getState().openSheet()
  assert.deepEqual(sheet.getState().last.engine, claude)
  assert.deepEqual(sheet.getState().started, { id: 'experiment', onClaude: false })
  assert.deepEqual(JSON.parse(saved.get(key)!).state.last.engine, claude)
  await sheet.persist.rehydrate()
  assert.deepEqual(sheet.getState().last.engine, claude)
  assert.equal(sheet.getState().last.cwd, '/second')

  // A refresh between selecting a model and starting must not restore the previous launch.
  const high = { kind: 'tier', tier: 'high' } as const
  sheet.getState().selectEngine(high)
  sheet.getState().selectEngine(research)
  sheet.getState().cacheRoutes('/home', { claude: { installed: true, tiers: claudeTiers } })
  assert.deepEqual(JSON.parse(saved.get(key)!).state.last.engine, high)
  await sheet.persist.rehydrate()
  assert.deepEqual(sheet.getState().last.engine, high)
  assert.deepEqual(sheet.getState().routes, { home: '/home', claude: { installed: true, tiers: claudeTiers } })
  sheet.getState().cacheRoutes('/other', { antigravity: { installed: false, tiers: {} } })
  assert.equal(sheet.getState().routes?.claude, undefined)
  assert.deepEqual(sheet.getState().started, { id: 'experiment', onClaude: false })

  const astra = { kind: 'pi', model: 'openai/gpt-6.3-astra', effort: 'persistent' } as const
  const nextLaunch = { ...astra, effort: null }
  sheet.getState().selectEngine(astra)
  assert.deepEqual(sheet.getState().last.engine, nextLaunch)
  sheet.getState().remember({ id: 'persistent-chat' }, '/next', astra)
  await sheet.persist.rehydrate()
  assert.deepEqual(sheet.getState().last.engine, nextLaunch)

  // A custom model and its thinking level stay remembered after switching to Claude or a tier and after a restart.
  const custom = { kind: 'pi', model: 'openai/gpt-5', effort: 'high' } as const
  sheet.getState().remember({ id: 'custom-chat' }, '/project', custom)
  assert.deepEqual(sheet.getState().last.pi, { model: 'openai/gpt-5', effort: 'high' })
  sheet.getState().remember({ id: 'claude-chat' }, '/project', claude)
  assert.deepEqual(sheet.getState().last.engine, claude)
  assert.deepEqual(sheet.getState().last.pi, { model: 'openai/gpt-5', effort: 'high' }, 'starting Claude keeps the last Custom model and thinking')
  sheet.getState().selectEngine(high)
  assert.deepEqual(sheet.getState().last.pi, { model: 'openai/gpt-5', effort: 'high' }, 'selecting a tier keeps the last Custom model and thinking')
  await sheet.persist.rehydrate()
  assert.deepEqual(sheet.getState().last.pi, { model: 'openai/gpt-5', effort: 'high' }, 'last Custom model and thinking survive restart')
})

test('Autoresearch starts normal Home chat without automatically starting an experiment', () => {
  const choice: EngineChoice = { kind: 'autoresearch', tier: 'high' }
  const engine = engineOf(choice, models)
  const args = startArgs({ cwd: '~', choice, engine })
  assert.deepEqual(args, { cwd: '~', engine: { kind: 'tier', tier: 'high' }, mode: 'autoresearch', discussGoal: true })
  assert.deepEqual(checkArguments('hobkin.start', args), { ok: true })
  assert.deepEqual(startArgs({ cwd: '~', choice, engine, text: '  optimize test runtime  ' }),
    { ...args, text: 'optimize test runtime' })
})

test('Autoresearch in a chosen project starts there, with no goal to discuss in Home first', () => {
  const choice: EngineChoice = { kind: 'autoresearch', tier: 'high' }
  const engine = engineOf(choice, models)
  const args = startArgs({ cwd: '/Users/someone/code/app', choice, engine })
  assert.deepEqual(args, { cwd: '/Users/someone/code/app', engine: { kind: 'tier', tier: 'high' }, mode: 'autoresearch' })
  assert.deepEqual(checkArguments('hobkin.start', args), { ok: true })
})

test('Tab on Start cycles across tiers, apps, Custom, and Autoresearch', () => {
  const tab = { key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }
  const offers = engineOffers({ tiers, models, claudeInstalled: true, antigravityInstalled: true })
  assert.deepEqual(choiceOnTab(tab, { kind: 'tier', tier: 'max' }, offers), { kind: 'claude' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'claude' }, offers), { kind: 'antigravity' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'antigravity' }, offers), { kind: 'pi', model: models[0]!.id, effort: null })
  assert.deepEqual(choiceOnTab(tab, { kind: 'pi', model: models[0]!.id, effort: 'medium' }, offers), { kind: 'autoresearch', tier: 'mid' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'autoresearch', tier: 'high' }, offers), { kind: 'tier', tier: 'fast' })
  assert.deepEqual(choiceOnTab({ ...tab, shiftKey: true }, { kind: 'autoresearch', tier: 'high' }, offers), { kind: 'pi', model: models[0]!.id, effort: null })
  assert.equal(choiceOnTab({ ...tab, key: 'Enter' }, { kind: 'autoresearch', tier: 'mid' }, offers), null)
})
