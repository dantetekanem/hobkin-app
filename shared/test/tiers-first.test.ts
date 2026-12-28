import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelChoice, ModelsState, ProviderAccess } from '../protocol/models.ts'
import { pickFirstModels, pickPiDefault } from '../tiers/first-models.ts'
import type { HostTiers } from '../tiers/tiers.ts'

// Providers and models as the host's models slice sends them. `defaultModel` is Pi's own default for the provider.
const subscription = { label: 'Sign in', subscription: true }
const CODEX: ProviderAccess = { id: 'openai-codex', name: 'OpenAI Codex', signIn: subscription, connected: true, connectedBy: 'sign-in', defaultModel: 'gpt-6.1-sol' }
const ANTHROPIC: ProviderAccess = { id: 'anthropic', name: 'Anthropic', signIn: subscription, connected: true, connectedBy: 'sign-in', defaultModel: 'claude-opus-4-8' }
const COPILOT: ProviderAccess = { id: 'github-copilot', name: 'GitHub Copilot', signIn: subscription, connected: true, connectedBy: 'sign-in', defaultModel: 'gpt-6.1-sol' }

const ALL = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const model = (provider: string, id: string, name: string, thinking: string[], price?: [number, number]): ModelChoice => ({
  id,
  provider,
  name,
  thinking,
  contextWindow: null,
  ...(price ? { cost: { input: price[0], output: price[1] } } : {}),
})

// Pi's own lists for each subscription, with Pi's prices.
const CODEX_MODELS = [
  model('openai-codex', 'gpt-5.6-luna', 'GPT-5.6 Luna', ALL, [0.2, 1.2]),
  model('openai-codex', 'gpt-6-astra', 'GPT-6 Astra', ALL.slice(1), [10, 50]),
  model('openai-codex', 'gpt-6-luna', 'GPT-6 Luna', ALL, [0.1, 0.5]),
  model('openai-codex', 'gpt-6.1-sol', 'GPT-6.1 Sol', ALL.slice(1), [2, 10]),
  model('openai-codex', 'gpt-6.1-terra', 'GPT-6.1 Terra', ALL, [1, 5]),
]
const ANTHROPIC_MODELS = [
  model('anthropic', 'claude-haiku-4-5', 'Claude Haiku 4.5', ALL.slice(0, 5), [1, 5]),
  model('anthropic', 'claude-haiku-5-5', 'Claude Haiku 5.5', ['off', 'low', 'medium', 'high', 'xhigh', 'max'], [0.1, 0.5]),
  model('anthropic', 'claude-opus-4-8', 'Claude Opus 4.8', ALL, [5, 25]),
]
const COPILOT_MODELS = [
  model('github-copilot', 'claude-haiku-5.5', 'Claude Haiku 5.5', ALL, [0.1, 0.5]),
  model('github-copilot', 'gpt-5.4-nano', 'GPT-5.4 nano', ALL.slice(1, 6), [0.2, 1.25]),
  model('github-copilot', 'gpt-6-luna', 'GPT-6 Luna', ['off', 'low', 'medium', 'high', 'xhigh', 'max'], [0.1, 0.5]),
  model('github-copilot', 'gpt-6.1-sol', 'GPT-6.1 Sol', ['low', 'medium', 'high', 'xhigh', 'max'], [2, 10]),
]

/** A pick as `provider/id level` for Hobkin and each tier, so a whole pick reads on a few lines. */
const said = ({ model, effort }: { model: string; effort: string }) => `${model} ${effort}`

function picked(state: ModelsState) {
  const pick = pickFirstModels(state)
  if (!pick) return null

  const { fast, mid, high, max } = pick.tiers
  return {
    provider: pick.provider.id,
    lead: said(pick.lead),
    fast: said(fast),
    mid: said(mid),
    high: said(high),
    max: said(max),
  }
}

