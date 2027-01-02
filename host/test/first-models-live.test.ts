import assert from 'node:assert/strict'
import { readFileSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { initialize, updateConfig } from 'hobkin/src/cli/config.mjs'
import { piCliPath } from 'hobkin/src/cli/pi-installation.mjs'
import type { PiSetup } from '#shared/protocol/setup.ts'
import { DesktopPi } from '../src/pi/desktop.ts'
import { privatePiInstaller, privatePiProject } from '../src/pi/private.ts'
import { withEnvironment } from './pi-folder.ts'
import type { FirstModels } from '#shared/tiers/first-models.ts'
import { profileOptions } from '#shared/tiers/profiles.ts'
import { compareProfiles, checkCatalog } from '../src/model-profiles.ts'
import { afterTest, Client, fakeModelAccess, fakeModelServer, hostFor, piFolderFor, temporaryDirectory } from './support.ts'

// Pi reads keys from the environment. This file runs in a process of its own, so taking them out here touches nothing else.
for (const name of Object.keys(process.env)) {
  if (/(_API_KEY|_TOKEN|_SECRET|_KEY_ID)$|^(AWS|GOOGLE|GCLOUD|AZURE|CLOUDFLARE|ANTHROPIC|OPENAI|DEEPSEEK)_/.test(name)) delete process.env[name]
}
// Pi's catalog is its own built-in copy: no look at pi.dev.
process.env.PI_OFFLINE = '1'

// Every request this process makes passes here, and only this machine may be reached.
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.hostname !== '127.0.0.1') throw Error(`This test reaches nothing but this machine, not ${url.origin}.`)
  return realFetch(input, init)
}

test('an upgrade without bundled Pi can reconnect the saved model in place after one explicit install', { timeout: 20000 }, async t => {
  const home = temporaryDirectory(t)
  const root = join(home, '.hobkin')
  const server = await fakeModelServer(t, request => ({ text: `Back on ${request.model}.` }))
  const agent = piFolderFor(t, server.baseUrl)
  withEnvironment(t, { HOME: home, PI_CODING_AGENT_DIR: agent, HOBKIN_PI_HOME: privatePiProject(root) })
  initialize(root, { cwd: root })
  const config = updateConfig(root, current => ({ ...current, main: { ...current.main, model: 'deepseek/deepseek-v4-pro', effort: 'high' } }))
  const auth = readFileSync(join(agent, 'auth.json'))
  let installs = 0
  const desktopPi = new DesktopPi({ root, find: () => null, local: () => piCliPath() ? 'private' : null })
  const installPi = privatePiInstaller(root, async (_bun, _args, stage) => {
    installs++
    // Use the pinned SDK and CLI already in the checkout. No network, npm or global Pi.
    const runtime = dirname(fileURLToPath(import.meta.resolve('hobkin/package.json')))
    symlinkSync(join(runtime, 'node_modules'), join(stage, 'node_modules'), 'dir')
  })
  const host = await hostFor(t, { root, live: true, desktopPi, installPi, openUrl: () => assert.fail('unexpected login') })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  const view = await client.until(v => v.signIn?.status === 'signed-out', 'the signed-out Mac')
  assert.deepEqual(view.models, { providers: [], models: [], piMissing: true })
  await client.run('models.update')
  assert.equal(client.view.models?.piMissing, true)
  assert.equal(installs, 0)
  const installed = await client.run<PiSetup>('setup.install-pi')
  assert.equal(installed.source, 'private')
  assert.equal(installed.matches, true)
  await client.live()
  assert.equal(client.view.signIn?.status, 'signed-in')
  assert.equal(client.view.models?.piMissing, undefined)
  assert.equal(installs, 1)
  assert.deepEqual(await client.run('tiers.first', { provider: 'deepseek' }), { set: false, why: 'chosen' })
  await client.run('conversation.send', { text: 'hello' })
  await client.until(v => v.messages.some(m => m.role === 'assistant' && m.content === 'Back on deepseek-v4-pro.'), 'a reply on the old model')
  assert.deepEqual(server.requests.map(r => r.model), ['deepseek-v4-pro'])
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')).main, config.main)
  assert.ok(readFileSync(join(agent, 'auth.json')).equals(auth), 'the existing account stayed untouched')
})

