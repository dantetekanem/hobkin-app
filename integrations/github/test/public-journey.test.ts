import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer, type RequestListener } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../../host/test/support.ts'
import manifest from '../integration.ts'
import githubPart from '../host.ts'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { closeIssueAs, createIssueClose } from '../window/issue-close.ts'
import { addedWords } from '../window/issue-add.ts'
import { ALPHA, BETA, HEAD_A, HEAD_B, HEAD_NEW, journeyFixture } from './public-journey-fixture.ts'

const entry = fileURLToPath(new URL('../../../packages/hobkin/src/cli/main.mjs', import.meta.url))

/** Spawn the public executable, not an imported parser, against one private loopback host discovery record. */
async function publicCli(f: Awaited<ReturnType<typeof journeyFixture>>, bind: (token: string) => RequestListener) {
  const token = 'disposable-github-journey-host-key'
  const route = bind(token)
  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    if (request.headers.authorization !== `Bearer ${token}` || request.headers['x-hobkin-home'] !== encodeURIComponent(f.root)) {
      response.writeHead(403).end(); return
    }
    route(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  await mkdir(join(f.root, 'client'), { recursive: true })
  await writeFile(join(f.root, 'client', 'host.json'), JSON.stringify({ token, port: (server.address() as { port: number }).port }))
  const cli = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, ...args, '--json', '--home', f.root], {
      cwd: f.directory, timeout: 15_000,
      env: { HOME: f.directory, XDG_CONFIG_HOME: f.directory, HOBKIN_HOME: f.root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const run = (...args: string[]) => cli('integrations', 'github', ...args)
  const success = async (...args: string[]) => {
    const result = await run(...args)
    assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}`)
    assert.ok(!result.stdout.includes(token), 'fixture host credential must not enter command output')
    return JSON.parse(result.stdout)
  }
  const refuse = async (...args: string[]) => {
    const result = await run(...args)
    assert.notEqual(result.code, 0, `${args.join(' ')} unexpectedly succeeded`)
    assert.equal(result.stdout, '')
  }
  return { token, requests, cli, run, success, refuse, close: () => { server.closeAllConnections(); server.close() } }
}

// A transport-level acceptance test will use the production contribution dispatch; this baseline checks the
// fixture's isolation and that its two same-number issue identities genuinely resolve to independent items.
test('disposable GitHub part fixture uses real host registry and Work issue identity, never a remote or worker', async () => {
  const f = await journeyFixture()
  try {
    await f.refresh()
    assert.deepEqual(f.state().issues.map(row => [row.repo, row.number, row.title]), [[BETA, 7, 'Twin issue'], [ALPHA, 7, 'Twin issue']])
    const add = (repo: string, again?: true) => f.command('github.issue.add', { repo, number: 7, ...(again ? { again } : {}) })
    assert.ok((await add(BETA)).ok)
    const before = f.items()
    assert.ok((await add(BETA)).ok)
    assert.deepEqual(f.items(), before)
    assert.ok((await add(BETA, true)).ok)
    assert.deepEqual(f.items(), before)
    f.finishBeta()
    assert.ok((await add(BETA, true)).ok)
    assert.ok((await add(ALPHA)).ok)
    assert.deepEqual(f.items().beta.map(item => item.title), ['Twin issue', 'Follow-up: Twin issue'])
    assert.deepEqual(f.items().alpha.map(item => item.title), ['Twin issue'])
    assert.equal(f.reviewStarts(), 0)
    assert.equal(f.enabled(), false)
  } finally { f.close() }
})

/** The real read adapter and real registered GitHub collection, served on the disposable loopback host. */
async function publicReadHost(f: Awaited<ReturnType<typeof journeyFixture>>) {
  const { integrationCollectionsHttp } = await import('#host/integration-collections-http.ts')
  return publicCli(f, token => {
    const route = integrationCollectionsHttp(token, () => ({ home: f.root, dataRoot: f.root, integrations: f.owner }))
    return (request, response) => { if (!route(request, response)) response.writeHead(404).end() }
  })
}

test('public GitHub lists use real cached contribution: distinct identities, grouped stacks, order and project filter', async () => {
  const f = await journeyFixture()
  const client = await publicReadHost(f).catch(error => { f.close(); throw error })
  try {
    await f.refresh()
    const reads = f.reads()
    const newest = await client.success('list', '--tab', 'pulls', '--order', 'newest')
    assert.equal(newest.home, f.root)
    assert.equal(newest.integration, 'github')
    assert.equal(newest.collection, 'github.pulls.v1')
    const data = newest.data
    assert.equal(data.connection, 'connected')
    assert.equal(data.sample, false)
    assert.equal(data.more.reviews, true)
    assert.equal(data.order, 'newest')
    assert.deepEqual(data.pulls.requested.map((unit: { kind: string }) => unit.kind), ['pull', 'stack'])
    assert.deepEqual([data.pulls.requested[0].entry.repo, data.pulls.requested[0].entry.number], [BETA, 7])
    assert.deepEqual(data.pulls.requested[1].layers.map((layer: { entry: { repo: string; number: number }; place: { layer: number } }) => [layer.entry.repo, layer.entry.number, layer.place.layer]), [[ALPHA, 7, 1], [ALPHA, 8, 2]])
    assert.deepEqual(data.pulls.requested[0].elsewhere, [{ layer: 2, list: 'mine' }])
    assert.deepEqual(data.pulls.mine[0].elsewhere, [{ layer: 1, list: 'requested' }])
    const oldest = (await client.success('list', '--tab', 'pulls', '--order', 'oldest')).data
    assert.deepEqual(oldest.pulls.requested.map((unit: { kind: string }) => unit.kind), ['stack', 'pull'])
    assert.deepEqual(oldest.pulls.requested[0].layers.map((layer: { entry: { number: number } }) => layer.entry.number), [7, 8], 'stack stays bottom-first')
    const filtered = (await client.success('list', '--tab', 'pulls', '--project', f.alpha.slug)).data
    assert.equal(filtered.project, f.alpha.slug)
    assert.deepEqual(filtered.pulls.requested.map((unit: { kind: string }) => unit.kind), ['stack'])
    assert.deepEqual(filtered.pulls.mine, [])
    const issues = (await client.success('list', '--tab', 'issues', '--order', 'oldest')).data
    assert.deepEqual(issues.issues.map((row: { repo: string; number: number; title: string }) => [row.repo, row.number, row.title]), [[ALPHA, 7, 'Twin issue'], [BETA, 7, 'Twin issue']])
    const beta = (await client.success('list', '--tab', 'issues', '--project', f.beta.slug)).data
    assert.deepEqual(beta.issues.map((row: { repo: string; number: number }) => [row.repo, row.number]), [[BETA, 7]])
    await client.refuse('list', '--tab', 'issues', '--project', 'missing-project')
    assert.equal(f.reads(), reads, 'inspection must not refresh GitHub')
    assert.equal(f.reviewStarts(), 0)
    assert.deepEqual(f.ghCalls, [])
    assert.deepEqual(f.workCalls, [])
    assert.equal(f.enabled(), false)
  } finally { client.close(); f.close() }
})

test('public exact pull show refuses wrong repository/head and replaced head after refresh without any starts', async () => {
  const f = await journeyFixture()
  const client = await publicReadHost(f).catch(error => { f.close(); throw error })
  try {
    await f.refresh()
    const show = async (repo: string, head: string) => (await client.success('pull', 'show', repo, '7', '--head', head)).data.pull
    const alpha = await show(ALPHA, HEAD_A), beta = await show(BETA, HEAD_B)
    assert.deepEqual([alpha.repo, alpha.number, alpha.head, alpha.title, alpha.reviewId], [ALPHA, 7, HEAD_A, 'Twin pull', `pr:${ALPHA}/7`])
    assert.deepEqual([beta.repo, beta.number, beta.head, beta.title, beta.reviewId], [BETA, 7, HEAD_B, 'Twin pull', `pr:${BETA}/7`])
    assert.equal(alpha.url, `https://github.com/${ALPHA}/pull/7`)
    assert.equal(beta.url, `https://github.com/${BETA}/pull/7`)
    assert.notEqual(alpha.url, alpha.reviewId, 'external URL is not the in-app review identity')
    await client.refuse('pull', 'show', BETA, '7', '--head', HEAD_A)
    await client.refuse('pull', 'show', 'fixture-org/absent', '7', '--head', HEAD_A)
    const before = client.requests.length
    await client.refuse('pull', 'show', ALPHA, '7')
    assert.equal(client.requests.length, before, 'malformed identity rejected by CLI')
    f.replaceHead()
    await f.refresh() // independent publication changes the cached identity behind an earlier selection
    const reads = f.reads()
    await client.refuse('pull', 'show', ALPHA, '7', '--head', HEAD_A)
    assert.equal((await show(ALPHA, HEAD_NEW)).head, HEAD_NEW)
    assert.equal((await show(BETA, HEAD_B)).head, HEAD_B)
    assert.equal(f.reads(), reads)
    assert.equal(f.reviewStarts(), 0)
    assert.deepEqual(f.workCalls, [])
    assert.deepEqual(f.ghCalls, [])
  } finally { client.close(); f.close() }
})

