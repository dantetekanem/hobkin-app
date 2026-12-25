import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkArguments } from '#shared/commands/registry.ts'
import type { ModelChoice } from '#shared/tiers/tiers.ts'
import { CLAUDE_MODELS } from '#shared/protocol/claude-code.ts'
import { HOBKIN_CLAUDE_EFFORTS } from '#shared/protocol/hobkins.ts'
import { LEAD_FOLLOWS, type TiersView } from '../src/features/tiers/host-tiers.ts'
import {
  ANTIGRAVITY_EFFORT_CHOICES,
  CLAUDE_EFFORT_CHOICES,
  CLAUDE_MODEL_CHOICES,
  HOME_FOLDER,
  antigravityModelChoices,
  antigravityStart,
  chosenFolder,
  claudeStart,
  customStart,
  choiceForOffer,
  engineLabel,
  engineOf,
  engineOffers,
  folderOffers,
  shownChoice,
  startArgs,
} from '../src/features/hobkins/rules.ts'

const models: ModelChoice[] = [
  { id: 'openai/gpt-5', name: 'GPT-5', provider: 'OpenAI', efforts: ['minimal', 'low', 'medium', 'high'] },
  { id: 'openai/gpt-5-mini', name: 'GPT-5 mini', provider: 'OpenAI', efforts: ['low', 'medium'] },
  { id: 'local/plain', name: 'Plain', provider: 'Local', efforts: [] },
]

const tiers: Pick<TiersView, 'config' | 'follows' | 'checks'> = {
  config: {
    lead: { model: 'openai/gpt-5', effort: 'medium' },
    tiers: {
      fast: { model: 'openai/gpt-5-mini', effort: 'low' },
      mid: null,
      high: { model: 'openai/gpt-5', effort: 'high' },
      max: null,
    },
  },
  follows: LEAD_FOLLOWS,
  checks: null,
}

test('the selected tier follows a saved override changed while the form is open', () => {
  const choice = { kind: 'tier', tier: 'max' } as const
  const opus = { model: 'opus', effort: 'max' } as const
  const sources = { tiers, models, claudeInstalled: true }
  const before = engineOffers(sources)
  const after = engineOffers({ ...sources, claudeTiers: { max: opus } })
  const max = after.find((offer) => offer.kind === 'tier' && offer.tier === 'max')
  assert.ok(max?.kind === 'tier')
  assert.deepEqual([max.model, max.effort, max.claude], ['Claude Code · opus', 'max', opus])
  assert.deepEqual(engineOf(choice, models, before), choice)
  assert.deepEqual(after.slice(0, 3), before.slice(0, 3))
  const args = startArgs({ cwd: HOME_FOLDER, choice, engine: engineOf(choice, models, after) })
  assert.deepEqual(checkArguments('hobkin.start', args), { ok: true })
  assert.deepEqual(args, { cwd: '~', selectedTier: 'max', engine: { kind: 'claude', ...opus } })
  const custom = { kind: 'pi', model: models[0]!.id, effort: 'medium' } as const
  const explicit = startArgs({ cwd: HOME_FOLDER, choice: custom, engine: engineOf(custom, models, after) })
  assert.deepEqual(explicit, { cwd: '~', selectedTier: null, engine: custom })
  assert.deepEqual(checkArguments('hobkin.start', explicit), { ok: true })
})

