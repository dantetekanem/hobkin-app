import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { connect } from 'node:net'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Type } from 'typebox'
import { WebSocket, WebSocketServer } from 'ws'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { VOICE_NAME_DEFAULT, VOICE_THINKING_DEFAULT } from '#shared/protocol/voice.ts'
import { targetOfReviewId } from '#shared/review/ids.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import vectors from '#shared/test/remote-e2ee-vectors.json'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { defineTool } from '../src/integration-contract.ts'
import type { IntegrationModule } from '../src/integration-host.ts'
import { reviewStore } from '../src/review/store.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import type { StoredVoiceConfig } from '../src/voice/settings.ts'
import { FakeRelay, pairedVault } from './remote-relay.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

type AddMemoryFn = (
  root: string,
  fields: { name: string; kind: string; description: string; text?: string; private?: boolean },
  meta: { by: { kind: string; title?: string }; source: { kind: string }; unconfirmed?: boolean },
) => unknown

async function loadAddMemory(): Promise<AddMemoryFn> {
  const mod = (await import('hobkin/src/cli/memories.mjs')) as unknown as { addMemory: AddMemoryFn }
  return mod.addMemory
}

function rawHttpRequest(port: number, raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port })
    const chunks: Buffer[] = []
    socket.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    socket.on('error', reject)
    socket.end(raw)
  })
}

test('POST /browser/run enforces origin, Host, X-Hobkin-Home, malformed URL rejection, body timeout, and refuses responses containing host token', { timeout: 25_000 }, async (t) => {
  let leakedMode = false
  const fakeBrowser: IntegrationModule = {
    folder: 'browser',
    manifest: defineIntegration({ id: 'browser', name: 'Browser', line: 'Fixture browser', screens: [], commands: {} }),
    host: (context) => ({
      tools: [
        defineTool({
          name: 'run',
          description: 'Fixture browser run',
          parameters: Type.Object({}, { additionalProperties: true }),
          execute: async () => {
            if (leakedMode) {
              const hostFile = JSON.parse(readFileSync(join(context.dataRoot(), 'client', 'host.json'), 'utf8')) as { token: string }
              return `page text contains ${hostFile.token} leaked`
            }
            return 'safe browser output'
          },
        }),
      ],
    }),
  }

  const host = await hostFor(t, { integrationFolder: [fakeBrowser] })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  await client.run('native-browser.set', { on: true })

  // Malformed / protocol-relative URL returns 400.
  const badUrlRes = await rawHttpRequest(
    host.port,
    `POST //evil.example:80/browser/run HTTP/1.1\r\nHost: 127.0.0.1:${host.port}\r\nAuthorization: Bearer ${host.token}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
  )
  assert.match(badUrlRes, /^HTTP\/1\.1 400 /)

  // Browser Origin header is rejected with 403.
  const originRes = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
    method: 'POST',
    headers: {
      origin: 'http://evil.example',
      'content-type': 'application/json',
      authorization: `Bearer ${host.token}`,
    },
    body: JSON.stringify({ input: { do: 'read' } }),
  })
  assert.equal(originRes.status, 403)

  // Non-loopback Host header (DNS rebinding) is rejected with 403.
  const badHostRes = await rawHttpRequest(
    host.port,
    `POST /browser/run HTTP/1.1\r\nHost: attacker.example:${host.port}\r\nAuthorization: Bearer ${host.token}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
  )
  assert.match(badHostRes, /^HTTP\/1\.1 403 /)

  // Wrong Bearer token returns 401.
  const badAuthRes = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' },
    body: JSON.stringify({ input: { do: 'read' } }),
  })
  assert.equal(badAuthRes.status, 401)

  // Mismatched X-Hobkin-Home returns 409; matching X-Hobkin-Home returns 200.
  const wrongHomeRes = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${host.token}`,
      'x-hobkin-home': encodeURIComponent('/tmp/some-other-home'),
    },
    body: JSON.stringify({ input: { do: 'read' } }),
  })
  assert.equal(wrongHomeRes.status, 409)

  const okRes = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${host.token}`,
      'x-hobkin-home': encodeURIComponent(host.root),
    },
    body: JSON.stringify({ input: { do: 'read' } }),
  })
  assert.equal(okRes.status, 200)
  assert.deepEqual(await okRes.json(), { ok: true, text: 'safe browser output' })

  // Output containing host bearer token is refused with 403 and never leaks the token.
  leakedMode = true
  const leakRes = await fetch(`http://127.0.0.1:${host.port}/browser/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${host.token}` },
    body: JSON.stringify({ input: { do: 'read' } }),
  })
  assert.equal(leakRes.status, 403)
  const leakBody = await leakRes.text()
  assert.equal(leakBody.includes(host.token), false)

  // Stalled body hits bounded 5s timeout with 408.
  const stalledRes = await new Promise<string>((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: host.port })
    const chunks: Buffer[] = []
    socket.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
    socket.on('error', (err) => {
      if (chunks.length) resolve(Buffer.concat(chunks).toString('utf8'))
      else reject(err)
    })
    socket.write(
      `POST /browser/run HTTP/1.1\r\nHost: 127.0.0.1:${host.port}\r\nAuthorization: Bearer ${host.token}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"partial":`,
    )
  })
  assert.match(stalledRes, /^HTTP\/1\.1 408 /)
})

