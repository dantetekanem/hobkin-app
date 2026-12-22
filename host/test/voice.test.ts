import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { VOICE_MODEL_DEFAULT, VOICE_NAME_DEFAULT, type VoiceHostEvent } from '#shared/protocol/voice.ts'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { GeminiKeyStore, MissingGeminiKeyError, parseShellRcGeminiValue, redactSecret } from '../src/voice/credentials.ts'
import { GeminiLiveClient, type GeminiLiveSocketLike } from '../src/voice/gemini-live.ts'
import { VoiceSettingsFile } from '../src/voice/settings.ts'
import { buildVoiceSystemInstruction, executeVoiceTool, type VoiceHostSeat, type VoiceToolSessionState } from '../src/voice/tools.ts'

class FakeSocket extends EventEmitter implements GeminiLiveSocketLike {
  readyState = 1
  sent: Array<string | Buffer> = []
  closedWith: { code?: number; reason?: string } | null = null

  send(data: string | Buffer): void {
    this.sent.push(data)
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3
    this.closedWith = { code, reason }
    this.emit('close', code ?? 1000, Buffer.from(reason ?? ''))
  }
}

function makeSeat(overrides: Partial<VoiceHostSeat> = {}): VoiceHostSeat {
  return {
    dataRoot: () => '/tmp/nonexistent-hobkin-test-root',
    listHobkins: async () => [{ id: 'a1b2c3d4', title: 'Fix billing', state: 'waiting', cwd: '/tmp/app' }],
    readHobkin: async (id) => ({
      hobkin: { id, title: 'Fix billing', state: 'waiting', cwd: '/tmp/app', turns: 1, run: null },
      turns: [{ n: 1, status: 'completed', prompt: 'Fix rounding', answer: 'Done and tested.' }],
    }),
    startHobkin: async ({ cwd, title }) => ({ id: 'deadbeef', title: title ?? cwd, run: 'run-1' }),
    sayHobkin: async () => ({ ok: true }),
    endHobkin: async () => ({ ok: true }),
    listRuns: () => [],
    stopRun: async () => ({ ok: true }),
    sayRun: async () => ({ ok: true }),
    browserRun: async () => ({ ok: true, text: 'Opened page' }),
    listMemories: async () => [{ name: 'lives-in-london', kind: 'about', description: 'Lives in London, ON' }],
    recentChat: () => [{ role: 'user', text: 'Hey Hobkin' }],
    openScreen: () => {},
    home: '/Users/tester',
    ...overrides,
  }
}

test('review_rebuild targets the mounted review or an explicit id without opening or delegating', async () => {
  const mounted = 'change:shop:abc', specified = 'pr:acme/app/9'
  const ids: string[] = []
  const seat = makeSeat({ rebuildReview: async (id) => {
    ids.push(id)
    return { id, state: 'ready', phase: 'queued', head: 'b'.repeat(40), stale: true, preparedAt: null, error: null, storyBy: null }
  } })
  const context = { screen: 'review', openAgent: null, openReview: mounted }
  const options = { sessionState: { activeReviewId: specified } }
  const result = await executeVoiceTool(seat, 'review_rebuild', {}, context, options)
  assert.equal(result.navigate, undefined)
  assert.equal(result.output.status, 'queued')
  assert.equal(result.output.head, 'b'.repeat(40))
  await executeVoiceTool(seat, 'review_rebuild', { review_id: specified })
  await assert.rejects(executeVoiceTool(seat, 'review_rebuild', {}, undefined, options), /No open review/)
  await assert.rejects(executeVoiceTool(seat, 'review_rebuild', { review_id: 'shop' }, context), /exact review ID/)
  assert.deepEqual(ids, [mounted, specified])
})

test('review_rebuild reports the unchanged-review warning and host failures without retrying', async () => {
  const id = 'change:shop:abc'
  let calls = 0
  const seat = makeSeat({ rebuildReview: async () => {
    calls++
    return { id, state: 'ready', phase: null, head: 'b'.repeat(40), stale: false, preparedAt: null, error: null, storyBy: null,
      again: { why: 'Nothing changed. Rebuilding costs a whole review.' } }
  } })
  const result = await executeVoiceTool(seat, 'review_rebuild', { review_id: id })
  assert.equal(result.output.ok, false)
  assert.equal(result.output.status, 'confirmation_required')
  assert.match(String(result.output.note), /costs a whole review/)
  assert.equal(calls, 1)
  await assert.rejects(executeVoiceTool(makeSeat({ rebuildReview: async () => { throw new Error('A merge was requested.') } }),
    'review_rebuild', { review_id: id }), /A merge was requested/)
  await assert.rejects(executeVoiceTool(makeSeat({ rebuildReview: async () => ({
    id, state: 'ready', phase: null, head: null, stale: true, preparedAt: null, error: 'Could not prepare the newer review.', storyBy: null,
  }) }), 'review_rebuild', { review_id: id }), /Could not prepare the newer review/)
})

test('parseShellRcGeminiValue reads quoted, bare, and op read exports without shell execution', () => {
  assert.deepEqual(parseShellRcGeminiValue('export GEMINI_API_KEY="AIzaTestKey1234567890"'), { key: 'AIzaTestKey1234567890' })
  assert.deepEqual(parseShellRcGeminiValue("GEMINI_API_KEY='AIzaSingleQuote123456'"), { key: 'AIzaSingleQuote123456' })
  assert.deepEqual(parseShellRcGeminiValue('export GOOGLE_API_KEY=AIzaBareKey1234567890 # inline comment'), { key: 'AIzaBareKey1234567890' })
  assert.deepEqual(parseShellRcGeminiValue('export GEMINI_API_KEY=$(op read "op://Private/Gemini API/credential")'), {
    opRef: 'op://Private/Gemini API/credential',
  })
  // Ignores commented lines and arbitrary command substitutions.
  assert.deepEqual(parseShellRcGeminiValue('# export GEMINI_API_KEY="nope"\nexport GEMINI_API_KEY=$(whoami)'), {})
})

test('GeminiKeyStore resolves env, ~/.zshrc, and 1Password in order and redacts secrets', async () => {
  const fromEnv = new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaEnvSecret123456789012' }, fileExists: () => false })
  assert.deepEqual(await fromEnv.resolve(), { apiKey: 'AIzaEnvSecret123456789012', source: 'env' })

  const fromRc = new GeminiKeyStore({
    env: {},
    home: '/home/test',
    fileExists: (p) => p === '/home/test/.zshrc',
    readText: async () => 'export GEMINI_API_KEY="AIzaZshrcSecret1234567890"\n',
  })
  assert.deepEqual(await fromRc.resolve(), { apiKey: 'AIzaZshrcSecret1234567890', source: 'zshrc' })

  const opCalls: Array<{ bin: string; args: readonly string[] }> = []
  const fromOp = new GeminiKeyStore({
    env: {},
    fileExists: (p) => p === '/opt/homebrew/bin/op',
    runOp: async (bin, args) => {
      opCalls.push({ bin, args })
      return args[0] === 'read'
        ? 'AIzaOnePasswordRef1234567\n'
        : JSON.stringify({ fields: [{ label: 'API Key', type: 'CONCEALED', value: 'AIzaOnePasswordItem123456' }] })
    },
  })
  assert.deepEqual(await fromOp.resolve('op://Private/Gemini/credential'), { apiKey: 'AIzaOnePasswordRef1234567', source: '1password' })
  assert.deepEqual(await fromOp.resolve('Gemini API'), { apiKey: 'AIzaOnePasswordItem123456', source: '1password' })
  assert.equal(opCalls.length, 2)

  const missing = new GeminiKeyStore({ env: {}, fileExists: () => false })
  await assert.rejects(() => missing.resolve(), MissingGeminiKeyError)

  const scrubbed = redactSecret('Failed wss://host?key=AIzaSuperSecretKey12345678901234', 'AIzaSuperSecretKey12345678901234')
  assert.ok(!scrubbed.includes('AIzaSuperSecret'))
})