test('the form starts the selected engine in the selected folder', () => {
  // The four tiers, each with what it runs on now; Custom with Pi's models; Claude Code only while it is installed.
  const offers = engineOffers({ tiers, models, claudeInstalled: false })
  assert.deepEqual(
    offers.filter((offer) => offer.kind === 'tier').map((offer) => [offer.tier, offer.model, offer.effort]),
    [
      ['fast', 'GPT-5 mini', 'low'],
      ['mid', 'GPT-5', 'medium'],
      ['high', 'GPT-5', 'high'],
      ['max', 'GPT-5', 'medium'],
    ],
  )
  assert.deepEqual(offers.map((offer) => offer.kind), ['tier', 'tier', 'tier', 'tier', 'pi', 'autoresearch'], 'no Claude Code while it is not installed')
  assert.deepEqual(engineOffers({ tiers, models, claudeInstalled: true }).map((offer) => offer.kind), ['tier', 'tier', 'tier', 'tier', 'claude', 'pi', 'autoresearch'])
  assert.deepEqual(engineOffers({ tiers, models: [], claudeInstalled: true }).map((offer) => offer.kind), ['tier', 'tier', 'tier', 'tier', 'claude', 'autoresearch'], 'no Custom without a model Pi can reach')

  // A custom model runs at one of its own thinking levels.
  assert.deepEqual(engineOf({ kind: 'pi', model: 'openai/gpt-5-mini', effort: 'high' }, models), { kind: 'pi', model: 'openai/gpt-5-mini', effort: 'medium' }, 'a level it lacks moves to its nearest')
  assert.deepEqual(engineOf({ kind: 'pi', model: 'openai/gpt-5', effort: 'minimal' }, models), { kind: 'pi', model: 'openai/gpt-5', effort: 'minimal' })
  const deepest: ModelChoice = { id: 'ollama/qwen3.6', name: 'qwen3.6', provider: 'Ollama', efforts: ['off', 'low', 'medium', 'high', 'xhigh', 'max'] }
  assert.deepEqual(engineOf({ kind: 'pi', model: deepest.id, effort: 'max' }, [deepest]), { kind: 'pi', model: deepest.id, effort: 'max' }, 'max, for a model that has it')
  assert.deepEqual(engineOf({ kind: 'pi', model: 'local/plain', effort: null }, models), { kind: 'pi', model: 'local/plain', effort: 'off' }, 'a model that does not think runs with thinking off')
  assert.equal(engineOf({ kind: 'pi', model: null, effort: null }, models), null, 'Custom needs a model')
  assert.equal(engineOf({ kind: 'pi', model: 'gone/model', effort: 'low' }, models), null, 'only a model Pi can reach now')
  assert.deepEqual(engineOf({ kind: 'tier', tier: 'high' }, models), { kind: 'tier', tier: 'high' })

  // The folders: the user's home, then each project hobkin knows that has a folder.
  const folders = folderOffers([
    { slug: 'site', name: 'site', state: 'chosen', path: '/Users/someone/code/site' },
    { slug: 'api', name: 'Billing API', state: 'proposed', path: '/Users/someone/code/api' },
    { slug: 'old', name: 'old', state: 'dropped', path: '/Users/someone/code/old' },
    { slug: 'remote', name: 'remote', state: 'chosen', path: null },
    { slug: 'twice', name: 'site again', state: 'chosen', path: '/Users/someone/code/site' },
    'not a project',
  ])
  assert.deepEqual(folders.map(({ cwd, label }) => [cwd, label]), [
    [HOME_FOLDER, 'Home folder'],
    ['/Users/someone/code/site', 'site'],
    ['/Users/someone/code/api', 'Billing API'],
  ])
  assert.deepEqual(folderOffers(undefined).map(({ cwd }) => cwd), [HOME_FOLDER], 'home is there without projects')
  assert.equal(chosenFolder(folders, '/Users/someone/code/api'), '/Users/someone/code/api')
  assert.equal(chosenFolder(folders, '/Users/someone/code/old'), HOME_FOLDER, 'unavailable remembered folders fall back to Home')

  // Command+N and Enter open the selected engine immediately in the chosen folder.
  const engine = { kind: 'tier', tier: 'mid' } as const
  assert.deepEqual(startArgs({ cwd: '/Users/someone/code/api', engine }), { cwd: '/Users/someone/code/api', engine })
  assert.deepEqual(startArgs({ cwd: HOME_FOLDER, engine }), { cwd: HOME_FOLDER, engine })
  assert.equal(startArgs({ cwd: HOME_FOLDER, engine: null }), null)

  // How the page names what it runs on.
  assert.equal(engineLabel({ kind: 'tier', tier: 'max' }), 'Max')
  assert.equal(engineLabel({ kind: 'tier', tier: 'high', effort: 'high' }), 'High · high')
  assert.equal(engineLabel({ kind: 'tier', tier: 'high', effort: 'xhigh' }), 'High · extra high')
  assert.equal(engineLabel({ kind: 'tier', tier: 'fast', effort: 'off' }), 'Fast · off')
  assert.equal(engineLabel({ kind: 'pi', model: 'openai/gpt-5', effort: 'high' }, models), 'GPT-5 · high')
  assert.equal(engineLabel({ kind: 'pi', model: 'gone/model-x', effort: 'low' }, models), 'model-x · low', 'a model Pi no longer lists, by its id')
})

test('the form shows what the user wanted as soon as it can run, and Mid until then', () => {
  // Whether Claude Code is installed, and which models Pi has, are learned after the sheet opens.
  const early = engineOffers({ tiers, models: [], claudeInstalled: false })
  const known = engineOffers({ tiers, models, claudeInstalled: true })
  const claude = { kind: 'claude', model: 'opus', effort: 'high' } as const
  const custom = { kind: 'pi', model: 'openai/gpt-5', effort: 'high' } as const

  // The last hobkin ran on Claude Code: the sheet shows Mid only until Claude Code is known to be there.
  assert.deepEqual(shownChoice(claude, early), { kind: 'tier', tier: 'mid' })
  assert.deepEqual(shownChoice(claude, known), claude)
  assert.deepEqual(shownChoice(custom, early), { kind: 'tier', tier: 'mid' })
  assert.deepEqual(shownChoice(custom, known), custom)
  // A tier always runs, and nothing wanted is Mid.
  assert.deepEqual(shownChoice({ kind: 'tier', tier: 'max' }, early), { kind: 'tier', tier: 'max' })
  assert.deepEqual(shownChoice(null, known), { kind: 'tier', tier: 'mid' })
})

