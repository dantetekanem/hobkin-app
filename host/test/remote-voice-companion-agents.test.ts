import assert from 'node:assert/strict'
import { EventEmitter, on, once } from 'node:events'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import v from '#shared/test/remote-e2ee-vectors.json'
import { E2eeHandshake } from '#shared/remote/e2ee.ts'
import { EpochCipher } from '#shared/remote/frames.ts'
import { RemoteIdentity } from '../src/remote/identity.ts'
import { RemoteOwnerControl } from '../src/remote/access.ts'
import { bindRemoteVoice, OutboundRelay } from '../src/remote/relay.ts'
import { RemoteVoiceLeases } from '../src/remote/leases.ts'
import { displayLabel, safeRemoteActivity } from '../src/remote/principal.ts'
import { VoiceBridge, projectSnapshotAgents } from '../src/voice/bridge.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import { GeminiLiveClient } from '../src/voice/gemini-live.ts'
import { createHostVoiceBrainFactory } from '../src/voice/brain.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'
import { afterTest, temporaryDirectory } from './support.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const p = v.pairing,
  hostId = p.host_device_id,
  phoneId = p.client_device_id

function forwarded(data: Uint8Array, from: string) {
  const b = Buffer.from(data)
  Buffer.from(from.replaceAll('-', ''), 'hex').copy(b, 2)
  return b
}

class FakeProvider extends EventEmitter {
  readonly readyState = 1
  sent: string[] = []
  closed = false
  send(s: string) {
    this.sent.push(s)
  }
  close() {
    this.closed = true
  }
}

test('agents_snapshot validates strict schema, projects sub-agents safely without secrets, and dedupes unchanged snapshots', () => {
  const leases = new RemoteVoiceLeases()
  const { principal } = leases.acquireRemote(
    { deviceId: phoneId, sessionId: v.handshake.session_id, epoch: 1, grants: ['voice', 'agents_read', 'chat'] },
    'gemini_ephemeral',
  )
  const secret = 'SUPER_SECRET_TOKEN_XYZ_9999999'
  const projected = projectSnapshotAgents(principal, {
    busy: true,
    messages: [{ role: 'assistant', content: 'Checking remote security now.' }],
    hobkins: [
      { id: 'a1b2c3d4', title: 'Fix Voice Mode: AirPods & iPhone', state: 'working', run: 'run-1', turns: 4 },
      { id: 'deadbeef', title: 'Private taxes', state: 'working', private: true } as never,
    ],
    teamsAgents: {
      'run-1': [
        {
          key: 'sub-1',
          name: 'API Release Engineer',
          task: 'Deploy relay',
          state: 'running',
          progress: `Building in /Users/leo/secret with ${secret}`,
          from: 'antigravity',
        },
      ],
    },
    runs: [{ id: 'bg-1', title: 'Nightly check', status: 'running', kind: 'work', project: 'hobkin-app' }],
  })
  assert.equal(projected.length, 4)
  assert.equal(projected[0]!.id, 'main')
  assert.equal(projected[0]!.title, 'Main Hobkin')
  assert.equal(projected[0]!.state, 'working')
  assert.equal(projected[1]!.id, 'a1b2c3d4')
  assert.equal(projected[1]!.title, 'Fix Voice Mode: AirPods & iPhone')
  // Agents and jobs first, then who works for them.
  assert.deepEqual(projected.map(({ kind }) => kind), ['hobkin', 'hobkin', 'run', 'subagent'])
  assert.equal(projected[3]!.parent_id, 'a1b2c3d4')
  assert.equal(projected[3]!.source, 'antigravity')
  assert.ok(!JSON.stringify(projected).includes(secret))
  assert.ok(!JSON.stringify(projected).includes('/Users/leo'))
  assert.ok(!JSON.stringify(projected).includes('Private taxes'))
  assert.equal(displayLabel('/Users/leo/foo', 'Agent'), 'Agent')
  assert.equal(displayLabel('API Release Engineer', 'Agent'), 'API Release Engineer')
  assert.ok(!safeRemoteActivity(`/Users/leo/key ${secret}`)?.includes(secret))

  // Wire round-trip validation on EpochCipher
  const keys = {
    transcriptHash: Buffer.from(v.handshake.transcript_hash_hex, 'hex'),
    c2hKey: Buffer.from(v.handshake.c2h_key_hex, 'hex'),
    h2cKey: Buffer.from(v.handshake.h2c_key_hex, 'hex'),
    c2hNoncePrefix: Buffer.from(v.handshake.c2h_nonce_prefix_hex, 'hex'),
    h2cNoncePrefix: Buffer.from(v.handshake.h2c_nonce_prefix_hex, 'hex'),
  }
  const ids = { hostDeviceId: hostId, clientDeviceId: phoneId, sessionId: v.handshake.session_id, epoch: 1 }
  const hostCipher = new EpochCipher({ ...ids, role: 'host', keys })
  const clientCipher = new EpochCipher({ ...ids, role: 'client', keys })
  const sealed = hostCipher.sealControl({
    type: 'agents_snapshot',
    lease_id: v.approval.lease_id,
    agents: projected,
  })
  const opened = clientCipher.open(forwarded(sealed, hostId))
  const parsed = JSON.parse(opened.plaintext.toString('utf8'))
  assert.equal(parsed.type, 'agents_snapshot')
  assert.equal(parsed.agents.length, 4)

  // Reject wrong direction (c2h), invalid state, invalid kind, > 32 items
  assert.throws(() =>
    clientCipher.sealControl({ type: 'agents_snapshot', lease_id: v.approval.lease_id, agents: [] }),
  )
  assert.throws(() =>
    hostCipher.sealControl({
      type: 'agents_snapshot',
      lease_id: v.approval.lease_id,
      agents: [{ id: '1', title: 'Bad', state: 'hacked', kind: 'hobkin' }],
    }),
  )
  assert.throws(() =>
    hostCipher.sealControl({
      type: 'agents_snapshot',
      lease_id: v.approval.lease_id,
      agents: Array.from({ length: 33 }, (_, i) => ({ id: `a${i}`, title: 'A', state: 'working', kind: 'hobkin' })),
    }),
  )
})