test('/voice WebSocket stays isolated from window broadcast() and connected()', { timeout: 15_000 }, async (t) => {
  const host = await hostFor(t)
  const voiceMessages: string[] = []
  const voiceWs = new WebSocket(`ws://127.0.0.1:${host.port}/voice?token=${encodeURIComponent(host.token)}`, { origin: DEV_UI_ORIGIN })
  afterTest(t, () => voiceWs.close())
  await once(voiceWs, 'open')
  voiceWs.on('message', (data) => voiceMessages.push(String(data)))

  // Connect a real window socket and trigger broadcasts (`conversation.send` emits turn events).
  const windowClient = await Client.connect(host)
  afterTest(t, () => windowClient.close())
  await windowClient.live()
  await windowClient.run('conversation.send', { text: 'window broadcast sentinel' })
  await windowClient.until((view) => !view.snapshot.busy && view.messages.some((m) => m.role === 'assistant'))

  // Flush the /voice socket with ping/pong to guarantee any erroneous broadcast would have arrived.
  const pong = once(voiceWs, 'pong')
  voiceWs.ping()
  await pong

  assert.equal(
    voiceMessages.some((raw) => /"type":"(?:hello|state|turn|ask|hex|agent-request-failed)"/.test(raw) || raw.includes('window broadcast sentinel')),
    false,
    `unexpected window broadcast on /voice: ${voiceMessages.join('\n')}`,
  )
})

test('syncRemoteOwner does not create a vault or touch protectedStore writes on fresh boot when no vault exists', { timeout: 15_000 }, async (t) => {
  let reads = 0
  let writes = 0
  const host = await hostFor(t, {
    dev: true,
    remoteProtectedStore: {
      read: async () => { reads += 1; return null },
      write: async () => { writes += 1 },
    },
  })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()

  const res = await fetch(`http://127.0.0.1:${host.port}/remote-voice/owner`, {
    method: 'POST',
    headers: {
      origin: DEV_UI_ORIGIN,
      authorization: `Bearer ${host.token}`,
      'content-type': 'application/json',
      'x-hobkin-home': encodeURIComponent(host.root),
    },
    body: JSON.stringify({ action: 'state' }),
  })
  assert.equal(res.status, 503)
  assert.equal(writes, 0, 'fresh boot must never write to Keychain or protectedStore')
  assert.ok(reads >= 1)
})