test("on a new home the setup's account step sets Hobkin's model and tiers from the account once, and the first chat runs on them", async (t) => {
  const server = await fakeModelServer(t, (request) => ({ text: `Reply from ${request.model}.` }))
  // DeepSeek by key, the only account. Pi's own settings would start it on DeepSeek Flash.
  const agent = piFolderFor(t, server.baseUrl, { providers: ['deepseek'] })
  process.env.PI_CODING_AGENT_DIR = agent
  const root = join(temporaryDirectory(t), 'home')
  const { piModelAccess } = await import('../src/model-access.ts')
  const pi = await piModelAccess({ authPath: join(agent, 'auth.json'), modelsPath: join(agent, 'models.json'), modelsStorePath: join(agent, 'models-store.json') })
  const opened: string[] = []
  const host = await hostFor(t, { root, live: true, access: async () => pi, openUrl: (url: string) => void opened.push(url) })
  const client = await Client.connect(host)
  await client.live()

  // Pi's default for DeepSeek is V4 Pro, which thinks off, high or max, so medium moves up to high. Flash is cheaper and reaches max too.
  const first = await client.run<FirstModels>('tiers.first', {})
  assert.ok(first.set)
  assert.equal(first.applied, true)
  assert.deepEqual(first.lead, { model: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', effort: 'high' })
  assert.deepEqual(
    Object.fromEntries(Object.entries(first.tiers).map(([tier, { model, effort }]) => [tier, `${model} ${effort}`])),
    { fast: 'deepseek/deepseek-flash low', mid: 'deepseek/deepseek-v4-pro high', high: 'deepseek/deepseek-v4-pro high', max: 'deepseek/deepseek-v4-pro max' },
  )

  // Saved where Hobkin keeps them, so the terminal app and every later run read the same.
  const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
  assert.deepEqual(config.main, { cwd: root, model: 'deepseek/deepseek-v4-pro', effort: 'high' })
  assert.deepEqual(config.tiers.fast, { model: 'deepseek/deepseek-flash', effort: 'low' })
  assert.deepEqual(config.background, { harness: 'pi', model: 'deepseek/deepseek-v4-pro', effort: 'high' }, 'the checks on the mid pick')

  // The open conversation answers with it at once.
  await client.until((view) => view.snapshot.main?.model === 'deepseek/deepseek-v4-pro', 'the conversation on the first model')
  await client.run('conversation.send', { text: 'hello' })
  await client.until((view) => view.messages.some((message) => message.role === 'assistant' && message.content === 'Reply from deepseek-v4-pro.'), 'the reply')

  // Once only: from now on the home has a model chosen, and nothing is overwritten.
  assert.deepEqual(await client.run<FirstModels>('tiers.first', {}), { set: false, why: 'chosen' })
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')), config)
  assert.deepEqual(opened, [], 'nothing asked for a browser')
})

for (const initialized of [true, false]) test(`a first login selects defaults while the chat opens (config already created: ${initialized})`, async t => {
  const server = await fakeModelServer(t, request => ({ text: `Reply from ${request.model}.` }))
  process.env.PI_CODING_AGENT_DIR = piFolderFor(t, server.baseUrl)
  const { access, logins } = fakeModelAccess({ catalog: [{
    id: 'deepseek', name: 'DeepSeek', signIn: { label: 'Connect', subscription: true },
    defaultModel: 'deepseek-v4-pro',
    models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', thinking: ['off', 'high', 'max'], contextWindow: null }],
  }] })
  const root = join(temporaryDirectory(t), 'home')
  if (initialized) (await import('hobkin/src/cli/config.mjs')).initialize(root, { cwd: root })
  const host = await hostFor(t, { root, live: true, access: async () => access })
  const client = await Client.connect(host)
  await client.until(v => v.signIn?.status === 'signed-out', 'initial signed-out catalog')
  await client.run('signin.start', { provider: 'deepseek' })
  await client.until(v => v.signIn?.status === 'signed-in', 'first sign-in')
  // Unlike a previously connected home, setup asks as soon as it sees the account, before client.live().
  assert.equal(client.view.owner?.state, 'opening')
  const first = await client.run<FirstModels>('tiers.first', {})
  assert.ok(first.set && first.applied, 'opening is not a failed switch')
  assert.deepEqual(logins, ['deepseek'])
  assert.equal(server.requests.length, 0)
  await client.until(v => v.snapshot.main?.model === first.lead.model, 'the verified chat binding')
  assert.equal(client.view.snapshot.main?.effort, first.lead.effort)
  await client.run('conversation.send', { text: 'hello' })
  await client.until(v => v.messages.some(m => m.role === 'assistant' && m.content === 'Reply from deepseek-v4-pro.'), 'first answer')
  assert.equal(server.requests.length, 1)
})

test("a provider connected later, outside the setup, puts a new home on Pi's default for it", async (t) => {
  const server = await fakeModelServer(t, (request) => ({ text: `Reply from ${request.model}.` }))
  const agent = piFolderFor(t, server.baseUrl, { providers: ['deepseek'] })
  process.env.PI_CODING_AGENT_DIR = agent
  const root = join(temporaryDirectory(t), 'home')
  const { piModelAccess } = await import('../src/model-access.ts')
  const pi = await piModelAccess({ authPath: join(agent, 'auth.json'), modelsPath: join(agent, 'models.json'), modelsStorePath: join(agent, 'models-store.json') })
  const host = await hostFor(t, { root, live: true, access: async () => pi, openUrl: () => {} })
  const client = await Client.connect(host)
  await client.live()

  const set = await client.run<FirstModels>('tiers.first', { provider: 'deepseek' })

  // Every level is medium on a new home, and V4 Pro thinks off, high or max, so each moves up to high.
  const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
  const onDefault = { model: 'deepseek/deepseek-v4-pro', effort: 'high' }
  assert.ok(set.set)
  assert.deepEqual(config.main, { cwd: root, ...onDefault })
  assert.deepEqual(config.background, { harness: 'pi', ...onDefault })
  assert.deepEqual(config.tiers, { fast: onDefault, mid: onDefault, high: onDefault, max: onDefault })
  assert.deepEqual(await client.run<FirstModels>('tiers.first', { provider: 'deepseek' }), { set: false, why: 'chosen' })
})

test('real Pi sends one approved metadata-only comparison to the selected local API, without opening a session', async t => {
  const server = await fakeModelServer(t, () => ({ text: '[0,1,2]' }))
  const agent = piFolderFor(t, server.baseUrl)
  process.env.PI_CODING_AGENT_DIR = agent
  const { piModelAccess } = await import('../src/model-access.ts')
  const pi = await piModelAccess({ authPath: join(agent, 'auth.json'), modelsPath: join(agent, 'models.json'), modelsStorePath: join(agent, 'models-store.json') })
  const listed = await pi.list()
  const pro = listed.models.find(row => row.id === 'deepseek-v4-pro')!
  // The reviewer is real Pi's physical model. Add catalog rows so the large-account branch is deterministic.
  const options = profileOptions({ ...listed, models: [...listed.models, ...['a', 'b', 'c'].map(id => ({ ...pro, id }))] }, 'deepseek')!
  assert.equal(options.reviewer?.model, 'deepseek/deepseek-v4-pro')
  assert.equal(server.requests.length, 0)
  const result = await compareProfiles(options, {
    current: () => true, confirm: async () => true,
    check: (reviewer, rows, signal) => checkCatalog(pi.runtime, options, reviewer, rows, signal),
  })
  assert.equal(server.requests.length, 1)
  assert.equal(server.requests[0]?.model, 'deepseek-v4-pro')
  assert.doesNotMatch(JSON.stringify(server.requests[0]), /not-a-real-key|auth\.json|config\.json/)
  assert.equal(result.review, 'checked')
})

test('the scripted host sets nothing', async (t) => {
  const host = await hostFor(t)
  const client = await Client.connect(host)
  await client.live()
  const refused = await client.command('tiers.first', {})
  assert.equal(!refused.ok && refused.error.code, 'unavailable')
  assert.match(!refused.ok ? refused.error.message : '', /scripted model.*--live/)
  const { loadConfig } = await import('hobkin/src/cli/config.mjs')
  assert.equal(loadConfig(host.root).main.model, null)
})
