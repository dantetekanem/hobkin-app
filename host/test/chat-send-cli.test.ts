import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { scriptedChatConfirmation, startHost } from '../src/host.ts'
import { DEV_UI_ORIGIN } from '../src/access.ts'

import { afterTest, Client, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('the chat confirmation fixture is only selected for explicitly scripted, non-live, non-real hosts', () => {
  const fixture = async () => { throw Error('selection must not invoke the confirmation') }
  for (const live of [undefined, false, true]) {
    for (const real of [undefined, false, true]) {
      for (const scripted of [undefined, {}]) {
        const options = { live, real, scripted }
        const allowed = live !== true && real !== true && scripted !== undefined
        assert.equal(scriptedChatConfirmation(options, fixture), allowed ? fixture : undefined, JSON.stringify(options))
        assert.equal(scriptedChatConfirmation(options), undefined)
      }
    }
  }
})

test('public chat send passes the real scripted host route, native admission and durable replay exactly once', { timeout: 30_000 }, async t => {
  const directory = temporaryDirectory(t), root = join(directory, 'home')
  const messages: string[] = [], prompts: string[] = []
  const words = 'A unique scripted human message.'
  let approved = false
  const host = await startHost({ root, integrationFolder: [], keychain: false, origins: [DEV_UI_ORIGIN], scripted: { reply: call => {
    messages.push(call.prompt)
    return { text: 'Fixture reply only', hold: true }
  } } }, async prompt => { prompts.push(prompt); return approved })
  afterTest(t, () => host.close())
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const file = join(directory, 'message.txt')
  writeFileSync(file, words)
  const run = (request: string, target = 'main:main') => new Promise<{ code: number; out: string; err: string }>(resolve => {
    execFile(process.execPath, [cli, 'chat', 'send', '--to', target, '--text-file', file, '--request-id', request, '--home', root], {
      cwd: directory, timeout: 15_000, env: { HOME: directory, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' },
    }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err }))
  })
  const declined = await run('declined')
  assert.notEqual(declined.code, 0, declined.err)
  assert.equal(JSON.parse(declined.out).status, 'cancelled')
  assert.equal(messages.length, 0)
  approved = true
  assert.equal(JSON.parse((await run('not-a-live-recipient', 'durable:12345678')).out).status, 'unsupported')
  assert.equal(prompts.length, 1)
  const result = await run('accepted')
  assert.equal(result.code, 0, `${result.out}\n${result.err}`)
  const receipt = JSON.parse(result.out)
  assert.equal(receipt.status, 'accepted')
  assert.equal(receipt.target, 'main:main')
  assert.equal(receipt.messageId, receipt.run)
  assert.match(prompts[1]!, /main:main/)
  assert.match(prompts[1]!, new RegExp(words.replace('.', '\\.')))
  await client.until(({ snapshot }) => snapshot.busy === true && messages.length === 1)
  assert.deepEqual(messages, [words])
  const replay = await run('accepted')
  assert.equal(replay.code, 0, replay.err)
  assert.deepEqual(JSON.parse(replay.out), receipt)
  assert.equal(JSON.parse((await run('still-busy')).out).status, 'unsupported')
  assert.equal(prompts.length, 2)
  assert.equal(messages.length, 1)
  const entries = readdirSync(join(root, 'chat-send-receipts'))
  assert.equal(entries.length, 8)
  const persisted = entries.map(path => JSON.parse(readFileSync(join(root, 'chat-send-receipts', path), 'utf8')))
  assert.ok(persisted.some(item => item.messageId === receipt.messageId && item.status === 'accepted' && item.run === receipt.run))
  assert.ok(persisted.every(item => !JSON.stringify(item).includes(words)), 'receipt metadata is not a copy of private chat text')
  await client.run('conversation.stop')
})