test('GeminiLiveClient completes setup, streams binary JSON responses, audio, tools, and pause stream end', () => {
  const fake = new FakeSocket()
  const events: string[] = []
  const audioChunks: Buffer[] = []
  const toolCallsSeen: string[] = []

  const client = new GeminiLiveClient({
    apiKey: 'AIzaFakeSecretKey123456789012',
    model: VOICE_MODEL_DEFAULT,
    voice: VOICE_NAME_DEFAULT,
    systemInstruction: 'Be brief.',
    tools: [],
    createSocket: () => fake,
    callbacks: {
      onSetupComplete: () => events.push('setup'),
      onAudio: (pcm) => audioChunks.push(pcm),
      onInputTranscript: (t) => events.push(`in:${t}`),
      onOutputTranscript: (t) => events.push(`out:${t}`),
      onInterrupted: () => events.push('interrupted'),
      onTurnComplete: () => events.push('done'),
      onToolCalls: (calls) => toolCallsSeen.push(...calls.map((c) => `${c.id}:${c.name}`)),
      onToolCallCancelled: (ids) => events.push(`cancel:${ids.join(',')}`),
      onError: (msg) => events.push(`err:${msg}`),
      onClose: () => events.push('close'),
    },
  })

  fake.emit('open')
  assert.equal(fake.sent.length, 1)
  const setup = JSON.parse(String(fake.sent[0])) as { setup: { model: string; generationConfig: { responseModalities: string[] } } }
  assert.equal(setup.setup.model, `models/${VOICE_MODEL_DEFAULT}`)
  assert.deepEqual(setup.setup.generationConfig.responseModalities, ['AUDIO'])

  // Google sends JSON payloads over binary WebSocket frames.
  fake.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))
  assert.equal(client.isReady, true)

  client.sendAudioPcm16(Buffer.from([1, 2, 3, 4]))
  client.sendAudioStreamEnd()
  const audioFrame = JSON.parse(String(fake.sent[1])) as { realtimeInput: { audio: { mimeType: string; data: string } } }
  assert.equal(audioFrame.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000')
  const pauseFrame = JSON.parse(String(fake.sent[2])) as { realtimeInput: { audioStreamEnd: boolean } }
  assert.equal(pauseFrame.realtimeInput.audioStreamEnd, true)

  fake.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        serverContent: {
          inputTranscription: { text: 'Start an agent' },
          outputTranscription: { text: 'Starting it now.' },
          modelTurn: {
            parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from([10, 20]).toString('base64') } }],
          },
          turnComplete: true,
        },
        toolCall: { functionCalls: [{ id: 'c1', name: 'list_agents', args: {} }] },
      }),
    ),
  )

  assert.deepEqual(events, ['setup', 'in:Start an agent', 'out:Starting it now.', 'done'])
  assert.equal(audioChunks.length, 1)
  assert.deepEqual([...audioChunks[0]!], [10, 20])
  assert.deepEqual(toolCallsSeen, ['c1:list_agents'])

  client.close()
})

test('VoiceBridge handles start, pause audio gating, tool execution, navigation, and clean stop', async () => {
  const clientSocket = new FakeSocket()
  const providerSocket = new FakeSocket()
  const startedArgs: Array<{ cwd: string; text?: string; tier: string }> = []

  const bridge = new VoiceBridge({
    seat: makeSeat({
      startHobkin: async (args) => {
        startedArgs.push(args)
        return { id: 'cafebabe', title: 'Voice started' }
      },
    }),
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaBridgeKey1234567890123' }, fileExists: () => false }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
  })

  assert.equal(bridge.isActive, false)
  bridge.handleConnection(clientSocket as unknown as WebSocket)
  assert.equal(bridge.isActive, true)

  clientSocket.emit('message', JSON.stringify({ type: 'start', voice: 'friday', context: { screen: 'home', openAgent: null } }), false)
  await new Promise((r) => setTimeout(r, 15))
  providerSocket.emit('open')
  providerSocket.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))

  // While unpaused, binary PCM forwards to Gemini.
  clientSocket.emit('message', Buffer.from([1, 2, 3, 4]), true)
  assert.equal(providerSocket.sent.length, 2) // setup + 1 audio frame

  // Pausing sends audioStreamEnd and drops subsequent audio frames.
  clientSocket.emit('message', JSON.stringify({ type: 'pause', paused: true }), false)
  await new Promise((r) => setTimeout(r, 10))
  clientSocket.emit('message', Buffer.from([5, 6, 7, 8]), true)
  assert.equal(providerSocket.sent.length, 3) // setup + 1 audio + audioStreamEnd

  // Tool call executes start_agent, sends toolResponse back, and emits navigate to UI.
  providerSocket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        toolCall: {
          functionCalls: [{ id: 't1', name: 'start_agent', args: { task: 'Run tests', project_or_folder: '~', tier: 'high' } }],
        },
      }),
    ),
  )
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(startedArgs.length, 1)
  assert.equal(startedArgs[0]!.tier, 'high')
  const uiEvents = clientSocket.sent
    .filter((entry): entry is string => typeof entry === 'string')
    .map((line) => JSON.parse(line) as VoiceHostEvent)
  assert.ok(uiEvents.some((e) => e.type === 'navigate' && e.agentId === 'hobkin:cafebabe'))
  assert.ok(uiEvents.some((e) => e.type === 'tool' && e.id === 't1' && e.status === 'done'))

  // Stop tears down cleanly and marks bridge inactive.
  clientSocket.emit('message', JSON.stringify({ type: 'stop' }), false)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(bridge.isActive, false)
  assert.ok(providerSocket.closedWith !== null)
})

test('executeVoiceTool targets the currently open durable hobkin when id is omitted', async () => {
  const said: Array<{ id: string; text: string }> = []
  const seat = makeSeat({
    sayHobkin: async (id, text) => {
      said.push({ id, text })
      return { ok: true }
    },
  })
  const result = await executeVoiceTool(seat, 'message_agent', { text: 'Run bun test' }, { screen: 'agent', openAgent: 'hobkin:e611812e' })
  assert.deepEqual(said, [{ id: 'e611812e', text: 'Run bun test' }])
  assert.equal(result.output.id, 'e611812e')
})

test('open_url directly opens websites in Hobkin Canvas browser and navigates to canvas', async () => {
  const actions: unknown[] = []
  const seat = makeSeat({
    browserRun: async (action) => {
      actions.push(action)
      return { ok: true, text: 'Opened https://www.google.com/' }
    },
  })
  const result = await executeVoiceTool(seat, 'open_url', { url: 'google.com' })
  assert.deepEqual(actions, [{ do: 'open', url: 'https://google.com/' }])
  assert.deepEqual(result.navigate, { type: 'navigate', screen: 'canvas' })
  assert.equal(result.summary, 'Opened google.com')
})

