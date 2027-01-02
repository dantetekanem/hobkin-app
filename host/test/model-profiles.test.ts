import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import type { ModelChoice, ModelsState, ProviderAccess } from '#shared/protocol/models.ts'
import { profileOptions, profileRouting } from '#shared/tiers/profiles.ts'
import { compareProfiles, checkCatalog, type ProfileReview } from '../src/model-profiles.ts'
import { createClientTool } from '../src/client-tool.ts'
import { confirmationSheet } from '../src/confirm-sheet.ts'
import { Questions } from '../src/questions.ts'
import { whyNotUsable } from '../src/main-model.ts'
import type { PiModel } from '../src/pi.ts'

test('setup advice distinguishes a new team from a saved choice without sharing custom names or models', () => {
  const team = { balance: false, roles: [{ id: 'books', label: 'Private role', models: [] }] }
  assert.equal(profileRouting({}), 'unsupported')
  assert.equal(profileRouting({ specialistsSupported: false, specialists: { ...team, mode: 'specialists' } }), 'unsupported')
  assert.equal(profileRouting({ specialistsSupported: true }), 'available')
  assert.equal(profileRouting({ specialistsSupported: true, specialists: { ...team, mode: 'specialists' } }), 'active')
  assert.equal(profileRouting({ specialistsSupported: true, specialists: { ...team, mode: 'tiers' } }), 'tiers')
})

const key: ProviderAccess = { id: 'openai', name: 'OpenAI', connected: true, connectedBy: 'key',
  apiKey: { label: 'Key', env: ['NEVER_IN_A_REVIEW'] }, signIn: { label: 'Subscription', subscription: true }, defaultModel: 'gpt-6-sol' }
const model = (id: string, price?: number, thinking = ['low', 'medium', 'high', 'max']): ModelChoice => ({
  id, provider: 'openai', name: id, contextWindow: 128000, thinking,
  ...(price === undefined ? {} : { cost: { input: price, output: price * 5 } }),
})
const usable = [model('gpt-6-sol', 2), model('gpt-6-astra', 8), model('gpt-6-luna', 0.1), model('gpt-6.2-astra', 10), model('gpt-6-terra', 1)]
const catalog: ModelsState = { providers: [key], models: [
  ...usable, model('unknown'), model('zero', 0), model('bad', -1),
  { ...model('foreign', 0.002), accountId: 'launcher' }, { ...model('other', 0.001), provider: 'other' },
] }

test('three configurations only use the selected account and real efforts; High and Max stay strong even in Light', () => {
  const result = profileOptions(catalog, 'openai')!
  assert.equal(result.access, 'key')
  assert.equal(result.available, 8)
  assert.deepEqual(Object.keys(result.profiles), ['Light', 'Balanced', 'Heavy'])
  const { Light, Balanced, Heavy } = result.profiles
  assert.deepEqual(Light.lead, { model: 'openai/gpt-6-luna', effort: 'low' })
  assert.deepEqual(Balanced.lead, { model: 'openai/gpt-6-sol', effort: 'medium' })
  assert.deepEqual(Heavy.lead, { model: 'openai/gpt-6.2-astra', effort: 'high' })
  for (const profile of Object.values(result.profiles)) {
    assert.deepEqual(profile.tiers.max, { model: 'openai/gpt-6.2-astra', effort: 'max' })
    assert.equal(profile.tiers.high.effort, 'high')
    for (const binding of [profile.lead, profile.checks, ...Object.values(profile.tiers)]) {
      assert.equal(whyNotUsable(catalog, binding.model, binding.effort), null)
    }
  }
  assert.equal(result.candidates.find(row => row.model.endsWith('/zero'))?.cost, undefined)
  assert.equal(result.candidates.find(row => row.model.endsWith('/bad'))?.cost, undefined)
  assert.equal(profileOptions(catalog, 'other'), null)
  assert.equal(profileOptions({ ...catalog, providers: [{ ...key, connected: false }] }, key.id), null)
  assert.equal(JSON.stringify(result).includes('NEVER_IN_A_REVIEW'), false)
})

test('one fixed model still gives three honest proposals; the runtime model can belong to a launcher', () => {
  const single = { providers: [{ ...key, id: 'launcher', name: 'private launcher command', connectedBy: 'launcher' as const }],
    models: [{ ...model('only', undefined, ['off']), provider: 'proxy', accountId: 'launcher' }] }
  const result = profileOptions(single)!
  assert.equal(result.access, 'launcher')
  assert.equal(result.available, 1)
  assert.deepEqual(Object.values(result.profiles).map(p => p.lead), Array(3).fill({ model: 'proxy/only', effort: 'off' }))
  assert.doesNotMatch(JSON.stringify(result), /private launcher/)
})

