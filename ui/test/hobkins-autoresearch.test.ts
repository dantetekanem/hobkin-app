import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkArguments } from '#shared/commands/registry.ts'
import type { ModelChoice } from '#shared/tiers/tiers.ts'
import { LEAD_FOLLOWS, type TiersView } from '../src/features/tiers/host-tiers.ts'
import { autoresearchCommand, engineOf, engineOffers, hobkinLine, shownChoice, startArgs, type EngineChoice } from '../src/features/hobkins/rules.ts'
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
  assert.deepEqual(shownChoice(high, offers), high, 'the last Autoresearch is shown again')
})

test('Start needs a goal, and starts the hobkin in Autoresearch mode with /autoresearch and the goal as its first message', () => {
  const choice: EngineChoice = { kind: 'autoresearch', tier: 'high' }
  const engine = engineOf(choice, models)
  const args = startArgs({ cwd: '~', choice, engine, goal: '  optimize unit test runtime, monitor correctness \n' })
  assert.deepEqual(args, { cwd: '~', engine: { kind: 'tier', tier: 'high' }, mode: 'autoresearch', text: '/autoresearch optimize unit test runtime, monitor correctness' })
  assert.deepEqual(checkArguments('hobkin.start', args), { ok: true })
  for (const goal of [undefined, '', '   ']) assert.equal(startArgs({ cwd: '~', choice, engine, goal }), null, `no goal: ${JSON.stringify(goal)}`)

  // A goal the user wrote as the command, or a subcommand of it, goes as typed.
  assert.equal(autoresearchCommand('/autoresearch resume'), '/autoresearch resume')
  assert.equal(autoresearchCommand('make the bundle smaller'), '/autoresearch make the bundle smaller')
  // Any other choice ignores a goal and keeps its own first message.
  const tier: EngineChoice = { kind: 'tier', tier: 'mid' }
  assert.deepEqual(startArgs({ cwd: '~', choice: tier, engine: engineOf(tier, models), goal: 'ignored', text: 'Fix the build' }), { cwd: '~', engine: tier, text: 'Fix the build' })
})

test('Tab on Start cycles the Autoresearch tier and keeps Autoresearch chosen', () => {
  const tab = { key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }
  assert.deepEqual(choiceOnTab(tab, { kind: 'autoresearch', tier: 'max' }), { kind: 'autoresearch', tier: 'fast' })
  assert.deepEqual(choiceOnTab({ ...tab, shiftKey: true }, { kind: 'autoresearch', tier: 'fast' }), { kind: 'autoresearch', tier: 'max' })
  // Anything else cycles the plain tiers, as before.
  assert.deepEqual(choiceOnTab(tab, { kind: 'tier', tier: 'mid' }), { kind: 'tier', tier: 'high' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'claude' }), { kind: 'tier', tier: 'fast' })
  assert.equal(choiceOnTab({ ...tab, key: 'Enter' }, { kind: 'autoresearch', tier: 'mid' }), null)
})

test('the page names an Autoresearch hobkin by its mode and its tier', () => {
  const hobkin = { cwd: '/Users/someone/code/sort', engine: { kind: 'tier', tier: 'high' }, state: 'working', mode: 'autoresearch' } as const
  assert.equal(hobkinLine(hobkin, models), 'sort · Autoresearch · High · working')
  assert.equal(hobkinLine({ ...hobkin, mode: undefined }, models), 'sort · High · working')
})