test('VoiceSettingsFile persists key owner-only (0600), masks hint, and never leaks raw key in public view', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-voice-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const settings = new VoiceSettingsFile(dir)
  const keys = new GeminiKeyStore({
    env: {},
    fileExists: () => false,
    readStoredKey: () => settings.readRaw().apiKey ?? null,
    readStoredOpRef: () => settings.readRaw().opRef ?? null,
  })

  // Fresh install with no key defaults to disabled.
  const initial = settings.readView(keys.detectSource())
  assert.equal(initial.enabled, false)
  assert.equal(initial.hasStoredKey, false)
  assert.equal(initial.thinking, 'medium')

  // Saving an API key auto-enables, writes 0600, returns masked hint only, and resolves via GeminiKeyStore.
  const saved = settings.save(
    {
      apiKey: 'AQ.Ab8RN6ExampleSecretKey1234567890SGoA',
      thinking: 'high',
      voice: 'tars',
      personality: '  Humor setting 75%, dry deadpan mission control.  ',
    },
    () => keys.detectSource(),
  )
  assert.equal(saved.enabled, true)
  assert.equal(saved.hasStoredKey, true)
  assert.equal(saved.keyHint, '…SGoA')
  assert.equal(saved.detectedSource, 'settings')
  assert.equal(saved.thinking, 'high')
  assert.equal(saved.voice, 'tars')
  assert.equal(saved.personality, 'Humor setting 75%, dry deadpan mission control.')
  assert.ok(!JSON.stringify(saved).includes('ExampleSecret'))
  assert.equal(statSync(settings.path).mode & 0o777, 0o600)

  const resolved = await keys.resolve()
  assert.equal(resolved.source, 'settings')
  assert.equal(resolved.apiKey, 'AQ.Ab8RN6ExampleSecretKey1234567890SGoA')

  // Clearing key and personality removes both cleanly.
  keys.clear()
  const cleared = settings.save({ apiKey: null, personality: '   ', enabled: false }, () => keys.detectSource())
  assert.equal(cleared.hasStoredKey, false)
  assert.equal(cleared.keyHint, null)
  assert.equal(cleared.personality, '')
  assert.equal(cleared.enabled, false)
})

test('buildVoiceSystemInstruction layers custom personality onto Tars while preserving tool honesty', () => {
  const prompt = buildVoiceSystemInstruction(
    { screen: 'home', openAgent: null },
    { userName: 'Tester' },
    'tars',
    'Humor setting 75%, honesty 90%, dry deadpan banter.',
  )
  assert.ok(prompt.includes('T.A.R.S.'))
  assert.ok(prompt.includes('CUSTOM PERSONALITY'))
  assert.ok(prompt.includes('Humor setting 75%, honesty 90%, dry deadpan banter.'))
  assert.ok(prompt.includes('HONESTY RULE'))
})

test('VoiceBridge injects custom personality into Gemini Live setup instruction', async () => {
  const clientSocket = new FakeSocket()
  const providerSocket = new FakeSocket()
  const bridge = new VoiceBridge({
    seat: makeSeat(),
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaBridgeKey1234567890123' }, fileExists: () => false }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
  })

  bridge.handleConnection(clientSocket as unknown as WebSocket)
  clientSocket.emit(
    'message',
    JSON.stringify({
      type: 'start',
      voice: 'tars',
      personality: 'Deadpan 80% humor, zero fluff.',
      context: { screen: 'home', openAgent: null },
    }),
    false,
  )
  await new Promise((r) => setTimeout(r, 15))
  providerSocket.emit('open')

  const setup = JSON.parse(String(providerSocket.sent[0])) as {
    setup: {
      systemInstruction: { parts: Array<{ text: string }> }
      generationConfig: { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } } }
    }
  }
  assert.equal(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Alnilam')
  assert.ok(setup.setup.systemInstruction.parts[0]!.text.includes('Deadpan 80% humor, zero fluff.'))
  bridge.close()
})

test('ask_companion delegates [voice mode]: {message} directly to main chat', async () => {
  const seen: Array<{ text: string; during?: string }> = []
  const seat = makeSeat({
    sendMainChat: async (args) => {
      seen.push(args)
      return { id: `main-${seen.length}`, queued: false }
    },
  })

  const res = await executeVoiceTool(seat, 'ask_companion', { question: 'Quick check' })
  assert.equal(res.output.ok, true)
  assert.equal(res.output.delegated, true)
  assert.equal(res.output.runId, 'main-1')
  assert.equal(res.output.message, '[voice mode]: Quick check')
  assert.deepEqual(seen, [{ text: '[voice mode]: Quick check', during: 'follow-up' }])
})

test('start_agent delegates with explicit Gemini/xhigh engine, read-only discuss mode, and optional background focus', async () => {
  const calls: Array<{ cwd: string; text?: string; tier: string; engine?: unknown }> = []
  const seat = makeSeat({
    startHobkin: async (args) => {
      calls.push(args)
      return { id: 'f1f2f3f4', title: args.title ?? 'Feature 1' }
    },
  })

  const res = await executeVoiceTool(seat, 'start_agent', {
    task: 'Design the new caching layer',
    project_or_folder: '~',
    title: 'Feature 1 Cache',
    engine: 'gemini',
    effort: 'xhigh',
    phase: 'discuss',
    focus: 'false',
  })

  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.engine, { kind: 'antigravity', effort: 'xhigh' })
  assert.ok(calls[0]!.text?.includes('do NOT edit files yet'))
  assert.equal(res.navigate, undefined)
  assert.equal(res.output.phase, 'discuss')
  assert.equal(res.output.engine, 'antigravity/xhigh')
})

test('VoiceBridge proactively announces finished background agents at quiet turn boundaries without talking over speech', async () => {
  const clientSocket = new FakeSocket()
  const providerSocket = new FakeSocket()
  const bridge = new VoiceBridge({
    updateFlushMs: 15,
    seat: makeSeat({
      listHobkins: async () => [{ id: 'a1b2c3d4', title: 'Feature 1', state: 'working', turns: 1 }],
      readHobkin: async (id) => ({
        hobkin: { id, title: 'Feature 1', state: 'waiting', cwd: '/tmp/app', turns: 1, run: null },
        turns: [{ n: 1, status: 'completed', prompt: 'Plan feature 1', answer: 'Should we store tokens in Postgres or Redis?' }],
      }),
    }),
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaBridgeKey1234567890123' }, fileExists: () => false }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
  })

  bridge.handleConnection(clientSocket as unknown as WebSocket)
  clientSocket.emit('message', JSON.stringify({ type: 'start', voice: 'tars', context: { screen: 'home', openAgent: null } }), false)
  await new Promise((r) => setTimeout(r, 15))
  providerSocket.emit('open')
  providerSocket.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))

  // Simulate assistant currently speaking when the background agent finishes.
  providerSocket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from([1, 2]).toString('base64') } }] },
        },
      }),
    ),
  )

  bridge.observeHostState({
    hobkins: [
      {
        id: 'a1b2c3d4',
        title: 'Feature 1',
        state: 'waiting',
        turns: 1,
        last: { status: 'completed', said: 'Should we store tokens in Postgres or Redis?', at: '2026-12-08T04:00:00Z' },
      },
    ],
  })
  await new Promise((r) => setTimeout(r, 35))
  // Still speaking -> must NOT have interrupted Gemini Live yet.
  assert.equal(providerSocket.sent.length, 1)

  // Turn completes -> queued live update flushes cleanly once.
  providerSocket.emit('message', Buffer.from(JSON.stringify({ serverContent: { turnComplete: true } })))
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(providerSocket.sent.length, 2)
  const sentUpdate = JSON.parse(String(providerSocket.sent[1])) as {
    clientContent: { turns: Array<{ parts: Array<{ text: string }> }> }
  }
  const text = sentUpdate.clientContent.turns[0]!.parts[0]!.text
  assert.ok(text.includes('[LIVE AGENT UPDATE'))
  assert.ok(text.includes('Feature 1'))
  assert.ok(text.includes('Postgres or Redis'))
  bridge.close()
})

