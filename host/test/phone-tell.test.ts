import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import type { Notice, NoticePhone } from '#shared/remote/notices.ts'
import type { HostOptions } from '../src/host.ts'
import { createClientTool } from '../src/client-tool.ts'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { PHONE, pairedVault } from './remote-relay.ts'
import { afterTest, Client, hostFor } from './support.ts'

const phone: NoticePhone = { token: 'ab'.repeat(32), environment: 'sandbox', key: '0f'.repeat(32) }

/** A whole host paired with a phone that takes messages. `at.mac` says who is at the Mac. */
async function paired(t: TestContext, { registered = true, key = true } = {}) {
  const at = { mac: { isUnlocked: true, idleMs: 1_000 } }, sent: Notice[] = []
  const relay = createServer((_request, response) => void response.writeHead(403).end())
  afterTest(t, () => relay.close())
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const address = relay.address()
  assert.ok(address && typeof address !== 'string')
  const vault = JSON.parse(pairedVault(`http://127.0.0.1:${address.port}`).toString()) as Record<string, unknown>
  let kept: Uint8Array = Buffer.from(JSON.stringify({ ...vault, ...(registered ? { notices: { deviceId: PHONE, ...phone } } : {}) }))
  const phoneNotices: HostOptions['phoneNotices'] = {
    apple: async () => (key ? { send: async (_phone, notice) => (sent.push(notice), { outcome: 'taken', reason: '200' }) } : null),
    use: async () => at.mac,
  }
  const host = await hostFor(t, { dev: true, phoneNotices, remoteProtectedStore: { read: async () => kept, write: async (_id, bytes) => void (kept = Buffer.from(bytes)) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  // The host reads the pairing on its own time, and answers for it from then on.
  const isRead = async () => (await fetch(`http://127.0.0.1:${host.port}/remote-voice/owner`, {
    method: 'POST', body: '{"action":"state"}',
    headers: { origin: DEV_UI_ORIGIN, authorization: `Bearer ${host.token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(host.root) },
  })).ok
  while (!(await isRead())) await new Promise((resolve) => setTimeout(resolve, 5))
  const tell = async (text: string) => {
    const result = await client.command('phone.tell', { text })
    return result.ok ? (result.value as { note: string }).note : result.error.message
  }
  return { at, client, sent, tell }
}

test("the main hobkin's words reach the phone as the Companion's, without what must not leave this Mac", async (t) => {
  const { at, sent, tell } = await paired(t)
  at.mac = { isUnlocked: false, idleMs: 1_000 }
  assert.match(await tell('The site is down. See /Users/someone/log.'), /Apple has it/)
  assert.deepEqual(sent.map(({ agent, title, text }) => [agent, title, text]), [['main', 'Companion', 'The site is down. See [path]']])
})

test('nothing goes to the phone while the user is at the Mac, and an answer they wrote there ends the message', async (t) => {
  const { at, client, sent, tell } = await paired(t)
  assert.match(await tell('The site is down.'), /at the Mac/)
  await client.run('conversation.send', { text: 'I saw it.' })
  at.mac = { isUnlocked: false, idleMs: 0 }
  // The next message looks at everything that is held.
  await tell('It is up again.')
  assert.deepEqual(sent.map(({ text }) => text), ['It is up again.'])
})

test('a Mac without the key for Apple, or a phone that never registered, sends nothing', async (t) => {
  for (const without of [{ key: false }, { registered: false }]) {
    const { sent, tell } = await paired(t, without)
    assert.match(await tell('Hello?'), /^Nothing was sent: no iPhone/)
    assert.deepEqual(sent, [])
  }
})

test('the main hobkin finds the command, and when to use it, among those it may run', async () => {
  const tool = createClientTool({ run: async () => assert.fail('nothing runs') })
  const { details } = await tool.execute('1', { action: 'describe', name: 'phone.tell' })
  assert.match(JSON.stringify(details), /cannot go on without them/)
})