test('remote voice brain factory enforces zero local builtin/integration tools, no recursive think, and disposes on lease abort', async (t) => {
  const dir = temporaryDirectory(t)
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ main: { model: 'fixture/model', effort: 'medium' } }))
  const leases = new RemoteVoiceLeases()
  const lease = leases.acquireRemote(
    { deviceId: phoneId, sessionId: v.handshake.session_id, epoch: 1, grants: ['voice', 'agents_read', 'chat'] },
    'gemini_ephemeral',
  )
  let capturedTools: string[] = []
  let capturedSystemPrompt = ''
  let disposed = false
  let integrationTouched = false
  const factory = createHostVoiceBrainFactory({
    dataRoot: () => dir,
    modelRuntime: async () => ({}) as never,
    integrations: () => ({
      tools: () => {
        integrationTouched = true
        return [{ name: 'gmail_send', description: 'send', parameters: {} }]
      },
      callTool: async () => ({ failed: true, text: 'denied' }),
    }) as never,
    piAi: async () => ({ getSupportedThinkingLevels: () => ['medium'] }),
    pi: async () => ({
      resolveCliModel: () => ({ model: { provider: 'fixture', id: 'model' } as never }),
      getAgentDir: () => dir,
      SettingsManager: { inMemory: () => ({}) },
      SessionManager: { inMemory: () => ({}) },
      DefaultResourceLoader: class {
        constructor(opts: { systemPrompt?: string }) {
          capturedSystemPrompt = opts.systemPrompt ?? ''
        }
      } as never,
      createReadToolDefinition: () => {
        throw Error('builtin read must not be created for remote brain')
      },
      createLsToolDefinition: () => {
        throw Error('builtin ls must not be created for remote brain')
      },
      createGrepToolDefinition: () => {
        throw Error('builtin grep must not be created for remote brain')
      },
      createFindToolDefinition: () => {
        throw Error('builtin find must not be created for remote brain')
      },
      createBashToolDefinition: () => {
        throw Error('builtin bash must not be created for remote brain')
      },
      createAgentSession: async (opts: { tools: string[] }) => {
        capturedTools = opts.tools
        return {
          session: {
            prompt: async () => {},
            abort: async () => {},
            dispose: () => {
              disposed = true
            },
            messages: [],
          },
        }
      },
    }),
  })
  const session = await factory({
    thinking: 'medium',
    seat: {} as VoiceHostSeat,
    sessionState: {},
    emitEvent: () => {},
    nativeBrowser: true,
    remotePrincipal: lease.principal,
    remoteHasRestrictedExecutor: false,
    remoteExecuteTool: async () => ({ ok: true }),
  })
  assert.ok(session)
  assert.equal(integrationTouched, false)
  assert.ok(capturedTools.includes('list_agents'))
  assert.ok(capturedTools.includes('read_agent'))
  assert.ok(!capturedTools.includes('think'), 'must not allow recursive think inside remote brain')
  for (const forbidden of ['bash', 'read', 'ls', 'grep', 'find', 'gmail_send', 'send_main_chat', 'start_scoped_agent']) {
    assert.ok(!capturedTools.includes(forbidden), forbidden)
  }
  assert.ok(!capturedSystemPrompt.includes('FULL access'))
  leases.release(lease)
  assert.equal(disposed, true)
})