test('Review Conductor walks steps, shows code, stages comments, and enforces preview before verdict execution', async () => {
  const shown: unknown[] = []
  const notes: unknown[] = []
  const verdicts: unknown[] = []
  const confirmHex = 'a'.repeat(64)
  const sessionState: VoiceToolSessionState = {}

  const seat = makeSeat({
    reviewMap: async (id) => ({
      id,
      title: 'Fix auth race',
      summary: 'Serializes token refresh.',
      head: '1234567890abcdef',
      outdated: false,
      notices: [],
      nodes: [{ id: 'n1', kind: 'code', title: 'refreshToken', path: 'src/auth.ts', summary: 'Locks refresh' }],
      wires: [],
      paths: [],
      steps: [{ step: 1, title: 'Token lock', focus: ['n1'] }],
      notes: [],
    }),
    reviewShow: async (args) => {
      shown.push(args)
      return { ok: true }
    },
    reviewShowCode: async (args) => {
      shown.push(args)
      return { ok: true }
    },
    reviewCode: async (_id, node) => ({
      node,
      title: 'refreshToken',
      path: 'src/auth.ts',
      parts: [{ side: 'added', startLine: 10, endLine: 14, text: 'await lock.acquire()' }],
    }),
    reviewNote: async (args) => {
      notes.push(args)
      return { id: 'note-1' }
    },
    reviewPreview: async (args) => ({
      verdict: args.verdict,
      lines: ['Approve and merge PR #42 at 1234567890abcdef.'],
      confirm: confirmHex,
    }),
    reviewVerdict: async (args) => {
      verdicts.push(args)
      return { message: 'Approved and merged.' }
    },
  })

  const opened = await executeVoiceTool(seat, 'open_review', { review_id: 'pr:acme/app/42' }, undefined, { sessionState })
  assert.deepEqual(opened.navigate, { type: 'navigate', reviewId: 'pr:acme/app/42' })
  assert.equal(sessionState.activeReviewId, 'pr:acme/app/42')

  const stepped = await executeVoiceTool(seat, 'review_step', { node: 'n1', show_code: 'true' }, undefined, { sessionState })
  assert.equal(shown.length, 1)
  assert.ok((stepped.output.code as { title: string }).title === 'refreshToken')

  await executeVoiceTool(seat, 'review_comment', { text: 'Add timeout to lock', node: 'n1' }, undefined, { sessionState })
  assert.equal(notes.length, 1)

  // Executing before preview must fail.
  await assert.rejects(() =>
    executeVoiceTool(seat, 'review_verdict', { action: 'execute', verdict: 'approve-merge', confirmed_by_user: 'true' }, undefined, { sessionState }),
  )

  const previewed = await executeVoiceTool(seat, 'review_verdict', { action: 'preview', verdict: 'approve-merge', summary: 'Looks solid' }, undefined, { sessionState })
  assert.equal(previewed.output.previewed, true)

  // Executing without confirmed_by_user="true" must fail.
  await assert.rejects(() =>
    executeVoiceTool(seat, 'review_verdict', { action: 'execute', verdict: 'approve-merge' }, undefined, { sessionState }),
  )

  const executed = await executeVoiceTool(
    seat,
    'review_verdict',
    { action: 'execute', verdict: 'approve-merge', confirmed_by_user: 'true' },
    undefined,
    { sessionState },
  )
  assert.equal(executed.output.executed, true)
  assert.deepEqual(verdicts, [
    { id: 'pr:acme/app/42', verdict: 'approve-merge', summary: 'Looks solid', confirm: confirmHex, head: '1234567890abcdef' },
  ])
})

test('render_html opens raw HTML as an interactive browser page without forcing canvas navigation on split agents', async () => {
  const shown: Array<{ html: string; title?: string; owner?: string }> = []
  const seat = makeSeat({
    getCanvasState: (owner) => ({ open: owner === '7b01c9a1', kind: 'page' }),
    showHtml: (args) => {
      shown.push(args)
      return { open: true, kind: 'page', url: 'http://127.0.0.1:4321/canvas-page/abc', title: args.title ?? null }
    },
  })

  // When viewing a durable hobkin whose canvas is open, render_html targets that hobkin and emits no canvas navigation.
  const onAgent = await executeVoiceTool(
    seat,
    'render_html',
    { html: '<button>Play</button>', title: 'Tic-Tac-Toe' },
    { screen: 'agent', openAgent: 'hobkin:7b01c9a1' },
  )
  assert.equal(onAgent.output.interactive, true)
  assert.equal(onAgent.navigate, undefined)
  assert.equal(shown[0]!.owner, '7b01c9a1')

  // On main when canvas was closed, useCanvasPlace opens it automatically -> still no forced canvas navigation.
  const onMainFresh = await executeVoiceTool(
    seat,
    'render_html',
    { html: '<h1>Hello</h1>', title: 'Demo' },
    { screen: 'home', openAgent: null },
  )
  assert.equal(onMainFresh.navigate, undefined)
  assert.equal(shown[1]!.owner, 'main')
})

test('browser_control promotes un-interactive drawings, batches type+submit, and auto-reads before interacting', async () => {
  const promoted: string[] = []
  const actions: Array<{ action: unknown; owner?: string }> = []
  let readYet = false
  let canvasKind: 'drawing' | 'page' = 'drawing'

  const seat = makeSeat({
    getCanvasState: () => ({ open: true, kind: canvasKind }),
    promoteDrawing: (owner) => {
      promoted.push(owner ?? 'main')
      canvasKind = 'page'
      return { open: true, kind: 'page', url: 'http://127.0.0.1:4321/canvas-page/promoted' }
    },
    browserRun: async (action, owner) => {
      actions.push({ action, owner })
      if (action.do === 'read') {
        readYet = true
        return { ok: true, text: 'https://example.org "Demo" [viewport 1200x800 scroll 0,0/800]\ne1 textbox "Search"' }
      }
      if (!readYet) {
        return { ok: false, text: 'Read this canvas page before interacting with it.' }
      }
      return { ok: true, text: 'Typed and pressed Enter.' }
    },
  })

  const res = await executeVoiceTool(
    seat,
    'browser_control',
    { action: 'type', target: 'Search', text: 'hobkin', submit: 'true' },
    { screen: 'agent', openAgent: 'hobkin:7b01c9a1' },
  )
  assert.deepEqual(promoted, ['7b01c9a1'])
  assert.equal(res.output.ok, true)
  assert.equal(actions.length, 3) // initial batched attempt -> auto-read -> batched retry
  assert.equal(actions[0]!.owner, '7b01c9a1')
  assert.deepEqual(actions[2]!.action, { steps: [{ do: 'type', on: 'Search', text: 'hobkin' }, { do: 'press', key: 'Enter' }] })
})

test('Cancel aborts in-flight tool commands where talking over does not, suppresses stale audio, and unblocks new commands', async () => {
  const clientSocket = new FakeSocket()
  const providerSocket = new FakeSocket()
  let aborted = false
  const bridge = new VoiceBridge({
    seat: makeSeat({
      browserRun: (_action, _owner, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aborted = true
            reject(new Error('Aborted'))
          })
        }),
    }),
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaBridgeKey1234567890123' }, fileExists: () => false }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
  })

  bridge.handleConnection(clientSocket as unknown as WebSocket)
  clientSocket.emit('message', JSON.stringify({ type: 'start', voice: 'tars', context: { screen: 'home', openAgent: null } }), false)
  await new Promise((r) => setTimeout(r, 15))
  providerSocket.emit('open')
  providerSocket.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))

  // Start a slow browser tool call.
  providerSocket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        toolCall: { functionCalls: [{ id: 'slow-1', name: 'browser_control', args: { action: 'read' } }] },
      }),
    ),
  )
  await new Promise((r) => setTimeout(r, 10))

  // Talking over hobkin only quiets it.
  clientSocket.emit('message', JSON.stringify({ type: 'interrupt' }), false)
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(aborted, false)

  clientSocket.emit('message', JSON.stringify({ type: 'interrupt', cancel: true }), false)
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(aborted, true)

  // Trailing stale audio right after interrupt must be dropped, not forwarded to the UI.
  const sentBefore = clientSocket.sent.length
  providerSocket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from([1, 2, 3, 4]).toString('base64') } }] },
        },
      }),
    ),
  )
  assert.equal(clientSocket.sent.length, sentBefore)

  // Gemini Live receives a cancelled toolResponse immediately so the session stays unblocked for the overwriting command.
  const toolResp = providerSocket.sent
    .map((entry) => JSON.parse(String(entry)) as { toolResponse?: { functionResponses: Array<{ id: string; response: { cancelled?: boolean } }> } })
    .find((msg) => msg.toolResponse)
  assert.equal(toolResp?.toolResponse?.functionResponses[0]?.id, 'slow-1')
  assert.equal(toolResp?.toolResponse?.functionResponses[0]?.response.cancelled, true)
  bridge.close()
})

