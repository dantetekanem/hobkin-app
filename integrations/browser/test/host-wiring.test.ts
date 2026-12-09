import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Unavailable } from '#host/commands.ts'
import { IntegrationHost } from '#host/integration-host.ts'
import { afterTest, Client, hostFor } from '../../../host/test/support.ts'
import type { BrowserState } from '../protocol.ts'
import { temporaryFolder } from './support.ts'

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
})
