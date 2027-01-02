import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SpecialistSettings } from '#shared/tiers/specialists.ts'
import type { ModelChoice, TierModel } from '#shared/tiers/tiers.ts'
import type { EngineOffer } from '../src/features/hobkins/rules.ts'
import { choiceOnTab } from '../src/features/hobkins/sheet-keyboard.ts'
import {
  choiceForSheetOffer,
  sheetKey,
  sheetOffers,
  shortModelName,
  specialistOffers,
  wantedChoice,
  type SheetChoice,
  type SpecialistSources,
} from '#shared/hobkins/specialists.ts'

const pi: ModelChoice[] = [
  { id: 'openai-codex/gpt-6.3-astra', name: 'GPT-6.3 Astra', provider: 'OpenAI', efforts: ['medium', 'high', 'max'] },
  { id: 'local/plain', name: 'Plain', provider: 'Local', efforts: [] },
]
const sources: SpecialistSources = {
  pi,
  claudeInstalled: true,
  antigravityInstalled: true,
  antigravity: [
    { id: 'gemini-4-neon', name: 'Gemini Neon', efforts: ['high', 'xhigh'] },
    { id: 'orchestrator', name: 'Orchestrator (Neon)', efforts: [] },
  ],
}
const astra = (effort: 'medium' | 'high' | 'max'): TierModel => ({ engine: 'pi', model: 'openai-codex/gpt-6.3-astra', effort })
const neon: TierModel = { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }
const settings: SpecialistSettings = {
  mode: 'specialists',
  balance: true,
  roles: [
    { id: 'coding', label: 'Coding', models: [neon, astra('high')] },
    { id: 'lead', label: 'Team lead', models: [astra('max')] },
    { id: 'design', label: 'Design & UX', models: [{ engine: 'claude', model: 'opus', effort: 'high' }] },
    { id: 'games', label: 'Games', models: [astra('medium')] },
  ],
}
const manual: EngineOffer[] = [
  { kind: 'tier', tier: 'mid', claude: null, label: 'Mid', model: 'GPT', effort: 'medium' },
  { kind: 'claude', label: 'Claude Code' },
  { kind: 'antigravity', label: 'Antigravity', models: [] },
  { kind: 'pi', label: 'Custom', models: pi },
  { kind: 'autoresearch', label: 'Autoresearch', tiers: [] },
]
const only = (model: TierModel, from: SpecialistSources = sources, id = 'coding') =>
  specialistOffers({ ...settings, roles: [{ id, label: 'Coding', models: [model, astra('high')] }] }, from)[0]!

test('Tiers keeps the sheet as it was, and Specialists puts the lead and every specialty before the other modes', () => {
  assert.equal(sheetOffers(manual, undefined, sources), manual)
  assert.equal(sheetOffers(manual, { ...settings, mode: 'tiers' }, sources), manual)
  assert.deepEqual(sheetOffers(manual, settings, sources).map(sheetKey), [
    'specialist:lead', 'specialist:coding', 'specialist:design', 'specialist:games', 'claude', 'antigravity', 'pi', 'autoresearch',
  ])
})