test('Review Conductor tracks live context switches, next/prev steps, and auto-targets comments to current step/node', async () => {
  const notes: unknown[] = []
  const sessionState: VoiceToolSessionState = {}
  const seat = makeSeat({
    reviewMap: async (id) => ({
      id,
      title: 'Add voice mode',
      summary: 'Adds live voice control.',
      head: 'abcdef1234567890',
      outdated: false,
      notices: [],
      nodes: [
        { id: 'n1', kind: 'code', title: 'bridge', path: 'host/src/voice/bridge.ts', summary: 'Bridges WS' },
        { id: 'n2', kind: 'code', title: 'tools', path: 'host/src/voice/tools.ts', summary: 'Runs tools' },
      ],
      wires: [],
      paths: [],
      steps: [
        { step: 1, title: 'Bridge', focus: ['n1'] },
        { step: 2, title: 'Tools', focus: ['n2'] },
      ],
      notes: [],
    }),
    reviewShow: async () => ({ ok: true }),
    reviewNote: async (args) => {
      notes.push(args)
      return { id: 'note-2' }
    },
  })

  // Without calling open_review first, user already has a review open in context -> step="next" loads step 1 cleanly.
  const step1 = await executeVoiceTool(seat, 'review_step', { step: 'next' }, { screen: 'review', openAgent: null, openReview: 'pr:acme/app/9' }, { sessionState })
  assert.equal(step1.output.step, 1)
  assert.equal(step1.output.stepTitle, 'Bridge')

  const step2 = await executeVoiceTool(seat, 'review_step', { step: 'next' }, { screen: 'review', openAgent: null, openReview: 'pr:acme/app/9' }, { sessionState })
  assert.equal(step2.output.step, 2)
  assert.equal(step2.output.stepTitle, 'Tools')

  // Comment without explicit step/node attaches automatically to current step 2 / node n2.
  await executeVoiceTool(seat, 'review_comment', { text: 'Handle timeout cleanly' }, { screen: 'review', openAgent: null, openReview: 'pr:acme/app/9' }, { sessionState })
  assert.deepEqual(notes, [{ id: 'pr:acme/app/9', intent: 'comment', text: 'Handle timeout cleanly', step: 2, node: 'n2' }])
})

test('VoiceBridge never interrupts active user speech or running commands with background agent news', async () => {
  const clientSocket = new FakeSocket()
  const providerSocket = new FakeSocket()
  let toolAborted = false
  let finishTool!: () => void

  const bridge = new VoiceBridge({
    updateFlushMs: 15,
    userQuietMs: 60,
    toolBargeInGraceMs: 25,
    seat: makeSeat({
      listHobkins: async () => [{ id: 'a1b2c3d4', title: 'Feature 2', state: 'working', turns: 1 }],
      readHobkin: async (id) => ({
        hobkin: { id, title: 'Feature 2', state: 'waiting', cwd: '/tmp/app', turns: 1, run: null },
        turns: [{ n: 1, status: 'completed', prompt: 'Investigate', answer: 'Done investigating.' }],
      }),
      browserRun: (_action, _owner, signal) =>
        new Promise((resolve, reject) => {
          signal?.addEventListener('abort', () => {
            toolAborted = true
            reject(new Error('Aborted'))
          })
          finishTool = () => resolve({ ok: true, text: 'Opened.' })
        }),
    }),
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaBridgeKey1234567890123' }, fileExists: () => false }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
  })

  bridge.handleConnection(clientSocket as unknown as WebSocket)
  clientSocket.emit('message', JSON.stringify({ type: 'start', voice: 'tars', context: { screen: 'home', openAgent: null } }), false)
  await new Promise((r) => setTimeout(r, 15))
  providerSocket.emit('open')
  providerSocket.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))

  // User starts talking (loud PCM frames).
  const speechPcm = Buffer.alloc(640 * 2)
  for (let i = 0; i < 640; i++) speechPcm.writeInt16LE(Math.round(Math.sin(i * 0.2) * 9000), i * 2)
  clientSocket.emit('message', speechPcm, true)

  // Background agent finishes while user is actively talking -> news MUST be held!
  bridge.observeHostState({
    hobkins: [
      { id: 'a1b2c3d4', title: 'Feature 2', state: 'waiting', turns: 1, last: { status: 'completed', said: 'Done investigating.', at: '2026-12-08T17:05:00Z' } },
    ],
  })
  await new Promise((r) => setTimeout(r, 45))
  const sentTexts = () =>
    providerSocket.sent
      .map((s) => JSON.parse(String(s)) as { clientContent?: { turns?: Array<{ parts?: Array<{ text?: string }> }> } })
      .filter((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('[LIVE AGENT UPDATE'))
  assert.equal(sentTexts().length, 0, 'background news must NOT fire while user is talking')

  // User command starts a tool, and trailing inputTranscription from that utterance arrives right after.
  providerSocket.emit('message', Buffer.from(JSON.stringify({ toolCall: { functionCalls: [{ id: 'c-cmd', name: 'browser_control', args: { action: 'read' } }] } })))
  await new Promise((r) => setTimeout(r, 5))
  providerSocket.emit('message', Buffer.from(JSON.stringify({ serverContent: { inputTranscription: { text: 'read page' } } })))
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(toolAborted, false, 'trailing ASR chunk must NOT falsely abort the command just triggered')
  assert.equal(sentTexts().length, 0, 'background news must NOT fire while user command runs')

  // Command finishes + assistant completes turn -> after quiet window, queued news delivers cleanly!
  finishTool()
  await new Promise((r) => setTimeout(r, 10))
  providerSocket.emit('message', Buffer.from(JSON.stringify({ serverContent: { turnComplete: true } })))
  await new Promise((r) => setTimeout(r, 90))
  assert.equal(sentTexts().length, 1, 'queued news delivers once user turn completes and room is quiet')
  bridge.close()
})

