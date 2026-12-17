import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import browserPart from '../host.ts'
import manifest from '../integration.ts'
import { fileURLToPath } from 'node:url'
import { Unavailable } from '#host/commands.ts'
import { IntegrationHost } from '#host/integration-host.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../../host/test/support.ts'
import type { BrowserState } from '../protocol.ts'
import { put, temporaryFolder } from './support.ts'

/** The repository's own folder of integrations, as the host finds it when it starts. */
const INTEGRATIONS = fileURLToPath(new URL('../..', import.meta.url))

/** The browser slice a window holds after the messages received so far. */
function browserOf(client: Client): BrowserState | null {
  let browser: BrowserState | null = null
  for (const message of client.received) if (message.type === 'state' && message.slices?.browser) browser = message.slices.browser as BrowserState
  return browser
}

test('the host takes the folder as it is, and offers agents one native tool named browser_run', async (t) => {
  const logs: string[] = []
  const host = await IntegrationHost.load({
    integrations: INTEGRATIONS,
    live: false,
    log: (line) => logs.push(line),
    changed: () => {},
    connected: () => true,
    hobkin: () => {
      throw new Unavailable('hobkin is not open')
    },
    dataRoot: () => temporaryFolder(t),
    snapshotWork: () => undefined,
  })
  t.after(() => host.close())
  assert.ok(host.ids().includes('browser'), logs.join('\n'))
  assert.deepEqual(logs.filter((line) => line.includes('browser')), [], 'nothing was said against the folder')

  const runtime = host.runtimeOption()!
  const tools = runtime.tools().filter((tool) => tool.name.startsWith('browser'))
  assert.deepEqual(tools.map((tool) => tool.name), ['browser_run'])
  const [tool] = tools
  assert.equal(tool!.agents, undefined, 'the main chat, runs and durable hobkins all get it')
  assert.equal((tool!.parameters as { type: string }).type, 'object')

  // A call comes in the way hobkin's runtime makes it: by the full name, with the agent the host knows.
  const help = await runtime.callTool('browser_run', { do: 'help' }, { agent: '#main', id: 'c1' })
  assert.equal(help.failed, undefined)
  assert.match(help.text, /^# The browser tool/)

  // The host checks arguments against the schema, rejecting unknown fields.
  const sneaky = await runtime.callTool('browser_run', { do: 'read', session: 'hobkin-main' }, { agent: 'run-7', id: 'c2' })
  assert.equal(sneaky.failed, true)
  assert.match(sneaky.text, /browser_run was given arguments that do not fit/)

  const bad = await runtime.callTool('browser_run', { do: 'fill' }, { agent: '#main', id: 'c3' })
  assert.deepEqual(bad, { text: 'fill needs `on` and `text`', failed: true })

  const ownWindow = await runtime.callTool('browser_run', { do: 'open', url: 'http://127.0.0.1:5187/' }, { agent: '#main', id: 'c4' })
  assert.equal(ownWindow.failed, true)
  assert.match(ownWindow.text, /hobkin's own window/)

  assert.deepEqual(logs.filter((line) => line.includes('failed')), [], 'a refusal is an answer, not a fault in the log')
})

test('a running host keeps the native browser off until opted in, then syncs slices.browser', { timeout: 30000 }, async (t) => {
  const host = await hostFor(t)
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()

  assert.equal(browserOf(client), null, 'fresh homes leave native browser off until opted in')

  await client.run('native-browser.set', { on: true })
  await client.until(() => browserOf(client) !== null, 'the browser state')
  assert.equal(client.received.some((message) => message.type === 'state' && 'browser' in message), false, 'the core has no browser key')
  assert.deepEqual(browserOf(client), {})

  // Invalid credentials must not silently turn into requests on the main Canvas.
  for (const identity of [{ routineToken: 'stale' }, { routineToken: null }, { routineToken: 'stale', main: true }]) {
    const reply = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ ...identity, input: { do: 'help' } }),
    })
    assert.equal(reply.status, 403)
    assert.doesNotMatch(await reply.text(), /stale/)
  }
})

test('only the temporary runner credential routes CLI steps through the app without a mounted Canvas', { timeout: 30000 }, async t => {
  const root = temporaryDirectory(t)
  const site = 'https://listings.example.org'
  const routine = { id: 'fixture', at: '23:59', timezone: 'UTC', title: 'Fixture', harness: 'pi', enabled: true,
    enabledAt: new Date(Date.now() + 86400000).toISOString(), effort: 'low', cwd: root, context: [], browserOrigins: [site] }
  put(join(root, 'routines/daily/fixture.md'), `---\n${JSON.stringify(routine)}\n---\nOnly a fixture.\n`)
  let application: (() => unknown) | undefined
  const host = await hostFor(t, { root, keychain: false, integrationFolder: [{ folder: 'browser', manifest, host: context => {
    application = context.hobkin
    return browserPart(context)
  } }] })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  await client.run('native-browser.set', { on: true })
  assert.ok(application)
  // Replace the model only, so the temporary home's real runner issues and retires the grant.
  const { runner } = application() as { runner: { runHarness: (request: { env?: Record<string, string> }) => Promise<unknown> } }
  let release!: () => void
  const end = new Promise<void>(resolve => { release = resolve })
  afterTest(t, release)
  let credential: string | undefined
  runner.runHarness = async request => {
    credential = request.env?.HOBKIN_ROUTINE_BROWSER
    await end
    return { status: 'completed', text: 'Fixture finished.' }
  }
  const { run } = await client.run<{ run: string }>('routine.run', { id: 'fixture' })
  assert.ok(credential)
  const post = async (identity: object) => {
    const reply = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
      method: 'POST', headers: { authorization: `Bearer ${host.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...identity, input: { do: 'open', url: `${site}/query` } }),
    })
    return reply.json() as Promise<{ ok: boolean; text: string }>
  }
  assert.equal((await post({ runId: run })).ok, false, 'the public run id grants nothing')
  const response = post({ routineToken: credential })
  await client.until(() => Boolean(browserOf(client)?.routine?.[0]?.id), 'isolated request')
  const request = browserOf(client)!.routine![0]!
  assert.deepEqual(Object.keys(request).sort(), ['id', 'lease'])
  assert.deepEqual(await client.run('browser.routine.claim', request), { step: { do: 'open', url: `${site}/query` }, origins: [site] })
  await client.run('browser.routine.finish', { ...request, handedOff: false, text: 'Fixture opened.' })
  assert.deepEqual(await response, { ok: true, text: 'Fixture opened.' })
  release()
  await client.until(() => !browserOf(client)?.routine, 'lease release')
  assert.equal((await post({ routineToken: credential })).ok, false, 'finished runs have no browser')
})
