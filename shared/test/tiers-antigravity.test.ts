import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ANTIGRAVITY_DEFAULTS, type AntigravityModelOption, type AntigravityStatus } from '../protocol/antigravity.ts'
import {
  ANTIGRAVITY_LEVELS,
  antigravityChange,
  antigravityChoices,
  antigravityEngineWords,
  antigravityGroup,
  antigravityModelLabel,
  antigravityModelOf,
  antigravityTierName,
  antigravityTiersChange,
  antigravityTiersOf,
  antigravityWithTiers,
  changeAntigravitySettings,
  changeAntigravityTiers,
  normalizeAntigravityModel,
  shownAntigravity,
  type AntigravityWithTiers,
} from '../tiers/antigravity.ts'
import { chooseLevel, chooseModel, claudeChoices, followAgain, type TiersDraft } from '../tiers/claude-code.ts'
import type { ModelChoice } from '../tiers/tiers.ts'

const MODELS: AntigravityModelOption[] = [
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'max'] },
  { id: 'antigravity-orchestrator', name: 'Antigravity Orchestrator', efforts: [] },
]

const FOUND: AntigravityStatus = {
  installed: true,
  version: '1.5.25',
  signedIn: true,
  plan: 'Google AI Ultra',
  models: MODELS,
  quota: [],
}

const MISSING: AntigravityStatus = {
  installed: false,
  version: null,
  signedIn: null,
  plan: null,
  models: [],
  quota: [],
}

const keeping: AntigravityWithTiers = { ...ANTIGRAVITY_DEFAULTS, tiers: {} }
const PI: ModelChoice = { id: 'openai-codex/gpt-6-sol', name: 'gpt-6-sol', provider: 'ChatGPT', efforts: ['off', 'low', 'medium', 'high', 'xhigh'] }
const DRAFT: TiersDraft = {
  config: {
    lead: { model: 'openai-codex/gpt-6.1-sol', effort: 'medium' },
    tiers: { fast: { model: 'openai-codex/gpt-6-luna', effort: 'off' }, mid: null, high: { model: 'anthropic/claude-opus-5-5', effort: 'high' }, max: null },
  },
  claude: {},
  antigravity: {},
}

test('Antigravity choices, labels, and /model parsing', () => {
  const choices = antigravityChoices(MODELS)
  assert.deepEqual(
    choices.map((c) => [c.id, c.name, c.provider]),
    [
      ['antigravity/default', 'Account default', 'Antigravity'],
      ['antigravity/gemini-4-neon', 'Gemini 4 Neon', 'Antigravity'],
      ['antigravity/antigravity-orchestrator', 'Antigravity Orchestrator', 'Antigravity'],
    ],
  )
  assert.deepEqual(choices[0]!.efforts, ANTIGRAVITY_LEVELS)
  assert.deepEqual(choices[1]!.efforts, ['low', 'medium', 'high', 'max'])
  // Orchestrator with empty efforts falls back to ['medium'] for tier cards.
  assert.deepEqual(choices[2]!.efforts, ['medium'])

  assert.equal(antigravityModelOf('antigravity/gemini-4-neon'), 'gemini-4-neon')
  assert.equal(antigravityModelOf('claude-code/opus'), null)
  assert.equal(antigravityModelLabel('default', MODELS), 'Account default')
  assert.equal(antigravityModelLabel('gemini-4-neon', MODELS), 'Gemini 4 Neon')
  assert.equal(antigravityModelLabel('gemini-4-neon-xhigh', MODELS), 'Gemini 4 Neon')
  assert.equal(normalizeAntigravityModel('gemini-4-neon-xhigh', MODELS), 'gemini-4-neon')
  assert.equal(normalizeAntigravityModel('gemini-4-neon-high', []), 'gemini-4-neon')
  assert.equal(normalizeAntigravityModel('default', MODELS), 'default')
  assert.equal(antigravityModelLabel('unknown-slug', MODELS), 'unknown-slug')

  assert.deepEqual(antigravityChange({ model: 'neon', effort: 'high' }, MODELS), { change: { model: 'gemini-4-neon', effort: 'high' } })
  assert.deepEqual(antigravityChange({ model: 'antigravity/default' }, MODELS), { change: { model: 'default' } })
  assert.ok('problem' in antigravityChange({ effort: 'off' }, MODELS))
  assert.equal(antigravityEngineWords({ model: 'gemini-4-neon', effort: 'high' }, MODELS), "Antigravity's Gemini 4 Neon at high")
  assert.equal(antigravityEngineWords({ model: 'default', effort: 'default' }, MODELS), "Antigravity's default model at its usual level")
})