test('navigate_hobkin opens Action Items / contextual screens cleanly and closes windows, browsers, reviews, and voice mode', async () => {
  const closedOwners: string[] = []
  const seat = makeSeat({
    openScreen: (screen) => {
      if (screen === 'memory') throw new Error('The window has no screen named "memory".')
    },
    getCanvasState: (owner) => ({ open: owner === 'main', kind: 'page' }),
    closeCanvas: (owner) => closedOwners.push(owner ?? 'main'),
  })

  // Natural alias "Action Items" maps to "actions".
  for (const screen of ['reviews', 'Change Review', 'Ready for Review']) {
    const result = await executeVoiceTool(seat, 'navigate_hobkin', { screen })
    assert.deepEqual(result.navigate, { type: 'navigate', screen: 'reviews' })
  }
  const actionsRes = await executeVoiceTool(seat, 'navigate_hobkin', { screen: 'Action Items' })
  assert.deepEqual(actionsRes.navigate, { type: 'navigate', screen: 'actions' })

  // Contextual screens like "memory" succeed even when nudge.open rejects them.
  const memoryRes = await executeVoiceTool(seat, 'navigate_hobkin', { screen: 'memory' })
  assert.deepEqual(memoryRes.navigate, { type: 'navigate', screen: 'memory' })

  // Closing an open canvas/browser closes host canvas state AND navigates off canvas.
  const closeBrowser = await executeVoiceTool(seat, 'navigate_hobkin', { action: 'close' }, { screen: 'canvas', openAgent: null })
  assert.deepEqual(closedOwners, ['main'])
  assert.deepEqual(closeBrowser.navigate, { type: 'navigate', action: 'close-canvas' })

  // Closing an open review emits close-review.
  const closeReview = await executeVoiceTool(seat, 'navigate_hobkin', { action: 'close' }, { screen: 'review', openAgent: null, openReview: 'pr:acme/app/1' })
  assert.deepEqual(closeReview.navigate, { type: 'navigate', action: 'close-review' })

  // Closing voice mode emits close-voice.
  const closeVoice = await executeVoiceTool(seat, 'navigate_hobkin', { action: 'close_voice' })
  assert.deepEqual(closeVoice.navigate, { type: 'navigate', action: 'close-voice' })
})

test('open_url falls back to system browser when Canvas browser throws or external browser is requested', async () => {
  const openedExternal: string[] = []
  const seat = makeSeat({
    browserRun: async () => {
      throw new Error('Browser unavailable')
    },
    openExternalUrl: (url) => openedExternal.push(url),
  })

  const fallback = await executeVoiceTool(seat, 'open_url', { url: 'github.com' })
  assert.equal(fallback.output.ok, true)
  assert.equal(fallback.output.openedIn, 'system_browser')

  const explicitExternal = await executeVoiceTool(seat, 'open_url', { url: 'google.com', in_system_browser: 'true' })
  assert.equal(explicitExternal.output.openedIn, 'system_browser')
  assert.deepEqual(openedExternal, ['https://github.com/', 'https://google.com/'])
})

test('list_reviews and open_review surface "waiting its turn" queue state and live preparation progress', async () => {
  let prepareCalls = 0
  const seat = makeSeat({
    listReviews: async () => ({
      reviews: [
        {
          id: 'change:hobkin-app:voice',
          kind: 'change',
          title: 'Voice mode',
          project: 'hobkin-app',
          head: 'abcdef1234',
          state: 'idle',
          phase: 'queued',
          error: null,
          waiting: true,
          turn: { ahead: 2, why: 'Waits its turn: 2 ahead in hobkin-app.' },
          updatedAt: '2026-12-08T17:30:00Z',
        },
      ],
    }),
    reviewStatus: async (id) => ({
      id,
      state: 'preparing',
      phase: 'queued',
      head: 'abcdef1234',
      stale: false,
      preparedAt: null,
      error: null,
      storyBy: null,
      turn: { ahead: 2, why: 'Waits its turn: 2 ahead in hobkin-app.' },
    }),
    reviewMap: async () => {
      throw new Error('Review is not ready yet.')
    },
    prepareReview: async (id) => {
      prepareCalls += 1
      return { id, state: 'preparing', phase: 'queued', head: null, stale: false, preparedAt: null, error: null, storyBy: null }
    },
  })

  const listed = await executeVoiceTool(seat, 'list_reviews', {})
  const first = (listed.output.reviews as Array<{ queueStatus: string; waitingItsTurn: boolean; ahead?: number; queueReason?: string }>)[0]!
  assert.equal(first.queueStatus, 'waiting_its_turn')
  assert.equal(first.waitingItsTurn, true)
  assert.equal(first.ahead, 2)
  assert.match(first.queueReason ?? '', /2 ahead/)

  const opened = await executeVoiceTool(seat, 'open_review', { review_id: 'change:hobkin-app:voice' })
  assert.equal(opened.output.ok, true)
  assert.equal(opened.output.ready, false)
  assert.equal(opened.output.waitingItsTurn, true)
  assert.equal(opened.output.ahead, 2)
  assert.equal(prepareCalls, 0, 'must not blindly re-trigger prepare when already waiting its turn')
})