test('scan the whole API catalog once, including late bargains and long context, without filling the chat context', () => {
  const models = Array.from({ length: 500 }, (_, i) => model('m' + i, 5))
  const wide = { ...model('wide', 4), contextWindow: 2000000 }
  const many = { providers: [key], models: [...models, ...usable, model('tiny', 0.01), wide] }
  const result = profileOptions(many)!
  assert.equal(result.available, 507)
  assert.ok(result.candidates.length <= 24)
  assert.equal(result.profiles.Light.lead.model, 'openai/tiny')
  assert.ok(result.candidates.some(row => row.model === 'openai/wide'))
  assert.deepEqual(profileOptions({ ...many, models: many.models.toReversed() })?.profiles, result.profiles)
})

function review(overrides: Partial<ProfileReview> = {}) {
  const events: string[] = []
  const options: ProfileReview = {
    current: () => true,
    confirm: async question => {
      events.push('approved')
      assert.match(question, /openai\/gpt-6\.2-astra/)
      return true
    },
    check: async (reviewer, rows) => {
      events.push(reviewer.model)
      assert.equal(reviewer.effort, 'high')
      assert.doesNotMatch(JSON.stringify(rows), /NEVER_IN_A_REVIEW|foreign|other/)
      return [rows.findIndex(row => row.model.endsWith('luna')), rows.findIndex(row => row.model.endsWith('terra')), rows.findIndex(row => row.model.endsWith('6.2-astra'))]
    },
    ...overrides,
  }
  return { events, options }
}

test('the physical Pi reviewer gets just the shortlist once, without tools or retries', async () => {
  const catalog = profileOptions({ providers: [key], models: usable })!
  const reviewer = catalog.reviewer!
  const target = { id: 'gpt-6.2-astra', provider: 'openai', name: 'Private provider label', reasoning: true }
  const calls: unknown[] = []
  const signal = new AbortController().signal
  const runtime = {
    getPhysicalModel: () => target,
    getProviderAuthStatus: () => ({ configured: true, source: 'models_json_key' }),
    listCredentials: async () => [],
    completeSimple: async (model: PiModel, context: unknown, options: unknown) => {
      calls.push({ model, context, options })
      return { role: 'assistant', provider: 'openai', model: target.id, stopReason: 'stop', content: [{ type: 'text', text: '[0,1,2]' }] }
    },
  }
  assert.deepEqual(await checkCatalog(runtime, catalog, reviewer, catalog.candidates, signal), [0, 1, 2])
  assert.equal(calls.length, 1)
  const call = calls[0] as { context: { tools: unknown[] }; options: { signal: AbortSignal; maxRetries: number; reasoning: string } }
  assert.deepEqual(call.context.tools, [])
  assert.equal(call.options.signal, signal)
  assert.equal(call.options.maxRetries, 0)
  assert.equal(call.options.reasoning, 'high')
  assert.doesNotMatch(JSON.stringify(call.context), /Private provider|NEVER_IN_A_REVIEW/)
  await assert.rejects(checkCatalog({ ...runtime, getPhysicalModel: () => undefined }, catalog, reviewer, catalog.candidates, signal))
  await assert.rejects(checkCatalog({ ...runtime, getProviderAuthStatus: () => ({ configured: true, source: 'stored' }) }, catalog, reviewer, catalog.candidates, signal))
  assert.equal(calls.length, 1)
})

test('one approved strong reviewer can adjust all three suggestions on a large API route, never a save', async () => {
  const { events, options } = review()
  const api = profileOptions({ ...catalog, providers: [{ ...key, connectedBy: 'environment' }] })!
  const before = structuredClone(api)
  const result = await compareProfiles(api, options)
  assert.equal(result.review, 'checked')
  assert.equal(result.profiles.Balanced.lead.model, 'openai/gpt-6-terra')
  assert.deepEqual(events, ['approved', 'openai/gpt-6.2-astra'])
  assert.deepEqual(api, before)
})

test('no second call for a subscription that offers keys, a small API, a capable main, or a declined check', async () => {
  const { events, options } = review()
  const subscribed = profileOptions({ ...catalog, providers: [{ ...key, connectedBy: 'sign-in' }] })!
  const small = profileOptions({ ...catalog, models: usable.slice(0, 3) })!
  const api = profileOptions(catalog)!
  for (const local of [subscribed, small]) assert.equal((await compareProfiles(local, options)).review, 'chat')
  assert.equal((await compareProfiles(api, options, 'openai/gpt-6.2-astra')).review, 'chat')
  assert.equal((await compareProfiles(api, { ...options, confirm: async () => false })).review, 'declined')
  assert.equal((await compareProfiles(api)).review, 'unavailable')
  assert.deepEqual(events, [])
})

test('a large routed API account should not pick the first small model as its reviewer just because it offers max', () => {
  const routed = { ...key, id: 'openrouter', defaultModel: 'openai/gpt-6-luna' }
  const models = [...usable, model('gpt-6.3-astra:batch', 0.01)].map(model => ({ ...model, provider: 'openrouter', id: 'openai/' + model.id }))
  const result = profileOptions({ providers: [routed], models })!
  assert.equal(result.profiles.Balanced.lead.model, 'openrouter/openai/gpt-6-luna')
  assert.equal(result.reviewer?.model, 'openrouter/openai/gpt-6.2-astra')
  assert.equal(result.profiles.Heavy.tiers.max.model, result.reviewer?.model)
  assert.ok(result.candidates.every(row => !row.model.endsWith(':batch')))
})