test("one subscription: chat starts on Pi's default and demanding work gets the strongest available model", () => {
  assert.deepEqual(picked({ providers: [CODEX], models: CODEX_MODELS }), {
    provider: 'openai-codex',
    lead: 'openai-codex/gpt-6.1-sol medium',
    fast: 'openai-codex/gpt-6-luna low',
    mid: 'openai-codex/gpt-6.1-sol medium',
    high: 'openai-codex/gpt-6-astra high',
    max: 'openai-codex/gpt-6-astra max',
  })
  assert.deepEqual(picked({ providers: [ANTHROPIC], models: ANTHROPIC_MODELS }), {
    provider: 'anthropic',
    lead: 'anthropic/claude-opus-4-8 medium',
    fast: 'anthropic/claude-haiku-5-5 low',
    mid: 'anthropic/claude-opus-4-8 medium',
    high: 'anthropic/claude-opus-4-8 high',
    max: 'anthropic/claude-opus-4-8 max',
  })
  // Claude Haiku is as cheap, but it is not the default's kind. GPT-5.4 nano is cheaper than the default, but stops at xhigh.
  assert.deepEqual(picked({ providers: [COPILOT], models: COPILOT_MODELS }), {
    provider: 'github-copilot',
    lead: 'github-copilot/gpt-6.1-sol medium',
    fast: 'github-copilot/gpt-6-luna low',
    mid: 'github-copilot/gpt-6.1-sol medium',
    high: 'github-copilot/gpt-6.1-sol high',
    max: 'github-copilot/gpt-6.1-sol max',
  })
})

test('High and Max choose the newest usable Astra on this account, regardless of price or catalog order', () => {
  const latest = model(CODEX.id, 'gpt-6.10-astra', 'Astra 6.10', ['high', 'xhigh', 'max'])
  const earlier = model(CODEX.id, 'gpt-6.3-astra', 'Astra 6.3', ALL, [8, 40])
  const elsewhere = model('openai', 'gpt-7-astra', 'Astra 7', ALL)
  const disabled = model(CODEX.id, 'gpt-8-astra', 'Astra 8', ['off'])
  const models = [latest, earlier, elsewhere, ...CODEX_MODELS, disabled]
  for (const ordered of [models, models.toReversed()]) {
    const state = { providers: [CODEX], models: ordered }
    const pick = picked(state)
    assert.equal(pick?.high, 'openai-codex/gpt-6.10-astra high')
    assert.equal(pick?.max, 'openai-codex/gpt-6.10-astra max')
    assert.equal(pick?.lead, 'openai-codex/gpt-6.1-sol medium')
    assert.equal(pick?.fast, 'openai-codex/gpt-6-luna low')
    assert.equal(pickPiDefault(state, CODEX.id, UNCHOSEN)?.tiers.max.model, latest.provider + '/' + latest.id)
  }
})

test('Max uses the highest effort the selected Astra supports, and stays on this provider when none is usable', () => {
  const sol = model('openai', 'gpt-6.2-sol', 'Sol', ALL)
  const account = { ...CODEX, id: 'openai', defaultModel: sol.id }
  const astra = model('openai', 'gpt-6.3-astra', 'Astra', ['medium', 'high', 'xhigh'])
  assert.equal(picked({ providers: [account], models: [sol, astra] })?.max, 'openai/gpt-6.3-astra xhigh')
  assert.equal(picked({ providers: [account], models: [sol, ...CODEX_MODELS] })?.max, 'openai/gpt-6.2-sol max')
})

test('the checks run on the mid pick', () => {
  for (const state of [{ providers: [CODEX], models: CODEX_MODELS }, { providers: [ANTHROPIC], models: ANTHROPIC_MODELS }]) {
    const pick = pickFirstModels(state)

    assert.deepEqual(pick?.checks, pick?.tiers.mid)
  }
})

test('each pick carries the name Pi gives the model and the provider', () => {
  const pick = pickFirstModels({ providers: [CODEX], models: CODEX_MODELS })
  assert.deepEqual(pick?.provider, { id: 'openai-codex', name: 'OpenAI Codex' })
  assert.deepEqual(pick?.lead, { model: 'openai-codex/gpt-6.1-sol', name: 'GPT-6.1 Sol', effort: 'medium' })
  assert.deepEqual(pick?.tiers.fast, { model: 'openai-codex/gpt-6-luna', name: 'GPT-6 Luna', effort: 'low' })
})

test('a thinking level a model lacks moves to the nearest it has, and max takes the most it allows', () => {
  const narrow = picked({
    providers: [{ ...ANTHROPIC, defaultModel: 'gemini-pro' }],
    models: [model('anthropic', 'gemini-pro', 'Narrow', ['medium', 'high'])],
  })
  assert.deepEqual(narrow, {
    provider: 'anthropic',
    lead: 'anthropic/gemini-pro medium',
    fast: 'anthropic/gemini-pro medium',
    mid: 'anthropic/gemini-pro medium',
    high: 'anthropic/gemini-pro high',
    max: 'anthropic/gemini-pro high',
  })
})