test('public issue show distinguishes already filed, new, active follow-up and finished work on exact repo', async () => {
  const f = await journeyFixture()
  const client = await publicReadHost(f).catch(error => { f.close(); throw error })
  try {
    await f.refresh()
    const show = async (repo: string) => (await client.success('issue', 'show', repo, '7')).data.issue
    const alpha = await show(ALPHA), beta = await show(BETA)
    assert.deepEqual([alpha.repo, alpha.title, alpha.work, alpha.actions], [ALPHA, 'Twin issue', null, ['add', 'github', 'close']])
    assert.deepEqual([beta.repo, beta.title, beta.work, beta.actions], [BETA, 'Twin issue', null, ['add', 'github', 'close']])
    assert.equal(alpha.url, `https://github.com/${ALPHA}/issues/7`)
    assert.equal(beta.url, `https://github.com/${BETA}/issues/7`)
    // Independent simulated human actions use the existing native row action and real host command registry.
    // The public CLI show remains read-only; this is not a claim that CLI navigation is wired.
    const add = (row: typeof beta, again = false) => addedWords(row, { live: true, again, add: async args => {
      const result = await f.command('github.issue.add', args)
      assert.ok(result.ok)
      return result.value as { message: string }
    } })
    assert.match(await add(beta), /Added.*fixture-org\/beta#7/)
    const filed = await show(BETA)
    assert.equal(filed.work.slug, f.beta.slug)
    assert.equal(filed.work.state, 'open')
    assert.ok(!filed.actions.includes('again'))
    assert.ok(!filed.actions.includes('add'))
    assert.equal((await show(ALPHA)).work, null)
    f.finishBeta()
    const finished = await show(BETA)
    assert.equal(finished.work.state, 'done')
    assert.ok(finished.actions.includes('again'))
    assert.match(await add(finished, true), /Added a follow-up on fixture-org\/beta#7/)
    const followup = await show(BETA)
    assert.equal(followup.work.state, 'open')
    assert.notEqual(followup.work.item, filed.work.item)
    assert.equal((await show(ALPHA)).work, null)
    assert.equal(f.reviewStarts(), 0)
    assert.equal(f.enabled(), false)
  } finally { client.close(); f.close() }
})

test('public GitHub navigation and mutations without a reviewed window fail closed', async () => {
  const f = await journeyFixture()
  const client = await publicReadHost(f).catch(error => { f.close(); throw error })
  try {
    await f.refresh()
    const reads = f.reads(), before = f.items()
    const open = await client.cli('open', 'integration', 'github', '--tab', 'issues', '--project', f.alpha.slug)
    assert.notEqual(open.code, 0, 'the read-only host has no desktop window route')
    assert.equal(open.stdout, '')
    assert.equal(client.requests.at(-1), '/ui/run', 'filtered open must use the native window route without a read fallback')
    const requests = client.requests.length
    for (const action of ['open', 'review', 'start', 'retry']) await client.refuse('pull', action, ALPHA, '7', '--head', HEAD_A)
    for (const action of ['open', 'queue', 'follow-up', 'close']) await client.refuse('issue', action, BETA, '7')
    const refresh = await client.run('refresh', '--tab', 'issues')
    assert.notEqual(refresh.code, 0)
    assert.equal(refresh.stdout, '')
    assert.match(refresh.stderr, /unavailable.*no reviewed native window handoff/i)
    assert.equal(client.requests.length, requests, 'unsupported actions never reach the host or request consent')
    assert.deepEqual(f.items(), before)
    assert.deepEqual(f.workCalls, [])
    assert.deepEqual(f.ghCalls, [])
    assert.equal(f.reads(), reads)
    assert.equal(f.reviewStarts(), 0)
    assert.equal(f.enabled(), false)
  } finally { client.close(); f.close() }
})

test('native close confirmation cancels and then approves only the exact issue selected by public show', async () => {
  const f = await journeyFixture()
  const client = await publicReadHost(f).catch(error => { f.close(); throw error })
  try {
    await f.refresh()
    const show = async (repo: string) => (await client.success('issue', 'show', repo, '7')).data.issue
    for (const repo of [ALPHA, BETA]) assert.ok((await f.command('github.issue.add', { repo, number: 7 })).ok)
    const beforeCalls = f.ghCalls.length, beforeItems = f.items()
    const selected = await show(BETA)
    assert.equal(selected.repo, BETA)
    assert.match(selected.close.warning, /in the queue/)
    const flow = createIssueClose({ close: reason => closeIssueAs(reason, { live: true, issue: selected, command: async args => {
      const result = await f.command('github.issue.close', args)
      assert.ok(result.ok)
      return result.value as { message: string }
    } }) })
    try {
      await flow.press()
      flow.choose('not-planned')
      assert.equal(flow.getState().armed, true)
      flow.cancel() // Simulated independent human declines the pending two-click action.
      assert.equal(flow.getState().armed, false)
      assert.deepEqual(f.items(), beforeItems)
      assert.equal(f.ghCalls.length, beforeCalls)
      assert.equal(f.closed.size, 0)
      // The existing native confirmation engine, not a CLI --approved argument, submits this exact row.
      await flow.press()
      flow.choose('not-planned')
      await flow.press()
      assert.equal(flow.getState().said?.tone, 'done')
      assert.deepEqual(f.ghCalls.slice(beforeCalls), [['issue', 'close', '7', '--repo', BETA, '--reason', 'not planned']])
      assert.deepEqual([...f.closed], [BETA])
      assert.deepEqual(f.items().alpha, beforeItems.alpha)
      assert.equal(f.items().beta[0].state, 'declined')
      assert.equal((await show(ALPHA)).work.item, beforeItems.alpha[0].id)
      await client.refuse('issue', 'show', BETA, '7')
      assert.equal(f.reviewStarts(), 0)
      assert.equal(f.enabled(), false)
    } finally { flow.cancel() }
  } finally { client.close(); f.close() }
})

test('actual scripted startHost serves production collection route and refuses its paused bundled GitHub part', { timeout: 30_000 }, async t => {
  const directory = temporaryDirectory(t), root = join(directory, 'home')
  const pauses = join(root, 'client', 'paused-integrations')
  await mkdir(pauses, { recursive: true })
  await writeFile(join(pauses, 'github'), '')
  let modelCalls = 0, sourceReads = 0
  const host = await hostFor(t, {
    root, live: false, keychain: false,
    scripted: { reply: () => { modelCalls++; throw Error('No model calls in collection smoke') } },
    integrationFolder: [{ folder: 'github', manifest, host: githubPart }],
    integrationOptions: { github: { source: { sample: false, read: async () => { sourceReads++; throw Error('Paused source must not read') } } } },
  })
  const observer = await Client.connect(host)
  afterTest(t, () => observer.close())
  await observer.live()
  const response = await fetch(`http://127.0.0.1:${host.port}/integrations/collections/read`, {
    method: 'POST', redirect: 'manual',
    headers: { authorization: `Bearer ${host.token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(root), 'x-hobkin-data-root': encodeURIComponent(root) },
    body: JSON.stringify({ v: 1, integration: 'github', collection: 'github.pulls.v1', query: { op: 'list' } }),
  })
  assert.equal(response.status, 503, 'production HTTP route exists and refuses paused part, not a missing route')
  assert.deepEqual(await response.json(), { ok: false, error: { code: 'unavailable' } })
  const result = await new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, 'integrations', 'github', 'list', '--json', '--home', root], {
      cwd: directory, timeout: 15_000,
      env: { HOME: directory, XDG_CONFIG_HOME: directory, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  assert.notEqual(result.code, 0)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /GitHub collection unavailable/)
  assert.equal(sourceReads, 0)
  assert.equal(modelCalls, 0)
})
