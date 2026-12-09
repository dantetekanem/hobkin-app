import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { integrationCollectionsHttp } from '#host/integration-collections-http.ts'
import { githubOperatorHttp } from '#host/github-operator-http.ts'
import { ALPHA, BETA, HEAD_A, HEAD_NEW, journeyFixture } from './public-journey-fixture.ts'

const entry = fileURLToPath(new URL('../../../packages/hobkin/src/cli/main.mjs', import.meta.url))

async function operatorHost(f: Awaited<ReturnType<typeof journeyFixture>>, confirm: (prompt: string) => Promise<boolean>) {
  const token = 'disposable-b12-github-token'
  const collections = integrationCollectionsHttp(token, () => ({ home: f.root, dataRoot: f.root, integrations: f.owner }))
  const operator = githubOperatorHttp(token, () => ({ home: f.root, dataRoot: f.root, integrations: f.owner }), prompt => confirm(prompt))
  const server = createServer((req, res) => {
    if (!collections(req, res) && !operator(req, res)) res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  await mkdir(join(f.root, 'client'), { recursive: true })
  await writeFile(join(f.root, 'client', 'host.json'), JSON.stringify({ token, port: (server.address() as { port: number }).port }))
  const run = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, 'integrations', 'github', ...args, '--json', '--home', f.root], {
      cwd: f.directory, timeout: 15_000,
      env: { HOME: f.directory, XDG_CONFIG_HOME: f.directory, HOBKIN_HOME: f.root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const ok = async (...args: string[]) => {
    const res = await run(...args)
    assert.equal(res.code, 0, `${args.join(' ')} failed: ${res.stderr}`)
    assert.ok(!res.stdout.includes(token))
    return JSON.parse(res.stdout)
  }
  const fail = async (...args: string[]) => {
    const res = await run(...args)
    assert.notEqual(res.code, 0, `${args.join(' ')} unexpectedly succeeded: ${res.stdout}`)
    assert.equal(res.stdout, '')
    return res.stderr
  }
  return { run, ok, fail, close: () => { server.closeAllConnections(); server.close() } }
}

test('B12b IN-07: explicit GitHub refresh, PR URL/review/start handoffs, replaced head and switched account refusal', async () => {
  const f = await journeyFixture()
  const cli = await operatorHost(f, async () => false)
  try {
    // Explicit fixture refresh (does not start reviews or enable Work)
    assert.equal(f.reads(), 0)
    const refreshed = await cli.ok('refresh')
    assert.equal(refreshed.action, 'refresh')
    assert.equal(refreshed.connection, 'connected')
    assert.ok(refreshed.refreshedAt)
    assert.equal(f.reads(), 1)

    // PR URL handoff & gated review start handoff for exact repo/number/head
    const opened = await cli.ok('pull', 'open', ALPHA, '7', '--head', HEAD_A)
    assert.equal(opened.status, 'handoff')
    assert.equal(opened.url, `https://github.com/${ALPHA}/pull/7`)
    const started = await cli.ok('pull', 'start', ALPHA, '7', '--head', HEAD_A)
    assert.equal(started.status, 'handoff')
    assert.match(started.command, /hobkin reviews prepare/)
    assert.equal(f.reviewStarts(), 0, 'start handoff never begins a review automatically')

    // Review not ready & not failed -> review / retry refuse
    await cli.fail('pull', 'review', ALPHA, '7', '--head', HEAD_A)
    await cli.fail('pull', 'retry', ALPHA, '7', '--head', HEAD_A)

    // Replaced head refuses old SHA
    f.replaceHead()
    await cli.ok('refresh')
    await cli.fail('pull', 'open', ALPHA, '7', '--head', HEAD_A)
    const newOpened = await cli.ok('pull', 'open', ALPHA, '7', '--head', HEAD_NEW)
    assert.equal(newOpened.head, HEAD_NEW)

    // Switched GitHub account on refresh fails closed with stale
    f.replaceIdentity()
    const err = await cli.fail('refresh')
    assert.match(err, /stale/i)
    assert.equal(f.reviewStarts(), 0)
    assert.equal(f.enabled(), false)
  } finally { cli.close(); f.close() }
})

test('B12c IN-08: issue links, idempotent queue, gated follow-up, and confirmed close with reason & unfinished-Work warning', async () => {
  const f = await journeyFixture()
  let approve = false
  const prompts: string[] = []
  let switchAccountDuringConfirm = false
  const cli = await operatorHost(f, async prompt => {
    prompts.push(prompt)
    if (switchAccountDuringConfirm) {
      switchAccountDuringConfirm = false
      f.replaceIdentity()
      await f.refresh()
    }
    return approve
  })
  try {
    await cli.ok('refresh')

    // Open returns exact GitHub URL and current Work/PR standing
    const openBefore = await cli.ok('issue', 'open', BETA, '7')
    assert.equal(openBefore.url, `https://github.com/${BETA}/issues/7`)
    assert.equal(openBefore.work, null)

    // Preview queue writes nothing; decline writes nothing
    const qPreview = await cli.ok('issue', 'queue', BETA, '7', '--preview')
    assert.equal(qPreview.status, 'preview')
    assert.equal(qPreview.applied, false)
    approve = false
    await cli.fail('issue', 'queue', BETA, '7')
    assert.equal(f.items().beta.length, 0)

    // Confirmed queue files exact issue; repeating queue is idempotent (no second task!)
    approve = true
    const queued = await cli.ok('issue', 'queue', BETA, '7')
    assert.equal(queued.status, 'queued')
    assert.equal(queued.applied, true)
    assert.equal(f.items().beta.length, 1)
    assert.equal(f.items().alpha.length, 0)
    const repeat = await cli.ok('issue', 'queue', BETA, '7')
    assert.equal(repeat.status, 'already-queued')
    assert.equal(repeat.applied, false)
    assert.equal(f.items().beta.length, 1)

    // Follow-up refused while prior work is open; allowed only once prior work finishes
    await cli.fail('issue', 'follow-up', BETA, '7')
    f.finishBeta()
    const followUp = await cli.ok('issue', 'follow-up', BETA, '7')
    assert.equal(followUp.status, 'follow-up-queued')
    assert.equal(followUp.applied, true)
    assert.equal(f.items().beta.length, 2)

    // Also queue ALPHA#7 to prove closing BETA#7 never touches ALPHA#7
    await cli.ok('issue', 'queue', ALPHA, '7')
    assert.equal(f.items().alpha.length, 1)

    // Close preview shows reason and unfinished-Work warning; decline closes nothing
    const closePreview = await cli.ok('issue', 'close', BETA, '7', '--reason', 'not-planned', '--preview')
    assert.equal(closePreview.status, 'preview')
    assert.equal(closePreview.reason, 'not-planned')
    assert.match(closePreview.warning, /in the queue/)
    approve = false
    await cli.fail('issue', 'close', BETA, '7', '--reason', 'not-planned')
    assert.equal(f.closed.size, 0)

    // Account switch during close approval refuses stale without closing
    approve = true
    switchAccountDuringConfirm = true
    await cli.fail('issue', 'close', BETA, '7', '--reason', 'not-planned')
    assert.equal(f.closed.size, 0)

    // Confirmed close closes only BETA#7, declines its unfinished Work, preserves ALPHA#7
    const closed = await cli.ok('issue', 'close', BETA, '7', '--reason', 'not-planned')
    assert.equal(closed.status, 'closed')
    assert.equal(closed.applied, true)
    assert.equal(closed.reason, 'not-planned')
    assert.deepEqual([...f.closed], [BETA])
    assert.equal(f.items().alpha[0]!.state, 'open')
    assert.equal(f.reviewStarts(), 0)
    assert.equal(f.enabled(), false)
  } finally { cli.close(); f.close() }
})
