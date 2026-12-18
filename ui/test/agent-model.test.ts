import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HobkinEngine } from '#shared/protocol/hobkins.ts'
import type { ModelChoice, TierId } from '#shared/tiers/tiers.ts'
import { agentModelOf, agentTierOf, changeFor, changeForTier, changeTarget, choicesFor, effortsOf, modelWords, onClaudeCode, tierWords, type AgentModel } from '../src/app/agent-model.ts'
import type { DurableMark } from '../src/features/hobkins/list.ts'

const astra: ModelChoice = { id: 'openai-codex/gpt-6-astra', name: 'gpt-6-astra', provider: 'OpenAI', efforts: ['medium', 'high', 'xhigh'] }
const opus: ModelChoice = { id: 'anthropic/claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'Anthropic', efforts: ['low', 'medium', 'high'] }
const claudeCodeOpus: ModelChoice = { id: 'claude-code/opus', name: 'opus', provider: 'Claude Code', efforts: ['low', 'high'] }
const choices = [astra, opus, claudeCodeOpus]

/** What every tier runs with in these tests. */
const tierModel = () => ({ model: astra.id, effort: 'xhigh' as const })

/** A durable hobkin on `engine`, between turns, or working on its turn `t1`. */
function hobkin(engine: HobkinEngine, state: DurableMark['state'] = 'waiting') {
  const durable: DurableMark = { id: 'h1', state, run: state === 'working' ? 't1' : null, unseen: false, engine, cwd: '/projects/h1' }
  return { id: 'hobkin:h1', tier: 'mid' as const, durable }
}

/** What each tier runs with in the tier tests: each its own model or level. */
const TIERS: Record<TierId, AgentModel> = {
  fast: { model: 'openai-codex/gpt-6-mini', effort: 'low' },
  mid: { model: astra.id, effort: 'medium' },
  high: { model: astra.id, effort: 'xhigh' },
  max: { model: opus.id, effort: 'high' },
}
const byTier = (tier: TierId) => TIERS[tier]

test('the pill names the tier from the agent’s record while it works on what that tier runs with', () => {
  const session = { id: 'r1', tier: 'mid' as const }

  assert.equal(agentTierOf(session, { tier: 'high' }, TIERS.high, byTier), 'high')
  assert.equal(tierWords('high'), 'High tier')
  // Moved to what Max runs with, from the pill, it runs on Max: hobkin keeps the tier it started on.
  assert.equal(agentTierOf(session, { tier: 'high' }, TIERS.max, byTier), 'max')
  // On a model no tier runs with, it runs on a model of its own.
  assert.equal(agentTierOf(session, { tier: 'high' }, { model: opus.id, effort: 'low' }, byTier), null)
  // What it works on, or what its tier runs with, not known yet: its record stands.
  assert.equal(agentTierOf(session, { tier: 'high' }, { model: null, effort: null }, byTier), 'high')
  assert.equal(agentTierOf(session, { tier: 'high' }, TIERS.max, () => ({ model: null, effort: null })), 'high')
  // On Claude Code its model is never a tier's, and hobkin cannot change it: its record stands.
  assert.equal(agentTierOf({ ...session, onClaudeCode: true }, { tier: 'high' }, { model: 'claude-code/opus', effort: null }, byTier), 'high')
})

test('an agent with no tier on record never reads as one, and a sample agent reads as its own', () => {
  // A routine works on the checks' model: it is never guessed to be the tier that runs the same.
  assert.equal(agentTierOf({ tier: 'fast' }, {}, TIERS.fast, byTier), null)
  assert.equal(agentTierOf({ tier: 'fast' }, { tier: 'cheap' }, TIERS.fast, byTier), null)
  // With no host there is no run, and a sample agent's tier is its own.
  assert.equal(agentTierOf({ tier: 'max' }, undefined, TIERS.max, byTier), 'max')
})

test('a durable hobkin runs on its tier engine, or on the tier whose model and level its Pi engine has', () => {
  assert.equal(agentTierOf(hobkin({ kind: 'tier', tier: 'high' }), undefined, TIERS.high, byTier), 'high')
  // A tier chosen from the pill is saved as that tier's model and level.
  assert.equal(agentTierOf(hobkin({ kind: 'pi', model: opus.id, effort: 'high' }), undefined, TIERS.max, byTier), 'max')
  assert.equal(agentTierOf(hobkin({ kind: 'pi', model: opus.id, effort: 'low' }), undefined, { model: opus.id, effort: 'low' }, byTier), null)
  assert.equal(agentTierOf(hobkin({ kind: 'claude', model: 'opus' }), undefined, { model: 'claude-code/opus', effort: null }, byTier), null)
})

test('a reloaded ⌘N badge uses the recorded choice, not a matching tier in Settings', () => {
  const max = hobkin({ kind: 'claude', tier: 'max', model: 'opus', effort: 'high' })
  const custom = hobkin({ kind: 'pi', tier: null, model: astra.id, effort: 'xhigh' })
  assert.equal(agentTierOf(max, undefined, TIERS.max, byTier), 'max')
  assert.equal(agentTierOf(custom, undefined, TIERS.high, byTier), null)
})

test('a tier choice sends what the tier runs with now, only what differs', () => {
  assert.deepEqual(changeForTier({ model: opus.id, effort: 'low' }, TIERS.high), { model: astra.id, effort: 'xhigh' })
  assert.deepEqual(changeForTier(TIERS.mid, TIERS.high), { effort: 'xhigh' })
  assert.equal(changeForTier(TIERS.high, TIERS.high), null)
  // A tier whose level the window does not know sends its model alone.
  assert.deepEqual(changeForTier(TIERS.mid, { model: opus.id, effort: null }), { model: opus.id })
  // A tier whose model the window cannot name is no choice.
  assert.equal(changeForTier(TIERS.mid, { model: null, effort: 'high' }), null)
})

test("a model reads the way the window names it", () => {
  assert.equal(modelWords(opus.id, choices), 'Claude Opus 5.5')
  // A model Pi does not list now still reads short: its id without the provider.
  assert.equal(modelWords('openrouter/moonshotai/kimi-k2.6', choices), 'moonshotai/kimi-k2.6')
  assert.equal(modelWords('claude-code/opus', choices), 'opus')
  assert.equal(modelWords('claude-code/default', choices), 'claude')
  assert.equal(modelWords(null, choices), null)
})

test("a run works on its own model, and on none when the host names none", () => {
  const run = { id: 'r1', tier: 'max' as const }

  assert.deepEqual(agentModelOf(run, { model: opus.id, effort: 'high' }, tierModel), { model: opus.id, effort: 'high' })
  // A run from an older host names no model: the tier is no stand-in for a running agent.
  assert.deepEqual(agentModelOf(run, {}, tierModel), { model: null, effort: null })
  // With no host, a sample agent shows what its tier runs with.
  assert.deepEqual(agentModelOf(run, undefined, tierModel), { model: astra.id, effort: 'xhigh' })
})

test("a durable hobkin works on its engine's model, and on a tier its turn's or the tier's", () => {
  assert.deepEqual(agentModelOf(hobkin({ kind: 'pi', model: opus.id, effort: 'low' }), undefined, tierModel), { model: opus.id, effort: 'low' })
  assert.deepEqual(agentModelOf(hobkin({ kind: 'claude', model: 'opus', effort: 'high' }), undefined, tierModel), { model: 'claude-code/opus', effort: 'high' })
  assert.deepEqual(agentModelOf(hobkin({ kind: 'claude' }), undefined, tierModel), { model: 'claude-code/default', effort: null })

  const working = hobkin({ kind: 'claude', tier: 'max', model: 'opus', effort: 'high' }, 'working')
  assert.deepEqual(agentModelOf(working, { model: 'claude-code/claude-opus-5-5' }, tierModel), { model: 'claude-code/claude-opus-5-5', effort: null })
  assert.deepEqual(agentModelOf(working, {}, tierModel), { model: null, effort: null })

  const onTier = { kind: 'tier', tier: 'high' } as const
  const turn = { model: opus.id, effort: 'medium' }
  assert.deepEqual(agentModelOf(hobkin(onTier, 'working'), turn, tierModel), { model: opus.id, effort: 'medium' })
  assert.deepEqual(agentModelOf(hobkin(onTier), undefined, tierModel), { model: astra.id, effort: 'xhigh' })
  assert.deepEqual(agentModelOf(hobkin({ kind: 'tier', tier: 'high', effort: 'high' }), undefined, tierModel), { model: astra.id, effort: 'high' })
})

test('a working run changes by its run, a durable hobkin by its id, and a waiting run not at all', () => {
  assert.deepEqual(changeTarget({ id: 'r1' }), { target: { agent: 'r1' } })
  assert.deepEqual(changeTarget(hobkin({ kind: 'tier', tier: 'mid' })), { target: { hobkin: 'h1' } })
  assert.ok('why' in changeTarget({ id: 'r3', waits: { until: '2026-11-25T07:00:00Z' } }))
  assert.ok('why' in changeTarget({ id: 'r4', onClaudeCode: true, waits: { until: '2026-11-25T07:00:00Z' } }))
})

// 079-claude-code-commands
test("an agent on Claude Code changes among Claude Code's models, and the others among Pi's", () => {
  assert.deepEqual(changeTarget({ id: 'r2', onClaudeCode: true }), { target: { agent: 'r2' } })
  assert.deepEqual(changeTarget(hobkin({ kind: 'claude' })), { target: { hobkin: 'h1' } })

  assert.equal(onClaudeCode({ onClaudeCode: true }), true)
  assert.equal(onClaudeCode(hobkin({ kind: 'claude', model: 'opus' })), true)
  assert.equal(onClaudeCode(hobkin({ kind: 'tier', tier: 'mid' })), false)
  assert.equal(onClaudeCode({}), false)

  const listed = (agent: Parameters<typeof choicesFor>[0]) => choicesFor(agent, [astra, opus]).map(({ id }) => id)
  assert.deepEqual(listed(hobkin({ kind: 'claude' })), ['claude-code/default', 'claude-code/opus', 'claude-code/sonnet', 'claude-code/haiku', 'claude-code/fable'])
  assert.deepEqual(listed({}), [astra.id, opus.id])

  // A choice sends Claude Code's model with its level carried over.
  const onOpus = agentModelOf(hobkin({ kind: 'claude', model: 'opus', effort: 'high' }), undefined, tierModel)
  const sonnet = choicesFor(hobkin({ kind: 'claude' }), [])[2]!
  assert.deepEqual(changeFor(onOpus, sonnet), { model: 'claude-code/sonnet', effort: 'high' })
  assert.deepEqual(effortsOf(onOpus.model, choicesFor(hobkin({ kind: 'claude' }), [])), ['low', 'medium', 'high', 'xhigh', 'max'])
})

test('a model choice sends the model with the level carried over, or the nearest one it offers', () => {
  const onAstra = { model: astra.id, effort: 'xhigh' as const }

  assert.deepEqual(changeFor(onAstra, opus), { model: opus.id, effort: 'high' })
  assert.deepEqual(changeFor({ ...onAstra, effort: 'medium' }, opus), { model: opus.id, effort: 'medium' })
  // With no level known, the model goes alone and the agent keeps its own.
  assert.deepEqual(changeFor({ model: null, effort: null }, opus), { model: opus.id })
  // Its own model again asks nothing.
  assert.equal(changeFor(onAstra, astra), null)
})

test('the levels offered are the current model’s own, and none for a model the window does not know', () => {
  assert.deepEqual(effortsOf(opus.id, choices), ['low', 'medium', 'high'])
  assert.deepEqual(effortsOf('claude-code/claude-opus-5-5', choicesFor({ onClaudeCode: true }, [])), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(effortsOf('openrouter/unknown', choices), [])
  assert.deepEqual(effortsOf(null, choices), [])
})

test('switching models while Persistent selects a fixed effort, even on another capable model', () => {
  const current: AgentModel = { model: 'openai/gpt-6.3-astra', effort: 'persistent' }
  const other: ModelChoice = { id: 'openai-codex/gpt-6.3-astra', name: 'Astra', provider: 'Codex', efforts: ['low', 'medium', 'high'], persistent: true }
  assert.deepEqual(changeFor(current, other), { model: other.id, effort: 'medium' })
  assert.deepEqual(changeFor(current, { ...other, efforts: ['high'] }), { model: other.id, effort: 'high' })
  assert.deepEqual(changeFor(current, { ...other, efforts: [] }), { model: other.id, effort: 'off' })
})