test('a specialist runs on its preferred model at its exact effort, on its own engine and never on a tier', () => {
  assert.deepEqual(specialistOffers(settings, sources).map(({ id, engine, problem }) => [id, engine, problem]), [
    ['lead', { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'max' }, null],
    ['coding', { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, null],
    ['design', { kind: 'claude', model: 'opus', effort: 'high' }, null],
    ['games', { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'medium' }, null],
  ])
})

test('a lost model, effort or program stops the specialist instead of moving it to its next model or a near effort', () => {
  const lost: [TierModel, SpecialistSources?][] = [
    [{ engine: 'pi', model: 'openai-codex/gone', effort: 'high' }],
    [{ engine: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'xhigh' }],
    [{ engine: 'antigravity', model: 'gone', effort: 'high' }],
    [{ engine: 'antigravity', model: 'gemini-4-neon', effort: 'low' }],
    [neon, { ...sources, antigravityInstalled: false }],
    [{ engine: 'claude', model: 'opus', effort: 'high' }, { ...sources, claudeInstalled: false }],
  ]
  for (const [model, from] of lost) {
    const offer = only(model, from)
    assert.equal(offer.engine, null)
    assert.ok(offer.problem)
  }
  const empty = specialistOffers({ ...settings, roles: [{ id: 'coding', label: 'Coding', models: [] }] }, sources)[0]!
  assert.equal(empty.engine, null)
  assert.ok(empty.problem)
})

test('before the catalogs arrive the saved model stands, for the host to check', () => {
  const unread: SpecialistSources = { pi: null, antigravity: [] }
  assert.deepEqual(only(astra('high'), unread).engine, { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'high' })
  assert.deepEqual(only(neon, unread).engine, { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' })
  assert.deepEqual(only({ engine: 'claude', model: 'opus', effort: 'high' }, unread).engine, { kind: 'claude', model: 'opus', effort: 'high' })
})

test('a model with no levels of its own is asked for none', () => {
  assert.deepEqual(only({ engine: 'pi', model: 'local/plain', effort: 'off' }).engine, { kind: 'pi', model: 'local/plain', effort: 'off' })
  assert.deepEqual(only({ engine: 'antigravity', model: 'orchestrator', effort: 'default' }).engine, { kind: 'antigravity', model: 'orchestrator', effort: 'default' })
  assert.equal(only({ engine: 'pi', model: 'local/plain', effort: 'high' }).engine, null)
  assert.equal(only({ engine: 'antigravity', model: 'orchestrator', effort: 'medium' }).engine, null)
})

test('the lead runs on Pi only', () => {
  assert.equal(only(neon, sources, 'lead').engine, null)
  assert.ok(only(neon, sources, 'lead').problem)
})

test('the lead goes by the short name of the model chosen for it', () => {
  assert.equal(specialistOffers(settings, sources)[0]!.model, 'Astra')
  for (const [name, short] of [
    ['GPT-6.2 Sol', 'Sol'], ['Gemini Neon', 'Neon'], ['Claude Opus', 'Opus'], ['opus', 'Opus'],
    ['GPT-5', 'GPT-5'], ['GPT-5 mini', 'GPT-5 mini'], ['Gemini 3.5 Flash-Lite', 'Gemini 3.5 Flash-Lite'], ['Kimi K3', 'Kimi K3'],
    // No list names it, so its id stands, without the provider.
    ['openai-codex/gpt-6.1-sol', 'gpt-6.1-sol'],
  ]) assert.equal(shortModelName(name!), short)
})

test('the sheet opens on the lead, then on the last specialty by id, or the last other mode used beside specialists', () => {
  const custom = { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'high' } as const
  const tier = { kind: 'tier', tier: 'mid' } as const
  assert.deepEqual(wantedChoice(true, undefined, custom, undefined), { kind: 'specialist', id: 'lead' })
  assert.deepEqual(wantedChoice(true, undefined, custom, 'coding'), { kind: 'specialist', id: 'coding' })
  assert.deepEqual(wantedChoice(true, undefined, custom, null), custom)
  assert.deepEqual(wantedChoice(true, undefined, tier, null), { kind: 'specialist', id: 'lead' })
  assert.deepEqual(wantedChoice(false, undefined, tier, 'coding'), tier)
  // A pick the mode no longer shows cannot start out of sight.
  assert.deepEqual(wantedChoice(true, tier, tier, 'coding'), { kind: 'specialist', id: 'coding' })
  assert.deepEqual(wantedChoice(false, { kind: 'specialist', id: 'coding' }, tier, 'coding'), tier)
})

test('Tab and Shift+Tab go through the lead, every specialty and the other modes, and wrap', () => {
  const offers = sheetOffers(manual, settings, sources)
  const tab = { key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }
  for (const shiftKey of [false, true]) {
    let choice: SheetChoice = { kind: 'specialist', id: 'lead' }
    const seen: string[] = []
    for (let index = 0; index < offers.length; index++) {
      choice = choiceOnTab({ ...tab, shiftKey }, choice, offers)!
      seen.push(sheetKey(choice))
    }
    const keys = offers.map(sheetKey)
    assert.deepEqual(seen, shiftKey ? keys.toReversed() : [...keys.slice(1), keys[0]])
  }
})

test('going from a specialist to Custom restores the last custom model, and Autoresearch starts on Mid', () => {
  const from: SheetChoice = { kind: 'specialist', id: 'coding' }
  const kept = { kind: 'pi', model: 'local/plain', effort: 'off' } as const
  assert.deepEqual(choiceForSheetOffer(manual[3]!, from, kept), kept)
  assert.deepEqual(choiceForSheetOffer(manual[4]!, from), { kind: 'autoresearch', tier: 'mid' })
})

test('a specialty is remembered by id across reloads, and neither choosing nor starting one touches the custom settings', async (t) => {
  const key = 'hobkin-client-new-hobkin'
  const last = { cwd: '/old', engine: { kind: 'pi', model: 'local/plain', effort: 'off' }, pi: { model: 'local/plain', effort: 'off' }, claude: { model: 'sonnet', effort: 'low' } }
  const saved = new Map([[key, JSON.stringify({ version: 2, state: { last, routes: null } })]])
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    getItem: (name: string) => saved.get(name) ?? null, setItem: (name: string, value: string) => saved.set(name, value),
  } } })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const { useNewHobkin } = await import('../src/features/hobkins/store.ts')
  const stored = () => JSON.parse(saved.get(key)!).state
  assert.equal(useNewHobkin.getState().specialist, undefined)

  useNewHobkin.getState().selectSpecialist('design')
  assert.equal(stored().specialist, 'design')
  assert.deepEqual(stored().last, last)

  useNewHobkin.getState().remember({ id: 'a1b2c3d4' }, '/new', { kind: 'claude', model: 'opus', effort: 'high' }, 'design')
  assert.deepEqual(stored().last, { ...last, cwd: '/new' })
  assert.equal(stored().specialist, 'design')
  assert.equal(useNewHobkin.getState().started?.onClaude, true)

  // The host's saved defaults replace `last` whole, without the specialty.
  useNewHobkin.setState({ last: { cwd: '~', engine: null } })
  assert.equal(useNewHobkin.getState().specialist, 'design')
})