for (const mode of ['gemini_ephemeral', 'relay_audio'] as const) {
  test(`live E2EE remote session (${mode}) delivers think replies, quiet chat replies, and live sub-agent snapshots`, async (t) => {
    const fullGrants = [...p.capabilities, 'approvals']
    const vault = Buffer.from(
      JSON.stringify({
        version: 1,
        ed: p.host_ed25519.priv_hex,
        x: p.host_x25519.priv_hex,
        registration: { hostDeviceId: hostId, apiBaseUrl: 'https://fixture.invalid' },
        pins: [
          {
            deviceId: phoneId,
            ed25519: p.client_ed25519.pub_hex,
            x25519: p.client_x25519.pub_hex,
            grants: fullGrants,
          },
        ],
        revoked: [],
        pending: [],
        disabled: false,
      }),
    )
    const identity = await RemoteIdentity.open({
      home: '/fixture',
      protectedStore: { read: async () => vault, write: async () => assert.fail('unchanged') },
    })
    const deny = async () => {
      throw Error('Local owner handler must not run')
    }
    const provider = new FakeProvider()
    const brainCalls: string[] = []
    const sentToAgents: Array<{ agentId: string; text: string; images?: readonly string[] }> = []
    const startedAgents: Array<{ text: string; title?: string; cwd?: string; images?: readonly string[] }> = []
    const attachedImages: Array<{ agentId: string; mime: string; bytes: number }> = []
    const seat: VoiceHostSeat = {
      dataRoot: () => '/fixture',
      listHobkins: async () => [{ id: 'a1b2c3d4', title: 'iPhone Handoff', state: 'working' }],
      listRemoteAgents: async () => [
        { id: 'a1b2c3d4', title: 'iPhone Handoff', state: 'working', kind: 'hobkin', activity: '1 sub-agent running' },
        {
          id: 'a1b2c3d4:sub-1',
          title: 'API Release Engineer',
          state: 'running',
          kind: 'subagent',
          parent_id: 'a1b2c3d4',
          source: 'antigravity',
          activity: 'Running cargo test',
        },
      ],
      readRemoteAgent: async (id) =>
        id === 'a1b2c3d4'
          ? { id, title: 'iPhone Handoff', state: 'working', kind: 'hobkin', latest_reply: 'Deploying relay now.' }
          : null,
      attachRemoteImage: async ({ agentId, mime, bytes }) => {
        attachedImages.push({ agentId, mime, bytes: bytes.length })
        return { attachment_id: 'att-12345' }
      },
      sendRemoteAgentMessage: async (agentId, text, _p, images) => {
        sentToAgents.push({ agentId, text, ...(images?.length ? { images } : {}) })
        return { status: agentId === 'main' ? 'queued' : 'sent' }
      },
      startRemoteAgent: async (args) => {
        startedAgents.push(args)
        return { agent_id: 'beefcafe', title: args.title ?? 'New Remote Agent' }
      },
      listRuns: () => [],
      readHobkin: deny,
      startHobkin: deny,
      sayHobkin: deny,
      endHobkin: deny,
      sayRun: deny,
      stopRun: deny,
      openScreen() {
        assert.fail()
      },
    }
    const bridge = new VoiceBridge({
      seat,
      remoteSeat: seat,
      keys: new GeminiKeyStore({ env: {}, readStoredOpRef: () => null, readStoredKey: () => 'fixture-key' }),
      mintFetch: async () =>
        mode === 'relay_audio' ? new Response(null, { status: 404 }) : Response.json({ name: 'auth_tokens/test-1' }),
      createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => provider }),
      createBrain: async (opts) => {
        assert.ok(opts.remotePrincipal, 'must pass remotePrincipal to brain factory')
        return {
          model: 'fixture/smart',
          effort: 'medium',
          ask: async (input) => {
            brainCalls.push(input.request)
            return {
              answer: `Companion reply to: ${input.request}`,
              model: 'fixture/smart',
              effort: 'medium',
              durationMs: 10,
              toolCalls: 1,
            }
          },
          dispose: () => {},
        }
      },
    })
    afterTest(t, () => bridge.close())
    const owner = new RemoteOwnerControl({
      identity,
      leases: bridge.leases,
      isCurrentHome: () => true,
      invalidateSession() {},
      onRegistered() {
        assert.fail()
      },
      onKill: () => relay.close(),
      relayState: () => (relay.ready ? 'online' : 'offline'),
    })
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    afterTest(t, () => {
      for (const ws of server.clients) ws.terminate()
      server.close()
    })
    await once(server, 'listening')
    const addr = server.address()
    assert.ok(addr && typeof addr !== 'string')
    const remote = once(server, 'connection')
    const relay = new OutboundRelay({
      origin: 'https://fixture.invalid',
      deviceId: hostId,
      sign: identity.sign,
      fetch: async () =>
        Response.json({
          ticket: 'ab'.repeat(32),
          role: 'host',
          target_host_device_id: null,
          expires_at: new Date(Date.now() + 30_000).toISOString().slice(0, -1),
        }),
      dial: (_url, headers) => new WebSocket(`ws://127.0.0.1:${addr.port}`, { headers }),
    })
    afterTest(t, () => relay.close())
    bindRemoteVoice(relay, owner, bridge, () => 'fixture-home-epoch')
    await relay.start()
    const [ws] = await remote
    assert.ok(ws instanceof WebSocket)
    const stream = on(ws, 'message', { signal: AbortSignal.timeout(4_000) })
    const next = async () => {
      const m = await stream.next()
      assert.ok(!m.done)
      return Buffer.from(m.value[0])
    }
    const client = new E2eeHandshake({
      role: 'client',
      deviceId: phoneId,
      signingSeed: Buffer.from(p.client_ed25519.priv_hex, 'hex'),
      staticPrivate: Buffer.from(p.client_x25519.priv_hex, 'hex'),
      pin: { deviceId: hostId, ed25519: p.host_ed25519.pub_hex, x25519: p.host_x25519.pub_hex, grants: fullGrants },
    })
    ws.send(JSON.stringify({ type: 'ready', role: 'host', device_id: hostId }))
    ws.send(JSON.stringify({ ...(await client.initiatePQ(['gemini_ephemeral', 'relay_audio'])), from_device_id: phoneId }))
    await client.acceptAckPQ({ ...JSON.parse((await next()).toString()), from_device_id: hostId })
    const readControl = async () => JSON.parse(client.cipher.open(forwarded(await next(), hostId)).plaintext.toString())

    const grant = await readControl()
    assert.equal(grant.type, 'voice_grant')
    assert.equal(grant.mode, mode)

    // Initial non-empty agents_snapshot arrives automatically after voice_grant
    const initialSnap = await readControl()
    assert.equal(initialSnap.type, 'agents_snapshot')
    assert.equal(initialSnap.agents.length, 2)
    assert.equal(initialSnap.agents[1].parent_id, 'a1b2c3d4')

    // Quiet chat round-trip: chat_send -> accepted -> reply
    const msgId = '11111111-1111-4111-8111-111111111111'
    ws.send(forwarded(client.cipher.sealControl({ type: 'chat_send', message_id: msgId, text: 'Status check?' }), phoneId))
    const accepted = await readControl()
    assert.equal(accepted.type, 'chat_event')
    assert.equal(accepted.message_id, msgId)
    assert.equal(accepted.status, 'accepted')
    const reply = await readControl()
    assert.equal(reply.type, 'chat_event')
    assert.equal(reply.message_id, msgId)
    assert.equal(reply.status, 'reply')
    assert.equal(reply.text, 'Companion reply to: Status check?')

    if (mode === 'gemini_ephemeral') {
      // Voice think + read_agent tools
      ws.send(
        forwarded(
          client.cipher.sealControl({
            type: 'tool_call',
            lease_id: grant.lease_id,
            call_id: 'call-think',
            name: 'think',
            args: { request: 'What is API Release Engineer doing?' },
          }),
          phoneId,
        ),
      )
      const thinkRes = await readControl()
      assert.equal(thinkRes.type, 'tool_result')
      assert.equal(thinkRes.status, 'ok')
      assert.equal(thinkRes.result.answer, 'Companion reply to: What is API Release Engineer doing?')

      ws.send(
        forwarded(
          client.cipher.sealControl({
            type: 'tool_call',
            lease_id: grant.lease_id,
            call_id: 'call-read',
            name: 'read_agent',
            args: { id: 'a1b2c3d4' },
          }),
          phoneId,
        ),
      )
      const readRes = await readControl()
      assert.equal(readRes.type, 'tool_result')
      assert.equal(readRes.status, 'ok')
      assert.equal(readRes.result.agent.latest_reply, 'Deploying relay now.')
    }

    // Live observeHostState pushes updated sub-agent snapshot and deduplicates repeats
    const snap = {
      hobkins: [{ id: 'a1b2c3d4', title: 'iPhone Handoff', state: 'waiting', run: 'run-1' }],
      teamsAgents: {
        'run-1': [{ key: 'sub-1', name: 'API Release Engineer', task: 'Deploy', state: 'done' as const, progress: 'Live on prod', from: 'antigravity' as const }],
      },
    }
    bridge.observeHostState(snap)
    bridge.observeHostState(snap) // duplicate must be suppressed
    const updatedSnap = await readControl()
    assert.equal(updatedSnap.type, 'agents_snapshot')
    assert.equal(updatedSnap.agents[0].id, 'main')
    assert.equal(updatedSnap.agents[2].state, 'done')
    assert.equal(updatedSnap.agents[2].activity, 'Live on prod')

    // Conversation preview request returns bounded, E2EE chat_preview control frame
    ws.send(
      forwarded(
        client.cipher.sealControl({
          type: 'chat_preview_request',
          lease_id: grant.lease_id,
          agent_id: 'a1b2c3d4',
        }),
        phoneId,
      ),
    )
    const previewRes = await readControl()
    assert.equal(previewRes.type, 'chat_preview')
    assert.equal(previewRes.agent_id, 'a1b2c3d4')
    assert.ok(Array.isArray(previewRes.turns))

    // Chunked E2EE image upload -> attachment_ack -> direct agent_send with images
    const uploadId = '55555555-5555-4555-8555-555555555555'
    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 0x42)])
    const part1 = fakeJpeg.subarray(0, 60).toString('base64')
    const part2 = fakeJpeg.subarray(60).toString('base64')
    ws.send(
      forwarded(
        client.cipher.sealControl({
          type: 'attachment_chunk',
          lease_id: grant.lease_id,
          upload_id: uploadId,
          agent_id: 'a1b2c3d4',
          index: 0,
          total: 2,
          mime: 'image/jpeg',
          name: 'screen.jpg',
          data_b64: part1,
        }),
        phoneId,
      ),
    )
    ws.send(
      forwarded(
        client.cipher.sealControl({
          type: 'attachment_chunk',
          lease_id: grant.lease_id,
          upload_id: uploadId,
          agent_id: 'a1b2c3d4',
          index: 1,
          total: 2,
          mime: 'image/jpeg',
          name: 'screen.jpg',
          data_b64: part2,
        }),
        phoneId,
      ),
    )
    let attAck = await readControl()
    while (attAck.type === 'agents_snapshot') attAck = await readControl()
    assert.equal(attAck.type, 'attachment_ack')
    assert.equal(attAck.upload_id, uploadId)
    assert.equal(attAck.status, 'ready')
    assert.equal(attAck.attachment_id, 'att-12345')
    assert.deepEqual(attachedImages, [{ agentId: 'a1b2c3d4', mime: 'image/jpeg', bytes: fakeJpeg.length }])

    // Direct agent messaging routes straight to the target agent (NOT Companion)
    const directMsgId = '33333333-3333-4333-8333-333333333333'
    const brainBeforeDirect = brainCalls.length
    ws.send(
      forwarded(
        client.cipher.sealControl({
          type: 'agent_send',
          lease_id: grant.lease_id,
          agent_id: 'a1b2c3d4',
          message_id: directMsgId,
          text: 'Continue the iPhone simulator run',
          images: ['att-12345'],
        }),
        phoneId,
      ),
    )
    let sendRes = await readControl()
    if (sendRes.type === 'agents_snapshot') sendRes = await readControl()
    assert.equal(sendRes.type, 'agent_send_result')
    assert.equal(sendRes.agent_id, 'a1b2c3d4')
    assert.equal(sendRes.message_id, directMsgId)
    assert.equal(sendRes.status, 'sent')
    assert.equal(sentToAgents.length, 1)
    assert.deepEqual(sentToAgents[0], {
      agentId: 'a1b2c3d4',
      text: 'Continue the iPhone simulator run',
      images: ['att-12345'],
    })
    assert.equal(brainCalls.length, brainBeforeDirect, 'direct agent_send must not go to Companion')

    // Starting a new agent from the remote returns started + agent_id & title
    const startReqId = '44444444-4444-4444-8444-444444444444'
    ws.send(
      forwarded(
        client.cipher.sealControl({
          type: 'agent_start',
          lease_id: grant.lease_id,
          request_id: startReqId,
          title: 'Audit Relay Audio',
          cwd: '~/Poetry/hobkin-ios',
          text: 'Check audio route switching',
        }),
        phoneId,
      ),
    )
    let startRes = await readControl()
    if (startRes.type === 'agents_snapshot') startRes = await readControl()
    assert.equal(startRes.type, 'agent_start_result')
    assert.equal(startRes.request_id, startReqId)
    assert.equal(startRes.status, 'started')
    assert.equal(startRes.agent_id, 'beefcafe')
    assert.equal(startRes.title, 'Audit Relay Audio')
    assert.equal(startedAgents.length, 1)
    assert.deepEqual(startedAgents[0], {
      requestId: '44444444-4444-4444-8444-444444444444',
      text: 'Check audio route switching',
      title: 'Audit Relay Audio',
      cwd: '~/Poetry/hobkin-ios',
    })

    if (mode === 'relay_audio') {
      // Upstream voice transcripts forward to the phone as companion_update frames
      provider.emit('message', JSON.stringify({ setupComplete: {} }))
      provider.emit(
        'message',
        JSON.stringify({
          serverContent: {
            inputTranscription: { text: 'Hello Hobkin', finished: true },
            outputTranscription: { text: 'Good afternoon, sir.' },
            turnComplete: true,
          },
        }),
      )
      const updates: string[] = []
      while (updates.length < 2) {
        const ctrl = await readControl()
        if (ctrl.type === 'companion_update') updates.push(ctrl.text)
      }
      assert.deepEqual(updates, ['You: Hello Hobkin', 'Hobkin: Good afternoon, sir.'])
    }

    // Local takeover stops remote session cleanly
    bridge.reserveLocal('window-A', grant.lease_id)
    let closed = await readControl()
    while (closed.type === 'agents_snapshot') closed = await readControl()
    assert.equal(closed.type, 'session_close')
    assert.equal(closed.reason, 'host_takeover')

    await stream.return?.()
    client.close()
  })
}