test('review_step emits instant reviewCursor without waiting on slow reviewShow and returns rich cached step intel', async () => {
  let statusCalls = 0
  let showFinished = false
  const emitted: Array<Record<string, unknown>> = []
  const sessionState: VoiceToolSessionState = {}

  const openedReview = {
    review: {
      version: 1 as const,
      id: 'pr:acme/app/77',
      snapshot: 'snap-77',
      spec: null,
      summary: 'Fixes token expiry check under clock skew.',
      notices: [],
      change: {
        project: 'acme/app',
        item: '77',
        title: 'Fix JWT expiry skew',
        branch: 'fix/jwt-skew',
        base: 'aaaaaaa1111111',
        head: 'bbbbbbb2222222',
        additions: 18,
        deletions: 4,
        files: 2,
      },
      files: [{ id: 'f1', path: 'src/auth.ts', status: 'modified' as const, binary: false, additions: 18, deletions: 4, summarized: false }],
      nodes: [
        {
          id: 'n1',
          kind: 'code' as const,
          title: 'validateToken',
          subtitle: 'src/auth.ts',
          change: 'modified' as const,
          stats: { additions: 12, deletions: 3 },
          summary: 'Checks exp claim with 5s skew tolerance.',
          io: { in: 'jwt string', out: 'Claims | null' },
          level: 'high' as const,
          unit: 'u1',
          lifecycle: { role: 'changed' as const, hops: 1, origin: { kind: 'route', label: 'POST /session', exact: true, chain: ['c1'] } },
          anchors: [{ fileId: 'f1', side: 'added' as const, startLine: 10, endLine: 24, hash: 'h1' }],
          position: { x: 0, y: 0 },
        },
        {
          id: 't1',
          kind: 'test' as const,
          title: 'rejects expired token',
          subtitle: 'test/auth.test.ts',
          change: 'added' as const,
          status: 'proves-change' as const,
          summary: 'Verifies expiry boundary.',
          covers: ['n1'],
          anchors: [],
          position: { x: -200, y: 0 },
        },
      ],
      edges: [{ id: 'e1', from: 't1', to: 'n1', kind: 'exercises' as const, certainty: 'host' as const }],
      story: [
        { id: 's-open', kind: 'outcome' as const, title: 'Overview', text: 'Tightens JWT clock skew handling.', focus: [], criteria: [] },
        { id: 's-1', kind: 'walk' as const, title: 'Validate token expiry', text: 'Enforces strict 5-second clock skew limit on JWT exp.', focus: ['n1'], criteria: [], level: 'high' as const, unit: 'u1' },
        { id: 's-close', kind: 'closing' as const, title: 'Ready to decide', text: 'Confirm edge case tests before merge.', focus: [], criteria: [] },
      ],
    },
    notes: {
      entries: [
        {
          op: 'put' as const,
          note: {
            id: 'note-existing',
            step: 's-1',
            target: { kind: 'node' as const, node: 'n1' },
            intent: 'comment' as const,
            text: 'Check negative skew too.',
            author: 'user' as const,
            at: 1_000,
          },
        },
      ],
      draft: null,
    },
    status: {
      id: 'pr:acme/app/77',
      state: 'ready' as const,
      phase: null,
      head: 'bbbbbbb2222222',
      stale: false,
      preparedAt: '2026-12-08T17:00:00Z',
      error: null,
      storyBy: 'agent' as const,
    },
    assessment: {
      head: 'bbbbbbb2222222',
      summary: {
        level: 'high' as const,
        critical: true,
        needsYou: 1,
        worthALook: 0,
        safe: 0,
        storyBy: 'model' as const,
        at: '2026-12-08T17:00:00Z',
        deploy: 'risky' as const,
        why: 'Expired tokens can still pass when skew is negative.',
      },
      story: '',
      units: {
        schema: 'review-units/1' as const,
        map: 'node-level' as const,
        attention: { units: 1, reading_minutes: 2 },
        units: [
          {
            id: 'u1',
            title: 'Reject expired JWTs past 5s skew',
            level: 'high' as const,
            critical: true,
            nodes: ['n1'],
            grouping: 'single' as const,
            story_order: 1,
            where: 'Session authentication entry point',
            what: 'Adds a 5-second skew allowance around exp comparison.',
            code: [{ path: 'src/auth.ts', lines: [14, 18] as [number, number], why: 'changed comparison', diff: '+ if (now > exp + 5) return null' }],
            facts: {
              effect: { value: 'behaviour' as const, evidence: 'changes token rejection threshold' },
              proof: { value: 'isolated' as const, evidence: 'auth unit test covers positive skew only' },
              exposure: { value: 'everyone' as const, evidence: 'POST /session runs for all sign-ins' },
              undo: { value: 'rollback' as const, evidence: 'stateless check' },
            },
            why_level: ['Floor rule 2: Negative clock skew still accepts stale tokens.'],
            would_change: [],
            watch: { signals: [{ kind: 'metric' as const, name: 'auth.rejections', at: 'src/auth.ts:15' }], gaps: ['No alert on skew spikes'], undo: 'Revert deploy' },
            questions: [{ text: 'Should negative skew also be rejected?', why: 'Prevents replay' }],
            reading_minutes: 1,
          },
        ],
      },
      triage: null,
      blind: null,
      progress: null,
      nodes: [],
    },
  }

  const seat = makeSeat({
    reviewStatus: async (id) => {
      statusCalls += 1
      return { id, state: 'ready', phase: null, head: 'bbbbbbb2222222', stale: false, preparedAt: null, error: null, storyBy: null }
    },
    reviewGet: async () => openedReview,
    reviewCode: async (_id, node) => ({
      node,
      title: 'validateToken',
      path: 'src/auth.ts',
      parts: [{ side: 'added', startLine: 14, endLine: 18, text: '14 if (now > exp + 5) return null' }],
    }),
    reviewShow: async () => {
      // Simulate slow host persistence; direct reviewCursor push must NOT wait on this.
      await new Promise((resolve) => setTimeout(resolve, 120))
      showFinished = true
      return { ok: true }
    },
  })

  // Opening a ready review uses instant reviewGet cache without triggering slow reviewStatus.
  const opened = await executeVoiceTool(seat, 'open_review', { review_id: 'pr:acme/app/77' }, undefined, { sessionState })
  assert.equal(opened.output.ready, true)
  assert.equal(statusCalls, 0, 'ready open_review must skip slow review.status network check')

  // Moving to next step emits reviewCursor immediately and returns complete step intel in <50ms (before 120ms reviewShow finishes).
  const startedAt = Date.now()
  const stepped = await executeVoiceTool(
    seat,
    'review_step',
    { step: 'next' },
    {
      screen: 'review',
      openAgent: null,
      openReview: 'pr:acme/app/77',
      reviewState: { step: 1, totalSteps: 3, stepId: 's-open', stepOrder: ['s-open', 's-1', 's-close'], nodeId: null, codeNode: null },
    },
    {
      sessionState,
      emitEvent: (ev) => emitted.push(ev as unknown as Record<string, unknown>),
    },
  )
  const elapsedMs = Date.now() - startedAt
  assert.equal(showFinished, false, 'must not block tool response on slow reviewShow when direct reviewCursor was pushed')
  assert.ok(elapsedMs < 80, `expected <80ms cached step move, got ${elapsedMs}ms`)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0]?.type, 'reviewCursor')
  assert.equal(emitted[0]?.delta, 1)
  assert.equal(emitted[0]?.step, 2)
  assert.equal(emitted[0]?.stepId, 's-1')

  // Verify rich step intel is fed directly in ONE response.
  assert.equal(stepped.output.step, 2)
  assert.equal(stepped.output.stepTitle, 'Validate token expiry')
  assert.match(String(stepped.output.storyText ?? ''), /5-second clock skew/)
  const unit = stepped.output.unit as { level: string; critical: boolean; catch: string; proof: string; questions: string[]; diffExcerpts: unknown[] }
  assert.equal(unit.level, 'high')
  assert.equal(unit.critical, true)
  assert.match(unit.catch, /Negative clock skew/)
  assert.match(unit.proof, /isolated/)
  assert.equal(unit.questions.length, 1)
  assert.equal(unit.diffExcerpts.length, 1)
  const focusNodes = stepped.output.focusNodes as Array<{ id: string; runsFrom?: string }>
  assert.equal(focusNodes[0]?.id, 'n1')
  assert.match(focusNodes[0]?.runsFrom ?? '', /POST \/session/)
  const tests = stepped.output.tests as Array<{ title: string; status?: string }>
  assert.equal(tests[0]?.title, 'rejects expired token')
  assert.equal(tests[0]?.status, 'proves-change')
  const notes = stepped.output.notes as Array<{ text: string }>
  assert.equal(notes[0]?.text, 'Check negative skew too.')
  const nextStep = stepped.output.nextStep as { step: number; title: string }
  assert.equal(nextStep.step, 3)
  assert.equal(nextStep.title, 'Ready to decide')

  // Fuzzy node match + show_code="false" + whole_graph="true" work in one call.
  emitted.length = 0
  const byName = await executeVoiceTool(seat, 'review_step', { node: 'validateToken', show_code: 'true' }, undefined, {
    sessionState,
    emitEvent: (ev) => emitted.push(ev as unknown as Record<string, unknown>),
  })
  assert.equal(emitted[0]?.node, 'n1')
  assert.equal(emitted[0]?.showCode, true)
  assert.equal((byName.output.code as { node: string }).node, 'n1')

  // Reopening the same id must refresh notes and steps even with an unchanged Git head.
  const oldCode = sessionState.reviewCache!.codeByNode
  openedReview.review.snapshot = 'revised'
  openedReview.review.story[1]!.title = 'Revised second step'
  openedReview.notes.entries.length = 0
  const revised = await executeVoiceTool(seat, 'open_review', { review_id: openedReview.review.id }, undefined, { sessionState })
  assert.deepEqual(revised.output.notes, [])
  assert.deepEqual((revised.output.steps as Array<{ id: string; title: string }>).map(({ id, title }) => [id, title])[1], ['s-1', 'Revised second step'])
  assert.notEqual(sessionState.reviewCache!.codeByNode, oldCode)
  const revisedCode = sessionState.reviewCache!.codeByNode
  openedReview.review.change.head = 'new-head'
  await executeVoiceTool(seat, 'open_review', { review_id: openedReview.review.id }, undefined, { sessionState })
  assert.notEqual(sessionState.reviewCache!.codeByNode, revisedCode)
})