test('on another API, use the newest strong family instead of a lightweight model with the same effort ceiling', () => {
  const provider = { ...key, id: 'google', defaultModel: 'gemini-4-hydrogen' }
  const models = ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4.2-neon', 'gemini-4.10-neon'].map(id =>
    ({ ...model(id, 1, ['xhigh', 'high', 'low']), provider: provider.id }))
  const result = profileOptions({ providers: [provider], models })!
  assert.deepEqual(result.reviewer, { model: 'google/gemini-4.10-neon', effort: 'high' })
  assert.equal(result.profiles.Heavy.tiers.max.effort, 'xhigh')
})

test('the separate reviewer must think at high or higher, including on a sparse catalog', () => {
  const sparse = profileOptions({ providers: [key], models: [
    model('gpt-6-sol', 1, ['medium']), model('other', 2, ['low']), model('long', 1, ['off']),
    model('gpt-6-astra', 4, ['medium', 'max']),
  ] })!
  assert.deepEqual(sparse.reviewer, { model: 'openai/gpt-6-astra', effort: 'max' })
  assert.equal(sparse.profiles.Heavy.lead.effort, 'max')
})

test('the chat tool needs a matching native approval; cancelling the turn retires its question', async t => {
  const pipe = new PassThrough()
  const window = Object.assign(new EventEmitter(), { send() {} })
  const questions = new Questions({ canShow: () => true, typing: () => false, onChange() {} })
  const sheet = confirmationSheet(questions, () => window, pipe)
  t.after(() => { sheet.close(); questions.close(); pipe.destroy() })
  const api = profileOptions(catalog)!
  const { events, options } = review({ confirm: sheet.promptFor('Models', { approveLabel: 'Check once', cancelLabel: 'Use chat only' }) })
  const tool = createClientTool({ run: async (_name, _args, signal) => {
    assert.ok(signal)
    return { ok: true, value: await compareProfiles(api, { ...options, signal }) }
  } })
  const ask = (turn: AbortController) => tool.execute('compare', { action: 'run', name: 'models.profiles' }, turn.signal)
  const turn = new AbortController()
  const pending = ask(turn)
  const first = questions.current()!
  assert.match(first.question, /gpt-6\.2-astra/)
  assert.match(first.tldr ?? '', /may cost money/)
  assert.deepEqual(first.choices.map(choice => choice.label), ['Use chat only', 'Check once'])
  assert.throws(() => questions.answer(first.id, { value: 'start' }, first.revision))
  turn.abort()
  await assert.rejects(pending, /changed/)
  assert.equal(questions.current(), null)
  const next = ask(new AbortController())
  const second = questions.current()!
  pipe.write(`start:${first.id}:${first.revision}\n`)
  assert.equal(questions.current(), second)
  assert.deepEqual(events, [])
  pipe.write(`start:${second.id}:${second.revision}\n`)
  assert.match((await next).content[0]!.text, /"review":"checked"/)
  assert.deepEqual(events, ['openai/gpt-6.2-astra'])
})

test('a lost confirmation keeps the local options, and an aborted turn cannot dispatch', async () => {
  const api = profileOptions(catalog)!
  const { events, options } = review({ confirm: async () => { throw Error('no window') } })
  const fallback = await compareProfiles(api, options)
  assert.equal(fallback.review, 'unavailable')
  assert.deepEqual(fallback.profiles, api.profiles)
  const control = new AbortController()
  await assert.rejects(compareProfiles(api, { ...options, signal: control.signal, confirm: async () => { control.abort(); return true } }), /changed/)
  assert.deepEqual(events, [])
})

test('stale approval or reply cannot cross connections; fabricated picks or errors do not enter the proposals', async () => {
  const api = profileOptions(catalog)!
  let valid = true
  const { events, options } = review({ current: () => valid })
  await assert.rejects(compareProfiles(api, { ...options, confirm: async () => { valid = false; return true } }), /changed/)
  assert.deepEqual(events, [])
  valid = true
  await assert.rejects(compareProfiles(api, { ...options, check: async () => { valid = false; return [0, 1, 2] } }), /changed/)
  valid = true
  for (const check of [async () => [-1, 0, 1], async () => [0, 1, 500], async () => 'untrusted',
    async () => [0, 1, 2, 3], async () => { throw Error('private credential') }]) {
    const result = await compareProfiles(api, { ...options, check })
    assert.equal(result.review, 'unavailable')
    assert.deepEqual(result.profiles, api.profiles)
    assert.doesNotMatch(JSON.stringify(result), /private credential|untrusted/)
  }
})