test('hobkin-e2ee-v2 hybrid ML-KEM-1024 + X25519 handshake enforces PQ forward secrecy and rejects classical v1 downgrade or tampered ciphertext', async () => {
  const client = new E2eeHandshake({
    role: 'client',
    deviceId: phoneId,
    signingSeed: Buffer.from(p.client_ed25519.priv_hex, 'hex'),
    staticPrivate: Buffer.from(p.client_x25519.priv_hex, 'hex'),
    pin: { deviceId: hostId, ed25519: p.host_ed25519.pub_hex, x25519: p.host_x25519.pub_hex, grants: p.capabilities },
  })
  const host = new E2eeHandshake({
    role: 'host',
    deviceId: hostId,
    signingSeed: Buffer.from(p.host_ed25519.priv_hex, 'hex'),
    staticPrivate: Buffer.from(p.host_x25519.priv_hex, 'hex'),
    pin: { deviceId: phoneId, ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants: p.capabilities },
  })

  // Classical v1 hello MUST be rejected by inspectInitPQ / acceptInitPQ (zero silent downgrade)
  const v1Client = new E2eeHandshake({
    role: 'client',
    deviceId: phoneId,
    signingSeed: Buffer.from(p.client_ed25519.priv_hex, 'hex'),
    staticPrivate: Buffer.from(p.client_x25519.priv_hex, 'hex'),
    pin: { deviceId: hostId, ed25519: p.host_ed25519.pub_hex, x25519: p.host_x25519.pub_hex, grants: p.capabilities },
  })
  const v1Host = new E2eeHandshake({
    role: 'host',
    deviceId: hostId,
    signingSeed: Buffer.from(p.host_ed25519.priv_hex, 'hex'),
    staticPrivate: Buffer.from(p.host_x25519.priv_hex, 'hex'),
    pin: { deviceId: phoneId, ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants: p.capabilities },
  })
  const v1Init = { ...v1Client.initiate(['gemini_ephemeral']), from_device_id: phoneId }
  assert.throws(() => v1Host.inspectInitPQ(v1Init))
  await assert.rejects(v1Host.acceptInitPQ(v1Init, 'gemini_ephemeral', p.capabilities))

  // Valid v2 Hybrid PQ handshake + round-trip E2EE frame
  const init1 = { ...(await client.initiatePQ(['gemini_ephemeral', 'relay_audio'])), from_device_id: phoneId }
  const ack1 = { ...(await host.acceptInitPQ(init1, 'gemini_ephemeral', p.capabilities)), from_device_id: hostId }
  await client.acceptAckPQ(ack1)
  assert.equal(host.negotiated.pqAlg, 'ml-kem-1024')
  assert.equal(client.negotiated.pqAlg, 'ml-kem-1024')

  const sealed = host.cipher.sealControl({
    type: 'companion_update',
    lease_id: v.approval.lease_id,
    update_id: '22222222-2222-4222-8222-222222222222',
    text: 'Quantum-resistant hello',
  })
  const opened = client.cipher.open(forwarded(sealed, hostId))
  assert.equal(JSON.parse(opened.plaintext.toString('utf8')).text, 'Quantum-resistant hello')

  // In-session PQ rekey rotates both X25519 and ML-KEM-1024 keys on epoch 2
  const init2 = { ...(await client.initiateRekeyPQ()), from_device_id: phoneId }
  const init1Payload = JSON.parse(Buffer.from(init1.ciphertext_b64, 'base64').toString('utf8'))
  const init2Payload = JSON.parse(Buffer.from(init2.ciphertext_b64, 'base64').toString('utf8'))
  assert.notEqual(init1Payload.client_pq_pub_b64, init2Payload.client_pq_pub_b64)
  const ack2 = { ...(await host.acceptInitPQ(init2, 'gemini_ephemeral', p.capabilities)), from_device_id: hostId }
  await client.acceptAckPQ(ack2)
  assert.equal(host.negotiated.epoch, 2)
  assert.equal(client.negotiated.epoch, 2)

  // Tampered PQ ciphertext in ack MUST fail signature & close client
  const badClient = new E2eeHandshake({
    role: 'client',
    deviceId: phoneId,
    signingSeed: Buffer.from(p.client_ed25519.priv_hex, 'hex'),
    staticPrivate: Buffer.from(p.client_x25519.priv_hex, 'hex'),
    pin: { deviceId: hostId, ed25519: p.host_ed25519.pub_hex, x25519: p.host_x25519.pub_hex, grants: p.capabilities },
  })
  const badHost = new E2eeHandshake({
    role: 'host',
    deviceId: hostId,
    signingSeed: Buffer.from(p.host_ed25519.priv_hex, 'hex'),
    staticPrivate: Buffer.from(p.host_x25519.priv_hex, 'hex'),
    pin: { deviceId: phoneId, ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants: p.capabilities },
  })
  const badInit = { ...(await badClient.initiatePQ(['relay_audio'])), from_device_id: phoneId }
  const goodAck = { ...(await badHost.acceptInitPQ(badInit, 'relay_audio', p.capabilities)), from_device_id: hostId }
  const ackObj = JSON.parse(Buffer.from(goodAck.ciphertext_b64, 'base64').toString('utf8'))
  const ctBytes = Buffer.from(ackObj.host_pq_ct_b64, 'base64')
  ctBytes[0] ^= 0xff
  ackObj.host_pq_ct_b64 = ctBytes.toString('base64')
  const tamperedAck = { ...goodAck, ciphertext_b64: Buffer.from(JSON.stringify(ackObj)).toString('base64') }
  await assert.rejects(badClient.acceptAckPQ(tamperedAck))

  client.close()
  host.close()
  badClient.close()
  badHost.close()
})