test('fast stays on the default when nothing cheaper of its kind thinks as hard, or when Pi knows no prices', () => {
  // Cheaper, but stops at high while the default reaches max.
  const olderOnly = [model('anthropic', 'claude-haiku-4-5', 'Claude Haiku 4.5', ALL.slice(0, 5), [1, 5]), model('anthropic', 'claude-opus-4-8', 'Claude Opus 4.8', ALL, [5, 25])]
  assert.equal(picked({ providers: [ANTHROPIC], models: olderOnly })?.fast, 'anthropic/claude-opus-4-8 low')
  // Cheaper, but cannot think at all.
  const plainCheap = [model('anthropic', 'claude-plain', 'Plain', ['off'], [0.1, 0.1]), model('anthropic', 'claude-opus-4-8', 'Claude Opus 4.8', ALL, [5, 25])]
  assert.equal(picked({ providers: [ANTHROPIC], models: plainCheap })?.fast, 'anthropic/claude-opus-4-8 low')
  // No prices at all, as from a launcher or a local model.
  const unpriced = CODEX_MODELS.map(({ id, provider, name, thinking, contextWindow }) => ({ id, provider, name, thinking, contextWindow }))
  assert.equal(picked({ providers: [CODEX], models: unpriced })?.fast, 'openai-codex/gpt-6.1-sol low')
  // A price for the cheap one, but none for the default: nothing to compare with.
  const defaultUnpriced = CODEX_MODELS.map((entry) => (entry.id === 'gpt-6.1-sol' ? { ...entry, cost: undefined } : entry))
  assert.equal(picked({ providers: [CODEX], models: defaultUnpriced })?.fast, 'openai-codex/gpt-6.1-sol low')
})

test("several accounts: the OpenAI subscription first, then keys with OpenAI's first, and other subscriptions last, each in Pi's order", () => {
  // The user, 2026-11-26: Hobkin supports OpenAI and Claude Code, and Pi is required, so it needs an API key or the
  // OpenAI subscription. Claude's subscription is used through Claude Code agents, not through Pi.
  const byKey = (provider: ProviderAccess): ProviderAccess => ({ ...provider, connectedBy: 'key' })
  const OPENAI: ProviderAccess = { id: 'openai', name: 'OpenAI', signIn: subscription, connected: true, connectedBy: 'sign-in', defaultModel: 'gpt-6.1-sol' }
  const GROQ: ProviderAccess = { id: 'groq', name: 'Groq', connected: true, connectedBy: 'environment', defaultModel: 'gpt-oss' }
  const MISTRAL: ProviderAccess = { id: 'mistral', name: 'Mistral', connected: true, connectedBy: 'environment' }
  const LAUNCHER: ProviderAccess = { id: 'company', name: 'Company', connected: true, connectedBy: 'launcher' }
  const models = [
    ...ANTHROPIC_MODELS,
    ...COPILOT_MODELS,
    ...CODEX_MODELS,
    model('openai', 'gpt-6.1-sol', 'GPT-6.1 Sol', ALL),
    model('groq', 'gpt-oss', 'GPT OSS', ALL),
    model('mistral', 'devstral', 'Devstral', ALL),
    model('company', 'big', 'Big', ALL),
  ]
  const from = (...providers: ProviderAccess[]) => picked({ providers, models })?.provider

  assert.equal(from(ANTHROPIC, COPILOT, GROQ, CODEX), 'openai-codex')
  assert.equal(from(OPENAI, CODEX), 'openai-codex', 'both are the OpenAI subscription: Codex first')
  assert.equal(from(GROQ, OPENAI), 'openai', 'OpenAI signed in with ChatGPT is the OpenAI subscription too')
  // Then every provider reached by a key, OpenAI's first, then in Pi's order.
  assert.equal(from(ANTHROPIC, MISTRAL, byKey(OPENAI)), 'openai')
  assert.equal(from(ANTHROPIC, COPILOT, MISTRAL, GROQ), 'mistral')
  assert.equal(from(byKey(ANTHROPIC), MISTRAL), 'anthropic', 'a Claude key is a key')
  assert.equal(from(COPILOT, LAUNCHER), 'company', "a work computer's launcher is no subscription")
  // Other subscriptions only when nothing else is connected, in Pi's order.
  assert.equal(from(ANTHROPIC, COPILOT), 'anthropic')
  assert.equal(from(COPILOT), 'github-copilot')
})

test('only a connected provider Pi lists a model for counts', () => {
  const offline = { ...CODEX, connected: false }
  assert.equal(picked({ providers: [offline, ANTHROPIC], models: [...CODEX_MODELS, ...ANTHROPIC_MODELS] })?.provider, 'anthropic')
  assert.equal(picked({ providers: [CODEX, ANTHROPIC], models: ANTHROPIC_MODELS })?.provider, 'anthropic', 'connected, but Pi lists none of its models')
  assert.equal(pickFirstModels({ providers: [offline], models: CODEX_MODELS }), null)
  assert.equal(pickFirstModels({ providers: [], models: [] }), null)
})