test('Claude Code offers every model and effort, and starts on what the last Claude hobkin used', () => {
  // All of them, in Claude Code's own order.
  assert.deepEqual(CLAUDE_MODEL_CHOICES.map(({ value }) => value), [...CLAUDE_MODELS])
  assert.deepEqual(CLAUDE_EFFORT_CHOICES.map(({ value }) => value), [...HOBKIN_CLAUDE_EFFORTS])

  // What the last Claude hobkin used, else the Claude Code tile's own settings, whose tier effort is Claude Code's default.
  const tile = { model: 'sonnet', effort: 'tier' } as const
  assert.deepEqual(claudeStart({ model: 'opus', effort: 'high' }, tile), { model: 'opus', effort: 'high' })
  assert.deepEqual(claudeStart(null, tile), { model: 'sonnet', effort: 'default' })
  assert.deepEqual(claudeStart(undefined, { model: 'haiku', effort: 'max' }), { model: 'haiku', effort: 'max' })
  assert.deepEqual(claudeStart(null, null), { model: 'default', effort: 'default' }, 'before the tile is read')
  assert.deepEqual(claudeStart({ model: 'gone', effort: 'loud' } as never, tile), { model: 'sonnet', effort: 'default' }, 'a kept choice it no longer has')

  // Choosing Claude Code shows those, and what the user changes then is kept.
  const known = engineOffers({ tiers, models, claudeInstalled: true })
  const start = claudeStart(null, tile)
  assert.deepEqual(shownChoice({ kind: 'claude' }, known, start), { kind: 'claude', model: 'sonnet', effort: 'default' })
  assert.deepEqual(shownChoice({ kind: 'claude', model: 'fable', effort: 'xhigh' }, known, start), { kind: 'claude', model: 'fable', effort: 'xhigh' })

  // It runs on the model and effort chosen, and Claude Code's own where none is.
  assert.deepEqual(engineOf({ kind: 'claude', model: 'opus', effort: 'low' }, models), { kind: 'claude', model: 'opus', effort: 'low' })
  assert.deepEqual(engineOf({ kind: 'claude' }, models), { kind: 'claude', model: 'default', effort: 'default' })

  // Where its engine is named, it says the model and effort that are not the defaults.
  assert.equal(engineLabel({ kind: 'claude' }), 'Claude Code')
  assert.equal(engineLabel({ kind: 'claude', model: 'default', effort: 'default' }), 'Claude Code')
  assert.equal(engineLabel({ kind: 'claude', model: 'opus', effort: 'xhigh' }), 'Claude Code · Opus · extra high')
  assert.equal(engineLabel({ kind: 'claude', model: 'sonnet', effort: 'default' }), 'Claude Code · Sonnet')
  assert.equal(engineLabel({ kind: 'claude', model: 'default', effort: 'low' }), 'Claude Code · low')
})