test('VoiceBridge silently feeds step intel on manual keyboard moves and pushes reviewCursor live over /voice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-voice-review-sync-'))
  try {
    const clientFrames: Array<Record<string, unknown>> = []
    const liveFrames: Array<Record<string, unknown>> = []
    let liveSocket!: FakeSocket

    const seat = makeSeat({
      reviewMap: async (id) => ({
        id,
        title: 'Fast review bridge',
        summary: 'Moves steps immediately.',
        head: 'abc1234',
        outdated: false,
        notices: [],
        nodes: [
          { id: 'n1', kind: 'code', title: 'stepOne', path: 'a.ts', summary: 'First step code' },
          { id: 'n2', kind: 'code', title: 'stepTwo', path: 'b.ts', summary: 'Second step code', warning: 'Null pointer risk' },
        ],
        wires: [],
        paths: [],
        steps: [
          { step: 1, title: 'Step One', focus: ['n1'] },
          { step: 2, title: 'Step Two', focus: ['n2'] },
        ],
        notes: [],
      }),
      reviewCode: async (_id, node) => ({
        node,
        title: node === 'n2' ? 'stepTwo' : 'stepOne',
        path: node === 'n2' ? 'b.ts' : 'a.ts',
        parts: [{ side: 'added', startLine: 1, endLine: 3, text: `1 export function ${node}() {}` }],
      }),
      reviewShow: async () => ({ ok: true }),
    })

    const bridge = new VoiceBridge({
      seat,
      keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaTestReviewSyncKey' } }),
      reviewContextDebounceMs: 15,
      createLiveClient: (options) =>
        new GeminiLiveClient({
          ...options,
          createSocket: () => {
            liveSocket = new FakeSocket()
            const origSend = liveSocket.send.bind(liveSocket)
            liveSocket.send = (data: string) => {
              origSend(data)
              liveFrames.push(JSON.parse(data) as Record<string, unknown>)
            }
            queueMicrotask(() => {
              liveSocket.emit('open')
              liveSocket.emit('message', JSON.stringify({ setupComplete: {} }))
            })
            return liveSocket
          },
        }),
    })

    const client = new FakeSocket()
    client.send = (data: string | Buffer) => {
      if (typeof data === 'string') clientFrames.push(JSON.parse(data) as Record<string, unknown>)
    }
    bridge.handleConnection(client as unknown as import('ws').WebSocket)
    client.emit(
      'message',
      JSON.stringify({
        type: 'start',
        context: {
          screen: 'review',
          openAgent: null,
          openReview: 'pr:acme/app/5',
          reviewState: { step: 1, totalSteps: 2, stepId: 's1', nodeId: 'n1', codeNode: null },
        },
      }),
      false,
    )
    await new Promise((r) => setTimeout(r, 40))

    // Initial open review silently feeds Step 1 intel with turnComplete: false (never triggers unprompted speech).
    const initialContextNote = liveFrames.find(
      (f) => (f.clientContent as { turnComplete?: boolean } | undefined)?.turnComplete === false,
    )
    assert.ok(initialContextNote, 'expected initial silent step intel on setupComplete')
    const initialText = ((initialContextNote.clientContent as { turns: Array<{ parts: Array<{ text: string }> }> }).turns[0]?.parts[0]?.text) ?? ''
    assert.match(initialText, /Step 1 of 2/)
    assert.match(initialText, /stepOne/)

    // User manually presses Right Arrow in Review UI -> sends context with step 2 -> debounced silent intel arrives.
    const beforeCount = liveFrames.length
    client.emit(
      'message',
      JSON.stringify({
        type: 'context',
        context: {
          screen: 'review',
          openAgent: null,
          openReview: 'pr:acme/app/5',
          reviewState: { step: 2, totalSteps: 2, stepId: 's2', nodeId: 'n2', codeNode: null },
        },
      }),
      false,
    )
    await new Promise((r) => setTimeout(r, 60))
    const step2Note = liveFrames
      .slice(beforeCount)
      .find((f) => (f.clientContent as { turnComplete?: boolean } | undefined)?.turnComplete === false)
    assert.ok(step2Note, 'manual keyboard step change should silently feed step 2 intel')
    const step2Text = ((step2Note.clientContent as { turns: Array<{ parts: Array<{ text: string }> }> }).turns[0]?.parts[0]?.text) ?? ''
    assert.match(step2Text, /Step 2 of 2/)
    assert.match(step2Text, /Null pointer risk/)
    assert.match(step2Text, /export function n2/)

    // Voice triggers review_step("prev") -> host pushes reviewCursor directly over /voice immediately!
    liveSocket.emit('message', JSON.stringify({ toolCall: { functionCalls: [{ id: 'c-step', name: 'review_step', args: { step: 'prev' } }] } }))
    await new Promise((r) => setTimeout(r, 40))

    const cursorEvent = clientFrames.find((f) => f.type === 'reviewCursor')
    assert.ok(cursorEvent, 'expected direct reviewCursor event over /voice')
    assert.equal(cursorEvent.reviewId, 'pr:acme/app/5')
    assert.equal(cursorEvent.delta, -1)
    assert.equal(cursorEvent.step, 1)

    bridge.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('VoiceBridge never disrupts voice mode with short routines, background runs, dream hobkins, or pre-existing finished hobkins', async () => {
  const clientSocket = new FakeSocket()
  const providerSocket = new FakeSocket()
  const bridge = new VoiceBridge({
    updateFlushMs: 15,
    userQuietMs: 20,
    seat: makeSeat({
      listHobkins: async () => [],
      listRuns: () => [{ id: 'routine-run-1', title: 'Email follow-ups', status: 'running', kind: 'background' }],
    }),
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaTestNoRoutineNoise' } }),
    createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
  })

  bridge.handleConnection(clientSocket as unknown as import('ws').WebSocket)
  clientSocket.emit('message', JSON.stringify({ type: 'start', voice: 'tars', context: { screen: 'home', openAgent: null } }), false)
  await new Promise((r) => setTimeout(r, 15))
  providerSocket.emit('open')
  providerSocket.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))

  // Short routine starts and finishes, pre-existing routine finishes, dream hobkin finishes, and old pre-session hobkin appears.
  bridge.observeHostState({
    runs: [
      { id: 'routine-run-1', title: 'Email follow-ups', state: 'completed', kind: 'background', scheduleId: 'email-follow-ups' },
      { id: 'short-poll-2', title: 'Home Assistant health', state: 'running', kind: 'background', scheduleId: 'home-assistant-health' },
      { id: 'hobkin:a1b2c3d4:1', title: 'Feature 1', state: 'running', kind: 'background', scheduleId: 'hobkin.a1b2c3d4' },
    ],
    hobkins: [
      { id: 'd0000001', title: 'Dream cycle', origin: 'dream', state: 'working', turns: 1 },
      { id: 'old00001', title: 'Old pre-session agent', state: 'waiting', turns: 3, last: { status: 'completed', said: 'Old result', at: '2020-01-01T00:00:00Z' } },
    ],
  })
  bridge.observeHostState({
    runs: [
      { id: 'short-poll-2', title: 'Home Assistant health', state: 'completed', kind: 'background', scheduleId: 'home-assistant-health' },
      { id: 'hobkin:a1b2c3d4:1', title: 'Feature 1', state: 'completed', kind: 'background', scheduleId: 'hobkin.a1b2c3d4' },
    ],
    hobkins: [
      { id: 'd0000001', title: 'Dream cycle', origin: 'dream', state: 'waiting', turns: 1, last: { status: 'completed', said: 'Dream done', at: new Date().toISOString() } },
    ],
  })
  await new Promise((r) => setTimeout(r, 60))

  const proactiveMessages = providerSocket.sent
    .map((raw) => JSON.parse(String(raw)) as { clientContent?: { turns?: Array<{ parts?: Array<{ text?: string }> }> } })
    .filter((msg) => msg.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('[LIVE AGENT UPDATE'))

  assert.equal(proactiveMessages.length, 0, 'routines, background runs, dream hobkins, and old finished hobkins must never interrupt voice mode')
  bridge.close()
})