test('Antigravity group visibility and settings persistence', () => {
  assert.equal(antigravityGroup('high', null), null)
  assert.equal(antigravityGroup('high', { status: FOUND, settings: ANTIGRAVITY_DEFAULTS }), null)
  assert.deepEqual(antigravityGroup('high', { status: FOUND, settings: keeping }), { offered: true })

  const missing = antigravityGroup('high', { status: MISSING, settings: keeping })
  assert.equal(missing?.offered, false)
  assert.match(missing && !missing.offered ? missing.note : '', /not installed/)

  const lead = antigravityGroup('lead', { status: FOUND, settings: keeping })
  assert.equal(lead?.offered, false)
  assert.match(lead && !lead.offered ? lead.note : '', /Pi/)

  assert.deepEqual(antigravityWithTiers(null), keeping)
  assert.deepEqual(
    antigravityWithTiers({
      tiers: {
        high: { model: 'gemini-4-neon', effort: 'high' },
        mid: { model: 'BAD SLUG!', effort: 'high' },
        fast: { model: 'gemini-4-neon', effort: 'off' },
      },
    }).tiers,
    { high: { model: 'gemini-4-neon', effort: 'high' } },
  )
  assert.equal(antigravityTiersOf(ANTIGRAVITY_DEFAULTS), null)
  assert.deepEqual(antigravityTiersOf(keeping), {})

  const saved = changeAntigravitySettings(keeping, { tiers: { high: { model: 'gemini-4-neon', effort: 'max' } } })
  assert.deepEqual(saved.tiers, { high: { model: 'gemini-4-neon', effort: 'max' } })
  assert.deepEqual(changeAntigravitySettings(saved, { sandbox: true }).tiers, { high: { model: 'gemini-4-neon', effort: 'max' } })
  assert.deepEqual(changeAntigravitySettings(saved, { tiers: { high: null } }).tiers, {})

  assert.equal(antigravityTiersChange({}, {}), null)
  assert.deepEqual(
    antigravityTiersChange(
      { high: { model: 'gemini-4-neon', effort: 'high' } },
      changeAntigravityTiers({ high: { model: 'gemini-4-neon', effort: 'high' } }, { high: null, max: { model: 'default', effort: 'max' } }),
    ),
    { high: null, max: { model: 'default', effort: 'max' } },
  )
})

test('choosing between Pi, Claude Code, and Antigravity enforces tier mutual exclusion', () => {
  const neon = antigravityChoices(MODELS).find((c) => c.id === 'antigravity/gemini-4-neon')!
  const opus = claudeChoices().find((c) => c.name === 'opus')!

  // Put high on Antigravity: Pi fallback stays intact, Claude stays empty.
  const onAgy = chooseModel(DRAFT, 'high', neon, { model: 'anthropic/claude-opus-5-5', effort: 'high' })
  assert.deepEqual(onAgy.draft.config, DRAFT.config)
  assert.deepEqual(onAgy.draft.antigravity, { high: { model: 'gemini-4-neon', effort: 'high' } })
  assert.deepEqual(onAgy.draft.claude, {})

  // Changing level updates Antigravity's tier.
  const shown = shownAntigravity(onAgy.draft.antigravity!, 'high')!
  assert.equal(antigravityTierName({ model: 'gemini-4-neon', effort: 'high' }, MODELS), 'Antigravity · Gemini 4 Neon')
  const leveled = chooseLevel(onAgy.draft, 'high', 'max', shown)
  assert.deepEqual(leveled.antigravity, { high: { model: 'gemini-4-neon', effort: 'max' } })

  // Switching high to Claude clears Antigravity on high!
  const onClaude = chooseModel(leveled, 'high', opus, { model: shown.model, effort: 'max' })
  assert.deepEqual(onClaude.draft.claude, { high: { model: 'opus', effort: 'max' } })
  assert.deepEqual(onClaude.draft.antigravity, {})

  // Switching back to Antigravity clears Claude on high!
  const backToAgy = chooseModel(onClaude.draft, 'high', neon, { model: 'claude-code/opus', effort: 'max' })
  assert.deepEqual(backToAgy.draft.claude, {})
  assert.deepEqual(backToAgy.draft.antigravity, { high: { model: 'gemini-4-neon', effort: 'max' } })

  // Switching back to Pi clears both!
  const backToPi = chooseModel(backToAgy.draft, 'high', PI, { model: shown.model, effort: 'high' })
  assert.deepEqual(backToPi.draft.claude, {})
  assert.deepEqual(backToPi.draft.antigravity, {})
  assert.deepEqual(backToPi.draft.config.tiers.high, { model: PI.id, effort: 'high' })

  // Follow again clears Antigravity on that tier.
  const following = chooseModel(DRAFT, 'mid', neon, { model: DRAFT.config.lead.model, effort: 'medium' })
  assert.deepEqual(followAgain(following.draft, 'mid').antigravity, {})

  // Lead never moves onto Antigravity.
  assert.deepEqual(chooseModel(DRAFT, 'lead', neon, { model: DRAFT.config.lead.model, effort: 'medium' }), { draft: DRAFT, effortMovedFrom: null })
})