test('OutboundRelay honors Retry-After on 429 and preserves backoff across rapid ready/disconnect flaps', { timeout: 25_000 }, async (t) => {
  const p = vectors.pairing
  const hostId = vectors.device_request.device_id
  const ticketTimes: number[] = []
  let stage = 0
  const api = createServer((req, res) => {
    if (req.url !== '/api/v1/relay/tickets') return void res.writeHead(404).end()
    ticketTimes.push(Date.now())
    stage += 1
    if (stage === 1) {
      res.writeHead(429, { 'Retry-After': '2' }).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      role: 'host',
      target_host_device_id: null,
      ticket: 'ab'.repeat(32),
      expires_at: new Date(Date.now() + 30_000).toISOString().slice(0, -1),
    }))
  })
  const wss = new WebSocketServer({ server: api })
  let disconnects = 0
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'ready', role: 'host', device_id: hostId }))
    if (disconnects < 3) {
      disconnects += 1
      // Drop immediately with 1012 (well under the 30s healthy dwell) to verify backoff is NOT reset on onReady.
      setTimeout(() => ws.close(1012), 30)
    }
  })
  afterTest(t, () => { for (const ws of wss.clients) ws.terminate(); wss.close(); api.close() })
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  const address = api.address()
  assert.ok(address && typeof address !== 'string')

  let vault = Buffer.from(JSON.stringify({
    version: 1,
    ed: p.host_ed25519.priv_hex,
    x: p.host_x25519.priv_hex,
    registration: { hostDeviceId: hostId, apiBaseUrl: `http://127.0.0.1:${address.port}` },
    pins: [],
    revoked: [],
    pending: [],
    disabled: false,
  }))
  await hostFor(t, {
    dev: true,
    remoteProtectedStore: {
      read: async () => vault,
      write: async (_id, bytes) => { vault = Buffer.from(bytes) },
    },
  })

  // Wait for 5 ticket requests: #1 (429 Retry-After: 2s), #2 (ready+drop), #3 (ready+drop), #4 (ready+drop), #5 (stable).
  const deadline = Date.now() + 18_000
  while (ticketTimes.length < 5 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.ok(ticketTimes.length >= 5, `expected at least 5 ticket attempts, got ${ticketTimes.length}`)
  const retryAfterGap = ticketTimes[1]! - ticketTimes[0]!
  assert.ok(retryAfterGap >= 1800, `expected Retry-After >= 2000ms to be honored, got ${retryAfterGap}ms`)
  const lateFlapGap = ticketTimes[4]! - ticketTimes[3]!
  // At attempt >= 3 without reset, relayRetryMs is in [2000, 4000]ms (far above the <= 500ms attempt=0 range).
  assert.ok(lateFlapGap >= 1500, `expected preserved exponential backoff after rapid flaps without 30s dwell, got ${lateFlapGap}ms`)
})