test('Antigravity offers live models, tiers, and Cmd+N start args', () => {
  const agyModels = [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'max'] as const },
    { id: 'antigravity-orchestrator', name: 'Antigravity Orchestrator', efforts: [] as const },
  ]
  const offers = engineOffers({
    tiers,
    models,
    claudeInstalled: false,
    antigravityInstalled: true,
    antigravityTiers: { high: { model: 'gemini-4-neon', effort: 'high' } },
    antigravityModels: agyModels,
  })
  assert.deepEqual(offers.map((o) => o.kind), ['tier', 'tier', 'tier', 'tier', 'antigravity', 'pi', 'autoresearch'])

  const highOffer = offers.find((o) => o.kind === 'tier' && o.tier === 'high')
  assert.ok(highOffer?.kind === 'tier')
  assert.equal(highOffer.model, 'Antigravity · Gemini 4 Neon')
  assert.equal(highOffer.effort, 'high')

  // Selecting an Antigravity-backed tier emits selectedTier + engine.kind === 'antigravity'.
  const tierChoice = { kind: 'tier', tier: 'high' } as const
  const tierEngine = engineOf(tierChoice, models, offers)
  assert.deepEqual(tierEngine, { kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' })
  const tierArgs = startArgs({ cwd: HOME_FOLDER, choice: tierChoice, engine: tierEngine })
  assert.deepEqual(tierArgs, { cwd: '~', selectedTier: 'high', engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' } })
  assert.deepEqual(checkArguments('hobkin.start', tierArgs), { ok: true })

  // Direct Antigravity choice respects last/tile defaults, normalizes legacy suffixed slugs, and clamps unsupported efforts.
  assert.deepEqual(antigravityModelChoices(agyModels).map((c) => c.value), ['default', 'gemini-4-neon', 'antigravity-orchestrator'])
  assert.deepEqual(antigravityModelChoices(agyModels, 'gemini-4-neon-xhigh').map((c) => c.value), ['default', 'gemini-4-neon', 'antigravity-orchestrator'])
  assert.ok(ANTIGRAVITY_EFFORT_CHOICES.some((c) => c.value === 'max'))
  assert.deepEqual(antigravityStart(null, { model: 'gemini-4-neon', effort: 'tier' }), { model: 'gemini-4-neon', effort: 'default' })
  assert.deepEqual(antigravityStart({ model: 'gemini-4-neon-xhigh', effort: 'xhigh' }, null, agyModels), { model: 'gemini-4-neon', effort: 'default' })
  assert.deepEqual(antigravityStart({ model: 'antigravity-orchestrator', effort: 'high' }, null, agyModels), { model: 'antigravity-orchestrator', effort: 'default' })
  assert.deepEqual(
    shownChoice({ kind: 'antigravity' }, offers, undefined, { model: 'gemini-4-neon', effort: 'high' }),
    { kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
  )
  assert.equal(engineLabel({ kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' }), 'Antigravity · gemini-4-neon · high')
  assert.equal(engineLabel({ kind: 'antigravity', model: 'default', effort: 'default' }), 'Antigravity')
})

test('Persistent is an explicit Custom launch on an advertised model, not a fixed tier effort', () => {
  const astra: ModelChoice = { id: 'openai/gpt-6.3-astra', provider: 'OpenAI', name: 'Astra', efforts: ['off', 'high'], persistent: true }
  const choice = { kind: 'pi', model: astra.id, effort: 'persistent' } as const
  assert.equal(engineOf(choice, [{ ...astra, persistent: undefined }]), null)
  const args = startArgs({ cwd: HOME_FOLDER, choice, engine: engineOf(choice, [astra]) })
  assert.deepEqual(args, { cwd: '~', selectedTier: null, engine: choice })
  assert.deepEqual(checkArguments('hobkin.start', args), { ok: true })
  assert.equal(checkArguments('hobkin.start', { cwd: '~', engine: { kind: 'tier', tier: 'mid', effort: 'persistent' } }).ok, false)
  assert.equal(checkArguments('hobkin.change', { id: 'a1b2c3d4', effort: 'persistent' }).ok, true)
  assert.equal(checkArguments('agent.change', { run: 'work:1', effort: 'persistent' }).ok, false)
  assert.equal(checkArguments('models.select', { model: astra.id, effort: 'persistent' }).ok, false)
})

test('Custom starts on the last custom model and thinking level, clamping when needed and never re-enabling Persistent', () => {
  const offers = engineOffers({ tiers, models, claudeInstalled: true })
  const customOffer = offers.find((offer) => offer.kind === 'pi')!
  const lastCustom = { model: 'openai/gpt-5', effort: 'high' } as const

  assert.deepEqual(customStart(lastCustom, models), { kind: 'pi', model: 'openai/gpt-5', effort: 'high' })
  assert.deepEqual(
    choiceForOffer(customOffer, { kind: 'claude', model: 'opus', effort: 'max' }, { kind: 'pi', ...lastCustom }),
    { kind: 'pi', model: 'openai/gpt-5', effort: 'high' },
  )
  assert.deepEqual(
    shownChoice({ kind: 'pi', model: null, effort: null }, offers, undefined, undefined, lastCustom),
    { kind: 'pi', model: 'openai/gpt-5', effort: 'high' },
  )
  // Clamps an unsupported effort on the remembered model to its nearest supported level.
  assert.deepEqual(customStart({ model: 'openai/gpt-5-mini', effort: 'max' }, models), { kind: 'pi', model: 'openai/gpt-5-mini', effort: 'medium' })
  assert.deepEqual(customStart({ model: 'local/plain', effort: 'high' }, models), { kind: 'pi', model: 'local/plain', effort: 'off' })
  // Never silently re-enables Persistent, and falls back to the first model when the remembered one is gone.
  assert.deepEqual(customStart({ model: 'openai/gpt-5', effort: 'persistent' }, models), { kind: 'pi', model: 'openai/gpt-5', effort: null })
  assert.deepEqual(customStart({ model: 'gone/model', effort: 'high' }, models), { kind: 'pi', model: 'openai/gpt-5', effort: 'high' })
  assert.deepEqual(customStart(null, models), { kind: 'pi', model: 'openai/gpt-5', effort: null })
})