test("with no default Pi can use, the first model Pi lists that thinks", () => {
  const listed = [model('openai-codex', 'gpt-4o', 'GPT-4o', ['off'], [2.5, 10]), ...CODEX_MODELS]
  assert.equal(picked({ providers: [{ ...CODEX, defaultModel: undefined }], models: listed })?.lead, 'openai-codex/gpt-5.6-luna medium')
  assert.equal(picked({ providers: [{ ...CODEX, defaultModel: 'gpt-9-gone' }], models: listed })?.lead, 'openai-codex/gpt-5.6-luna medium')
})

test('a default whose id holds a slash is found as Pi names it', () => {
  const openrouter: ProviderAccess = { id: 'openrouter', name: 'OpenRouter', connected: true, connectedBy: 'key', defaultModel: 'moonshotai/kimi-k2.6' }
  const routed = [model('openrouter', 'z-ai/glm-5', 'GLM 5', ['low', 'medium', 'high']), model('openrouter', 'moonshotai/kimi-k2.6', 'Kimi K2.6', ['low', 'medium', 'high'])]
  assert.equal(picked({ providers: [openrouter], models: routed })?.lead, 'openrouter/moonshotai/kimi-k2.6 medium')
})

test('a provider whose models cannot think gets its first model on every tier, thinking off', () => {
  const groq: ProviderAccess = { id: 'groq', name: 'Groq', connected: true, connectedBy: 'environment' }
  assert.deepEqual(picked({ providers: [groq], models: [model('groq', 'llama-4', 'Llama 4', ['off'])] }), {
    provider: 'groq',
    lead: 'groq/llama-4 off',
    fast: 'groq/llama-4 off',
    mid: 'groq/llama-4 off',
    high: 'groq/llama-4 off',
    max: 'groq/llama-4 off',
  })
})

// Hobkin's tiers on a home where nothing was chosen: every tier follows the chat or the checks, at their levels.
const UNCHOSEN: HostTiers = {
  lead: { model: null, effort: 'medium' },
  tiers: {
    fast: { model: null, effort: 'low', follows: 'background' },
    mid: { model: null, effort: 'medium', follows: 'main' },
    high: { model: null, effort: 'medium', follows: 'main' },
    max: { model: null, effort: 'medium', follows: 'main' },
  },
  review: { reviewer: 'high', quick: 'fast' },
}

test("a provider connected later: everything on Pi's default for it, each keeping its thinking level", () => {
  // The user, 2026-11-26, of Connect a model outside the setup: "it can but will use pi default".
  const pick = pickPiDefault({ providers: [ANTHROPIC, CODEX], models: [...ANTHROPIC_MODELS, ...CODEX_MODELS] }, 'anthropic', UNCHOSEN)

  assert.deepEqual(pick?.provider, { id: 'anthropic', name: 'Anthropic' })
  assert.equal(said(pick!.lead), 'anthropic/claude-opus-4-8 medium')
  assert.equal(said(pick!.checks), 'anthropic/claude-opus-4-8 low', 'the checks keep the level the fast tier follows')
  assert.deepEqual(Object.values(pick!.tiers).map(said), [
    'anthropic/claude-opus-4-8 low',
    'anthropic/claude-opus-4-8 medium',
    'anthropic/claude-opus-4-8 medium',
    'anthropic/claude-opus-4-8 medium',
  ])
})

test('a provider connected later: a level its default lacks moves to the nearest it has', () => {
  const narrow: ModelsState = {
    providers: [{ ...ANTHROPIC, defaultModel: 'narrow' }],
    models: [model('anthropic', 'narrow', 'Narrow', ['high', 'xhigh'])],
  }

  const pick = pickPiDefault(narrow, 'anthropic', UNCHOSEN)

  assert.equal(said(pick!.lead), 'anthropic/narrow high')
  assert.equal(said(pick!.tiers.fast), 'anthropic/narrow high')
})

test('a provider connected later that Pi lists no model for, or that is not connected, gives nothing', () => {
  assert.equal(pickPiDefault({ providers: [ANTHROPIC], models: CODEX_MODELS }, 'anthropic', UNCHOSEN), null)
  assert.equal(pickPiDefault({ providers: [{ ...ANTHROPIC, connected: false }], models: ANTHROPIC_MODELS }, 'anthropic', UNCHOSEN), null)
  assert.equal(pickPiDefault({ providers: [ANTHROPIC], models: ANTHROPIC_MODELS }, 'nobody', UNCHOSEN), null)
})
