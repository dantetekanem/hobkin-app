import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { startHost } from '../src/host.ts'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { afterTest, Client, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('executable chat turn controls bind each effect to the exact native main generation', { timeout: 120_000 }, async t => {
  const directory = temporaryDirectory(t), root = join(directory, 'home'), file = join(directory, 'words.txt')
  const messages: string[] = [], approvals: string[] = []
  let approve = true
  const host = await startHost({ root, integrationFolder: [], keychain: false, origins: [DEV_UI_ORIGIN], scripted: { reply: call => {
    messages.push(call.prompt); return { text: 'Scripted only', hold: true }
  } } }, async prompt => { approvals.push(prompt); return approve })
  afterTest(t, () => host.close())
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const run = (args: string[]) => new Promise<any>((resolve, reject) => {
    execFile(process.execPath, [cli, 'chat', ...args, '--to', 'main:main', '--home', root], {
      cwd: directory, timeout: 15000, env: { HOME: directory, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' },
    }, (_error, out, err) => { try { resolve(JSON.parse(out)) } catch { reject(Error(err || out)) } })
  })
  const send = async (request: string, text: string) => {
    writeFileSync(file, text); return run(['send', '--request-id', request, '--text-file', file])
  }
  const turn = async () => (await run(['turn'])).turn
  const action = async (name: string, request: string, held: {run:string;generation:string}, text?: string) => {
    if (text !== undefined) writeFileSync(file, text)
    return run([name, '--request-id', request, '--run', held.run, '--generation', held.generation, ...(text === undefined ? [] : ['--text-file', file])])
  }
  const first = await send('first', 'Initial conversation')
  assert.equal(first.status, 'accepted')
  await client.until(({ snapshot }) => snapshot.busy === true && messages.length === 1)
  const held = await turn()
  assert.equal(held.run, first.run)
  assert.ok(held.actions.includes('steer') && held.actions.includes('follow-up') && !held.actions.includes('stop'))
  approve = false
  assert.equal((await action('steer', 'decline', held, 'Declined word')).status, 'cancelled')
  approve = true
  assert.equal((await action('stop', 'stop', held)).status, 'unsupported')
  await client.run('conversation.stop')
  const stopped = await turn()
  assert.deepEqual(stopped.actions, ['continue'])
  const continued = await action('continue', 'continue', stopped)
  assert.equal(continued.status, 'accepted')
  await client.until(({ snapshot }) => snapshot.busy === true && messages.length === 2)
  const replacement = await turn()
  assert.notEqual(replacement.generation, held.generation)
  assert.equal((await action('force', 'old-generation', held)).status, 'stale')
  assert.equal((await action('stop', 'stop', held)).status, 'unsupported')
  const queue = await action('steer', 'queue-1', replacement, 'First waiting word')
  assert.equal(queue.outcome, 'queued')
  assert.deepEqual(await action('steer', 'queue-1', replacement, 'First waiting word'), queue)
  assert.equal((await action('follow-up', 'queue-2', replacement, 'Second waiting word')).outcome, 'queued')
  const afterQueue = await turn()
  assert.ok(!afterQueue.actions.includes('stop') && !afterQueue.actions.includes('interrupt-send'))
  assert.equal((await action('stop', 'cannot-drop', replacement)).status, 'unsupported')
  await assert.rejects(run(['interrupt-send', '--run', replacement.run, '--generation', replacement.generation]))
  assert.equal(messages.length, 2)
  assert.ok(approvals.some(prompt => prompt.includes('First waiting word')))
  // Native window's existing whole-queue operation still receives both entries, exactly once.
  const taken = await client.run<{unsent:string[]}>('conversation.dequeue')
  assert.deepEqual(taken.unsent, ['First waiting word', 'Second waiting word'])
  await client.run('conversation.stop')
})