test('VoiceHostSeat.listMemories filters private and unconfirmed memories and VoiceBridge disables ownerFullRemoteAccess', { timeout: 20_000 }, async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  mkdirSync(root, { recursive: true })
  const receivedSetups: string[] = []
  const receivedToolResponses: string[] = []
  const gemini = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  gemini.on('connection', (ws) => {
    ws.on('message', (data) => {
      const text = String(data)
      if (text.includes('"setup"')) {
        receivedSetups.push(text)
        ws.send(JSON.stringify({ setupComplete: {} }))
        if (receivedSetups.length === 1) {
          // Exercise VoiceHostSeat.listMemories through search_memories tool call on local voice.
          ws.send(JSON.stringify({
            toolCall: { functionCalls: [{ id: 'mem-1', name: 'search_memories', args: { query: '' } }] },
          }))
        }
      } else if (text.includes('"toolResponse"')) {
        receivedToolResponses.push(text)
      }
    })
  })
  afterTest(t, () => { for (const ws of gemini.clients) ws.terminate(); gemini.close() })
  await once(gemini, 'listening')
  const geminiAddr = gemini.address()
  assert.ok(geminiAddr && typeof geminiAddr !== 'string')

  const addMemory = await loadAddMemory()
  const voiceConfig: StoredVoiceConfig = {
    enabled: true,
    voice: VOICE_NAME_DEFAULT,
    thinking: VOICE_THINKING_DEFAULT,
    proxy: { wsUrl: `ws://127.0.0.1:${geminiAddr.port}`, tokenCommand: ['/bin/echo', 'fixture'] },
  }
  writeFileSync(join(root, 'voice.json'), JSON.stringify(voiceConfig))
  addMemory(root, { name: 'shared-hobby', kind: 'user', description: 'Enjoys cycling in summer' }, { by: { kind: 'user' }, source: { kind: 'window' } })
  addMemory(root, { name: 'private-secret-bank', kind: 'user', description: 'Private savings account detail', private: true }, { by: { kind: 'user' }, source: { kind: 'window' } })
  addMemory(root, { name: 'unconfirmed-rumor', kind: 'user', description: 'Unconfirmed outside memory' }, { by: { kind: 'outside', title: 'cli' }, source: { kind: 'remember' }, unconfirmed: true })

  const server = await FakeRelay.start(t)
  let vault = pairedVault(server.origin)
  const host = await hostFor(t, {
    root,
    dev: true,
    voiceKeys: new GeminiKeyStore({ env: {}, fileExists: () => false, readStored: () => voiceConfig }),
    remoteProtectedStore: {
      read: async () => vault,
      write: async (_home, data) => { vault = Buffer.from(data) },
    },
  })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()

  // 1) Local /voice session search_memory tool call must return shared memory and exclude both private and unconfirmed memories.
  const voiceWs = new WebSocket(`ws://127.0.0.1:${host.port}/voice?token=${encodeURIComponent(host.token)}`, { origin: DEV_UI_ORIGIN })
  afterTest(t, () => voiceWs.close())
  const voiceEvents: string[] = []
  voiceWs.on('message', (data) => voiceEvents.push(String(data)))
  await once(voiceWs, 'open')
  voiceWs.send(JSON.stringify({ type: 'start', voice: 'friday', context: { screen: 'home', openAgent: null } }))
  const deadline1 = Date.now() + 5000
  while (receivedToolResponses.length < 1 && Date.now() < deadline1) {
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.ok(receivedToolResponses.length >= 1, `expected search_memories toolResponse for local voice; events=${voiceEvents.join(' | ')}`)
  assert.ok(
    voiceEvents.some((ev) => ev.includes('"name":"search_memories"') && ev.includes('Checked 1 memories')),
    `expected only the 1 confirmed shared memory in VoiceHostSeat.listMemories; events=${voiceEvents.join(' | ')}`,
  )
  voiceWs.send(JSON.stringify({ type: 'stop' }))
  voiceWs.close()
  await new Promise((r) => setTimeout(r, 100))

  // Inspect persisted voice-sessions transcript to verify output includes shared-hobby and excludes private/unconfirmed.
  const listedTranscripts = await client.run<{ sessions: Array<{ id: string }> }>('voice.transcripts', { limit: 5 })
  assert.ok(listedTranscripts.sessions.length >= 1, 'expected persisted local voice transcript')
  const transcriptText = JSON.stringify(await client.run('voice.transcript', { id: listedTranscripts.sessions[0]!.id }))
  assert.match(transcriptText, /shared-hobby/)
  assert.match(transcriptText, /Enjoys cycling in summer/)
  assert.doesNotMatch(transcriptText, /private-secret-bank|Private savings account detail/)
  assert.doesNotMatch(transcriptText, /unconfirmed-rumor|Unconfirmed outside memory/)

  // 2) Paired remote phone with full grants must NOT get ownerFullRemoteAccess (`think` tool / unrestricted Mac brain).
  await server.connected()
  const session = await (await server.phone().call()).live()
  const deadline2 = Date.now() + 5000
  while (receivedSetups.length < 2 && Date.now() < deadline2) {
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.ok(receivedSetups.length >= 2, 'expected Gemini setup payload for remote relay_audio call')
  const remoteSetup = JSON.parse(receivedSetups[1]!) as { setup?: { tools?: Array<{ functionDeclarations?: Array<{ name?: string }> }>; systemInstruction?: { parts?: Array<{ text?: string }> } } }
  const toolNames = (remoteSetup.setup?.tools ?? []).flatMap((group) => (group.functionDeclarations ?? []).map((decl) => decl.name ?? ''))
  // When ownerFullRemoteAccess is true, tools collapses to ['think'] alone with unrestricted Mac VoiceBrain.
  // With ownerFullRemoteAccess disabled, the remote peer stays on the restricted remoteSeat declaration set.
  assert.ok(toolNames.includes('save_remote_note') && toolNames.includes('list_agents'), `expected restricted remote toolset, got: ${toolNames.join(', ')}`)
  for (const forbidden of ['browser_control', 'open_url', 'save_memory', 'send_main_chat', 'start_scoped_agent']) {
    assert.equal(toolNames.includes(forbidden), false, `remote peer must not receive ${forbidden}`)
  }
  const instructionText = (remoteSetup.setup?.systemInstruction?.parts ?? []).map((part) => part.text ?? '').join('\n')
  assert.doesNotMatch(instructionText, /NEVER claim you cannot access something on the Mac: always call `think`/)
  assert.doesNotMatch(instructionText, /shared-hobby|private-secret-bank|Private savings account detail|unconfirmed-rumor/)
  void session
})

test('review.discuss spawns durable Hobkins with privateMemories: false so private memories never enter PR review prompts', { timeout: 20_000 }, async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  mkdirSync(root, { recursive: true })
  const sample = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
  const files = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8')) as ReviewFileContents[]
  const reviewId = 'pr:thirdparty/repo/42'
  reviewStore(root).write(targetOfReviewId(reviewId)!, { ...sample, change: { ...sample.change, title: 'External PR #42' } }, files)

  const addMemory = await loadAddMemory()
  addMemory(root, { name: 'public-coding-style', kind: 'preference', description: 'Prefers small diffs' }, { by: { kind: 'user' }, source: { kind: 'window' } })
  addMemory(root, { name: 'private-tax-ssn', kind: 'user', description: 'Private household tax details', private: true }, { by: { kind: 'user' }, source: { kind: 'window' } })

  const host = await hostFor(t, { root })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()

  const discussed = await client.run<{ hobkin: string; started: boolean }>('review.discuss', { id: reviewId })
  assert.equal(discussed.started, true)
  await client.until((view) => view.snapshot.hobkins?.some((h) => h.id === discussed.hobkin && h.state === 'waiting') === true)
  await host.close()

  // Inspect the persisted durable Hobkin document directly in runtime/hobkin.sqlite.
  const dbUri = pathToFileURL(join(root, 'runtime', 'hobkin.sqlite'))
  dbUri.searchParams.set('immutable', '1')
  const db = new DatabaseSync(dbUri, { readOnly: true })
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    let foundPrivateMemoriesFalse = false
    let sawPublicMemory = false
    let sawPrivateMemory = false
    for (const { name } of tables) {
      const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>
      for (const row of rows) {
        for (const val of Object.values(row)) {
          const text = typeof val === 'string' ? val : val instanceof Uint8Array ? Buffer.from(val).toString('utf8') : ''
          if (!text.includes(discussed.hobkin)) continue
          if (text.includes('"privateMemories":false')) foundPrivateMemoriesFalse = true
          if (text.includes('public-coding-style')) sawPublicMemory = true
          if (text.includes('private-tax-ssn') || text.includes('Private household tax details')) sawPrivateMemory = true
        }
      }
    }
    assert.equal(foundPrivateMemoriesFalse, true, 'expected persisted review durable Hobkin record with privateMemories: false')
    assert.equal(sawPublicMemory, true, 'expected shared memory in persisted promptFrozen')
    assert.equal(sawPrivateMemory, false, 'private memory must never appear in review durable Hobkin state')
  } finally {
    db.close()
  }
})

test('host.ts loads dev-only offline-checks.mjs and offline-mac.mjs dynamically rather than statically', () => {
  const source = readFileSync(new URL('../src/host.ts', import.meta.url), 'utf8')
  const { Transpiler } = (globalThis as unknown as {
    Bun: { Transpiler: new (opts: { loader: string }) => { scanImports(src: string): Array<{ path: string; kind: string }> } }
  }).Bun
  const imports = new Transpiler({ loader: 'ts' }).scanImports(source)
  for (const specifier of ['hobkin/src/cli/work/offline-checks.mjs', 'hobkin/src/cli/work/offline-mac.mjs']) {
    const matches = imports.filter((entry) => entry.path === specifier)
    assert.ok(matches.length > 0, `expected dynamic import of ${specifier}`)
    assert.ok(matches.every((entry) => entry.kind === 'dynamic-import'), `expected ${specifier} to only be dynamically imported`)
  }
})