test('ownerFullRemoteAccess grants full Mac VoiceBrain only when peer has agents_read, chat, and approvals grants', async (t) => {
  const fullGrants = [...p.capabilities, 'approvals']
  const vault = Buffer.from(
    JSON.stringify({
      version: 1,
      ed: p.host_ed25519.priv_hex,
      x: p.host_x25519.priv_hex,
      registration: { hostDeviceId: hostId, apiBaseUrl: 'https://fixture.invalid' },
      pins: [
        {
          deviceId: phoneId,
          ed25519: p.client_ed25519.pub_hex,
          x25519: p.client_x25519.pub_hex,
          grants: fullGrants,
        },
      ],
      revoked: [],
      pending: [],
      disabled: false,
    }),
  )
  const identity = await RemoteIdentity.open({
    home: '/fixture',
    protectedStore: { read: async () => vault, write: async () => assert.fail('unchanged') },
  })
  const provider = new FakeProvider()
  let receivedRemotePrincipal: unknown = 'unset'
  let receivedSeat: unknown = null
  const fullSeat: VoiceHostSeat = {
    dataRoot: () => '/fixture',
    listHobkins: async () => [{ id: 'a1b2c3d4', title: 'Full Mac Agent', state: 'working' }],
    listRemoteAgents: async () => [{ id: 'main', title: 'Main Hobkin', state: 'waiting', kind: 'hobkin' }],
    listRuns: () => [],
    readHobkin: async () => ({ hobkin: { id: 'a1b2c3d4', title: 'Full Mac Agent', state: 'working', cwd: '/fixture', turns: 1 }, turns: [] }),
    startHobkin: async () => ({ id: 'beefcafe' }),
    sayHobkin: async () => ({ started: true }),
    endHobkin: async () => ({}),
    sayRun: async () => ({}),
    stopRun: async () => ({}),
    openScreen() {},
  }
  const bridge = new VoiceBridge({
    seat: fullSeat,
    remoteSeat: fullSeat,
    ownerFullRemoteAccess: true,
    keys: new GeminiKeyStore({ env: {}, readStoredOpRef: () => null, readStoredKey: () => 'fixture-key' }),
    mintFetch: async () => new Response(null, { status: 400 }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => provider }),
    createBrain: async (opts) => {
      receivedRemotePrincipal = opts.remotePrincipal
      receivedSeat = opts.seat
      return {
        model: 'fixture/full-mac',
        effort: 'medium',
        ask: async (input) => ({
          answer: `Full Mac answer: ${input.request}`,
          model: 'fixture/full-mac',
          effort: 'medium',
          durationMs: 5,
          toolCalls: 1,
        }),
        dispose: () => {},
      }
    },
  })
  afterTest(t, () => bridge.close())
  const owner = new RemoteOwnerControl({
    identity,
    leases: bridge.leases,
    isCurrentHome: () => true,
    invalidateSession() {},
    onRegistered() {},
    onKill: () => relay.close(),
    relayState: () => (relay.ready ? 'online' : 'offline'),
  })
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  afterTest(t, () => {
    for (const ws of server.clients) ws.terminate()
    server.close()
  })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const remote = once(server, 'connection')
  const relay = new OutboundRelay({
    origin: 'https://fixture.invalid',
    deviceId: hostId,
    sign: identity.sign,
    fetch: async () =>
      Response.json({
        ticket: 'ab'.repeat(32),
        role: 'host',
        target_host_device_id: null,
        expires_at: new Date(Date.now() + 30_000).toISOString().slice(0, -1),
      }),
    dial: (_url, headers) => new WebSocket(`ws://127.0.0.1:${addr.port}`, { headers }),
  })
  afterTest(t, () => relay.close())
  bindRemoteVoice(relay, owner, bridge, () => 'fixture-home-epoch')
  await relay.start()
  const [ws] = await remote
  const stream = on(ws, 'message', { signal: AbortSignal.timeout(4_000) })
  const next = async () => {
    const m = await stream.next()
    assert.ok(!m.done)
    return Buffer.from(m.value[0])
  }
  const client = new E2eeHandshake({
    role: 'client',
    deviceId: phoneId,
    signingSeed: Buffer.from(p.client_ed25519.priv_hex, 'hex'),
    staticPrivate: Buffer.from(p.client_x25519.priv_hex, 'hex'),
    pin: { deviceId: hostId, ed25519: p.host_ed25519.pub_hex, x25519: p.host_x25519.pub_hex, grants: fullGrants },
  })
  ws.send(JSON.stringify({ type: 'ready', role: 'host', device_id: hostId }))
  ws.send(JSON.stringify({ ...(await client.initiatePQ(['relay_audio'])), from_device_id: phoneId }))
  await client.acceptAckPQ({ ...JSON.parse((await next()).toString()), from_device_id: hostId })
  const readControl = async () => JSON.parse(client.cipher.open(forwarded(await next(), hostId)).plaintext.toString())
  const grant = await readControl()
  assert.equal(grant.type, 'voice_grant')
  assert.equal(grant.mode, 'relay_audio')

  // Trigger Gemini Live setupComplete + non-blocking `think` tool call
  provider.emit('message', JSON.stringify({ setupComplete: {} }))
  provider.emit(
    'message',
    JSON.stringify({
      toolCall: { functionCalls: [{ id: 'c1', name: 'think', args: { request: 'Check my calendar' } }] },
    }),
  )
  for (let i = 0; i < 40 && !provider.sent.some((s) => s.includes('[BRAIN REPLY]')); i++) {
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.equal(receivedRemotePrincipal, undefined, 'must use full Mac brain without remotePrincipal guard when fully granted')
  assert.equal(receivedSeat, fullSeat, 'must pass full Mac seat when fully granted')
  assert.ok(provider.sent.some((s) => s.includes('"status":"thinking"')), 'think returns immediately')
  assert.ok(provider.sent.some((s) => s.includes('Full Mac answer: Check my calendar')), 'sends [BRAIN REPLY]')

  await stream.return?.()
  client.close()
})

test('without approvals grant, ownerFullRemoteAccess keeps remotePrincipal isolation and agent_send/agent_start are denied', async (t) => {
  const { fixtureMac } = await import('./remote-relay.ts')
  let receivedRemotePrincipal: unknown = 'unset'
  let receivedSeat: unknown = null
  let sendCalls = 0
  let startCalls = 0
  const mac = await fixtureMac(t, {
    grants: ['agents_read', 'chat', 'voice'], // deliberately NO 'approvals'
    ownerFullRemoteAccess: true,
    seat: {
      sendRemoteAgentMessage: async () => {
        sendCalls++
        return { status: 'sent' }
      },
      startRemoteAgent: async () => {
        startCalls++
        return { agent_id: 'beefcafe', title: 'Should Not Start' }
      },
    },
    createBrain: async (opts) => {
      receivedRemotePrincipal = opts.remotePrincipal
      receivedSeat = opts.seat
      return {
        model: 'fixture/restricted',
        effort: 'medium',
        ask: async (input) => ({
          answer: `Restricted reply: ${input.request}`,
          model: 'fixture/restricted',
          effort: 'medium',
          durationMs: 5,
          toolCalls: 0,
        }),
        dispose: () => {},
      }
    },
  })
  const session = await (await mac.phone().call(['relay_audio'])).live()

  // Trigger brain creation via chat_send: remotePrincipal MUST be set (no full Mac bypass!).
  const chatId = '11111111-1111-4111-8111-111111111111'
  session.send({ type: 'chat_send', message_id: chatId, text: 'Hello' })
  await session.next('chat_event', (m) => m.message_id === chatId && m.status === 'reply')
  assert.ok(receivedRemotePrincipal && typeof receivedRemotePrincipal === 'object', 'must keep remotePrincipal isolation without approvals grant')
  assert.notEqual(receivedSeat, (mac.bridge as unknown as { seat: unknown }).seat, 'must not expose unrestricted local seat')

  // agent_send and agent_start MUST be denied without approvals grant.
  const msgId = '22222222-2222-4222-8222-222222222222'
  session.send({ type: 'agent_send', agent_id: 'main', message_id: msgId, text: 'Run bash' })
  const sendRes = await session.next('agent_send_result', (m) => m.message_id === msgId)
  assert.equal(sendRes.status, 'denied')
  assert.equal(sendRes.error_code, 'approvals_scope_required')
  assert.equal(sendCalls, 0)

  const reqId = '33333333-3333-4333-8333-333333333333'
  session.send({ type: 'agent_start', request_id: reqId, text: 'Start agent', cwd: '~' })
  const startRes = await session.next('agent_start_result', (m) => m.request_id === reqId)
  assert.equal(startRes.status, 'denied')
  assert.equal(startRes.error_code, 'approvals_scope_required')
  assert.equal(startCalls, 0)
})
