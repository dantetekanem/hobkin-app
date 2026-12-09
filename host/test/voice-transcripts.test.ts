import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { checkArguments } from '#shared/commands/registry.ts'
import { VOICE_MODEL_DEFAULT, VOICE_NAME_DEFAULT, type VoiceHostEvent, type VoiceTranscriptDetail, type VoiceTranscriptList } from '#shared/protocol/voice.ts'
import { homeContents } from '../src/backup.ts'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import { GeminiLiveClient, type GeminiLiveSocketLike } from '../src/voice/gemini-live.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'
import { VoiceTranscriptStore } from '../src/voice/transcripts.ts'
import { Client, hostFor, temporaryDirectory } from './support.ts'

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

function makeSeat(root: string, overrides: Partial<VoiceHostSeat> = {}): VoiceHostSeat {
  return {
    dataRoot: () => root,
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
    listMemories: async () => [],
    recentChat: () => [],
    openScreen: () => {},
    home: '/Users/tester',
    ...overrides,
  }
}

test('VoiceTranscriptStore writes owner-only JSONL, coalesces utterances, redacts secrets, bounds output, and prunes old sessions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-voice-transcripts-'))
  try {
    let clock = Date.parse('2026-12-09T16:00:00.000Z')
    const store = new VoiceTranscriptStore(dir, { maxSessions: 2, now: () => clock })

    const secret = 'AIzaSuperSecretVoiceKey1234567890'
    const session = store.openSession({
      model: VOICE_MODEL_DEFAULT,
      voice: VOICE_NAME_DEFAULT,
      thinking: 'medium',
      hasPersonality: true,
      personalityChars: 42,
      nativeBrowser: true,
      toolCount: 12,
      context: { screen: 'home', openAgent: null },
    })
    session.setSecret(secret)

    clock += 120
    session.recordReady({ setupMs: 120, keySource: 'env', toolCount: 12 })

    clock += 80
    session.recordTranscriptChunk('user', 'Check ')
    clock += 40
    session.recordTranscriptChunk('user', 'my agents ')
    clock += 40
    session.recordTranscriptChunk('user', `with key ${secret}`)

    clock += 50
    session.recordToolCall('t1', 'list_agents', { query: `wss://host?key=${secret}` })
    clock += 150
    session.recordToolResult({
      id: 't1',
      name: 'list_agents',
      status: 'done',
      durationMs: 150,
      summary: 'Listed 1 agent',
      output: `${'x'.repeat(9_000)} ${secret}`,
    })

    clock += 60
    session.recordTranscriptChunk('assistant', 'You have ')
    clock += 30
    session.recordTranscriptChunk('assistant', 'one agent.')
    clock += 20
    session.recordTurnComplete()

    clock += 100
    session.recordTranscriptChunk('assistant', 'Dropped barge-in reply', { suppressed: true })
    clock += 20
    session.recordInterrupt('barge_in', true, 0)

    clock += 50
    session.recordError({ code: 'provider', message: `Failed with ${secret}`, phase: 'error' })

    clock += 100
    session.end('Stopped by user')

    // Permissions check on POSIX
    assert.equal(statSync(store.directory).mode & 0o777, 0o700)
    assert.equal(statSync(session.file).mode & 0o777, 0o600)

    // Raw file must never contain the secret
    const raw = readFileSync(session.file, 'utf8')
    assert.ok(!raw.includes(secret))
    assert.ok(!raw.includes('AIzaSuperSecret'))

    const detail = store.read(session.id)
    assert.ok(detail)
    assert.equal(detail.summary.id, session.id)
    assert.equal(detail.summary.voice, VOICE_NAME_DEFAULT)
    assert.equal(detail.summary.endReason, 'Stopped by user')
    assert.equal(detail.summary.counts.userUtterances, 1)
    assert.equal(detail.summary.counts.assistantUtterances, 1)
    assert.equal(detail.summary.counts.suppressedUtterances, 1)
    assert.equal(detail.summary.counts.toolCalls, 1)
    assert.equal(detail.summary.counts.interrupts, 1)
    assert.equal(detail.summary.counts.errors, 1)
    assert.equal(detail.summary.firstUserText, 'Check my agents with key [redacted]')
    assert.equal(detail.summary.lastError, 'Failed with [redacted]')

    // Verify chronological coalescing and truncation
    const types = detail.events.map((e) => e.type)
    assert.deepEqual(types, [
      'session_start',
      'session_ready',
      'transcript', // user (flushed before tool_call)
      'tool_call',
      'tool_result',
      'transcript', // assistant (flushed on turn_complete)
      'turn_complete',
      'transcript', // suppressed assistant (flushed on interrupt)
      'interrupt',
      'error',
      'session_end',
    ])

    const userEvent = detail.events[2]!
    assert.equal(userEvent.type, 'transcript')
    assert.equal(userEvent.role, 'user')
    assert.equal(userEvent.chunks, 3)
    assert.equal(userEvent.text, 'Check my agents with key [redacted]')

    const toolResult = detail.events[4]!
    assert.equal(toolResult.type, 'tool_result')
    assert.equal(typeof toolResult.output, 'string')
    assert.ok((toolResult.output as string).includes('[truncated '))

    const suppressedEvent = detail.events[7]!
    assert.equal(suppressedEvent.type, 'transcript')
    assert.equal(suppressedEvent.suppressed, true)
    assert.equal(suppressedEvent.interrupted, true)

    // Path traversal rejected
    assert.equal(store.read('../voice.json'), null)
    assert.equal(store.read('does-not-exist'), null)

    // Opening 2 more sessions prunes the oldest (maxSessions = 2)
    clock += 1_000
    const s2 = store.openSession({
      model: VOICE_MODEL_DEFAULT,
      voice: 'jarvis',
      thinking: 'low',
      hasPersonality: false,
      personalityChars: 0,
    })
    s2.recordTranscriptChunk('user', 'Second call')
    s2.end('Done')

    clock += 1_000
    const s3 = store.openSession({
      model: VOICE_MODEL_DEFAULT,
      voice: 'friday',
      thinking: 'high',
      hasPersonality: false,
      personalityChars: 0,
    })
    s3.recordTranscriptChunk('user', 'Third call')
    // Simulate crash: no s3.end(), plus a truncated trailing line on disk
    s3.flushTranscript()
    appendFileSync(s3.file, '{"seq":99,"broken":')

    const files = readdirSync(store.directory).filter((f) => f.endsWith('.jsonl'))
    assert.equal(files.length, 2)

    const listed = store.list()
    assert.equal(listed.sessions.length, 2)
    assert.equal(listed.sessions[0]!.id, s3.id)
    assert.equal(listed.sessions[0]!.endedAt, null)
    assert.equal(listed.sessions[0]!.firstUserText, 'Third call')
    assert.equal(listed.sessions[1]!.id, s2.id)

    // read() without id returns latest session cleanly despite truncated line
    const latest = store.read()
    assert.ok(latest)
    assert.equal(latest.summary.id, s3.id)
    assert.equal(latest.events.at(-1)?.type, 'transcript')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('VoiceBridge tracks full session transcripts, tools, interrupts, suppressed output, and errors for bug analysis', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-voice-bridge-transcript-'))
  try {
    const store = new VoiceTranscriptStore(dir)
    const clientSocket = new FakeSocket()
    const providerSocket = new FakeSocket()

    const bridge = new VoiceBridge({
      seat: makeSeat(dir),
      keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'AIzaBridgeSecretKey1234567890' }, fileExists: () => false }),
      transcripts: store,
      createLiveClient: (opts) => new GeminiLiveClient({ ...opts, createSocket: () => providerSocket }),
    })

    bridge.handleConnection(clientSocket as unknown as WebSocket)
    clientSocket.emit(
      'message',
      JSON.stringify({ type: 'start', voice: 'alfred', thinking: 'high', context: { screen: 'home', openAgent: null } }),
      false,
    )
    await new Promise((r) => setTimeout(r, 20))

    providerSocket.emit('open')
    providerSocket.emit('message', Buffer.from(JSON.stringify({ setupComplete: {} })))

    const readyEvent = clientSocket.sent
      .filter((item): item is string => typeof item === 'string')
      .map((item) => JSON.parse(item) as VoiceHostEvent)
      .find((event) => event.type === 'ready')
    assert.ok(readyEvent && readyEvent.type === 'ready')
    assert.ok(readyEvent.sessionId, 'ready event includes sessionId for correlation')

    // User speaks, model calls list_agents, then replies and finishes turn
    providerSocket.emit(
      'message',
      Buffer.from(JSON.stringify({ serverContent: { inputTranscription: { text: 'List my ' } } })),
    )
    providerSocket.emit(
      'message',
      Buffer.from(JSON.stringify({ serverContent: { inputTranscription: { text: 'agents please' } } })),
    )
    providerSocket.emit(
      'message',
      Buffer.from(JSON.stringify({ toolCall: { functionCalls: [{ id: 'tc-1', name: 'list_agents', args: {} }] } })),
    )
    await new Promise((r) => setTimeout(r, 20))

    providerSocket.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          serverContent: {
            outputTranscription: { text: 'You have one agent, Fix billing.' },
            turnComplete: true,
          },
        }),
      ),
    )

    // Client interrupts, then stale assistant audio/transcript arrives during suppression window
    clientSocket.emit('message', JSON.stringify({ type: 'interrupt' }), false)
    providerSocket.emit(
      'message',
      Buffer.from(JSON.stringify({ serverContent: { outputTranscription: { text: 'Stale tail chunk' } } })),
    )

    // Client pauses, sends text input, updates context, and stops
    clientSocket.emit('message', JSON.stringify({ type: 'pause', paused: true }), false)
    clientSocket.emit('message', JSON.stringify({ type: 'text', text: 'Check reports' }), false)
    clientSocket.emit('message', JSON.stringify({ type: 'context', context: { screen: 'reports', openAgent: null } }), false)
    clientSocket.emit('message', JSON.stringify({ type: 'stop' }), false)

    const detail = store.read(readyEvent.sessionId)
    assert.ok(detail)
    assert.equal(detail.summary.voice, 'alfred')
    assert.equal(detail.summary.thinking, 'high')
    assert.equal(detail.summary.endReason, 'Stopped by user')
    assert.equal(detail.summary.counts.userUtterances, 1)
    assert.equal(detail.summary.counts.assistantUtterances, 1)
    assert.equal(detail.summary.counts.suppressedUtterances, 1)
    assert.equal(detail.summary.counts.toolCalls, 1)
    assert.equal(detail.summary.counts.interrupts, 1)

    const transcripts = detail.events.filter((e) => e.type === 'transcript')
    assert.equal(transcripts.length, 3)
    assert.equal(transcripts[0]!.role, 'user')
    assert.equal(transcripts[0]!.text, 'List my agents please')
    assert.equal(transcripts[1]!.role, 'assistant')
    assert.equal(transcripts[1]!.text, 'You have one agent, Fix billing.')
    assert.equal(transcripts[2]!.role, 'assistant')
    assert.equal(transcripts[2]!.suppressed, true)
    assert.equal(transcripts[2]!.text, 'Stale tail chunk')

    const toolResult = detail.events.find((e) => e.type === 'tool_result')
    assert.ok(toolResult && toolResult.type === 'tool_result')
    assert.equal(toolResult.name, 'list_agents')
    assert.equal(toolResult.status, 'done')
    assert.ok(JSON.stringify(toolResult.output).includes('Fix billing'))

    assert.ok(detail.events.some((e) => e.type === 'pause' && e.paused === true))
    assert.ok(detail.events.some((e) => e.type === 'text_input' && e.text === 'Check reports'))
    assert.ok(detail.events.some((e) => e.type === 'context_change' && e.context.screen === 'reports'))
    assert.ok(detail.events.some((e) => e.type === 'interrupt' && e.source === 'client'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('VoiceBridge records startup key failures and restarts into a fresh transcript session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-voice-bridge-errors-'))
  try {
    const store = new VoiceTranscriptStore(dir)
    const clientSocket = new FakeSocket()

    const bridge = new VoiceBridge({
      seat: makeSeat(dir),
      keys: new GeminiKeyStore({ env: {}, fileExists: () => false }),
      transcripts: store,
    })

    bridge.handleConnection(clientSocket as unknown as WebSocket)
    clientSocket.emit('message', JSON.stringify({ type: 'start' }), false)
    await new Promise((r) => setTimeout(r, 20))

    // Restarting closes the first transcript and opens a second one
    clientSocket.emit('message', JSON.stringify({ type: 'start', voice: 'jarvis' }), false)
    await new Promise((r) => setTimeout(r, 20))
    clientSocket.emit('message', JSON.stringify({ type: 'stop' }), false)

    const listed = store.list()
    assert.equal(listed.sessions.length, 2)
    assert.equal(listed.sessions[0]!.counts.errors, 1)
    assert.equal(listed.sessions[0]!.endReason, 'Stopped by user')
    assert.equal(listed.sessions[1]!.counts.errors, 1)
    assert.equal(listed.sessions[1]!.endReason, 'Restarted session')
    assert.ok(listed.sessions[0]!.lastError?.includes('No Gemini API key found'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('voice.transcripts and voice.transcript validate arguments strictly', () => {
  assert.equal(checkArguments('voice.transcripts', {}).ok, true)
  assert.equal(checkArguments('voice.transcripts', { limit: 25 }).ok, true)
  assert.equal(checkArguments('voice.transcripts', { limit: 0 }).ok, false)
  assert.equal(checkArguments('voice.transcripts', { limit: 500 }).ok, false)

  assert.equal(checkArguments('voice.transcript', {}).ok, true)
  assert.equal(checkArguments('voice.transcript', { id: '2026-12-09T16-00-00-000Z_deadbeef' }).ok, true)
  assert.equal(checkArguments('voice.transcript', { id: '../voice.json' }).ok, false)
  assert.equal(checkArguments('voice.transcript', { id: 'a/b' }).ok, false)
})

test('client/voice-transcripts is excluded from backups cleanly and readable through host commands', async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  const store = new VoiceTranscriptStore(root)
  const session = store.openSession({
    model: VOICE_MODEL_DEFAULT,
    voice: VOICE_NAME_DEFAULT,
    thinking: 'medium',
    hasPersonality: false,
    personalityChars: 0,
  })
  session.recordTranscriptChunk('user', 'Why did review step fail?')
  session.recordError({ code: 'provider', message: 'Upstream timeout', phase: 'error' })
  session.end('Closed')

  const { records, strays } = homeContents(root)
  assert.equal(records.includes('client/voice-transcripts/'), false)
  assert.deepEqual(strays, [])

  const host = await hostFor(t, { root })
  const client = await Client.connect(host)
  t.after(() => client.close())
  await client.live()

  const listed = await client.run<VoiceTranscriptList>('voice.transcripts', { limit: 10 })
  assert.equal(listed.sessions.length, 1)
  assert.equal(listed.sessions[0]!.id, session.id)
  assert.equal(listed.sessions[0]!.lastError, 'Upstream timeout')

  const detail = await client.run<VoiceTranscriptDetail | null>('voice.transcript', {})
  assert.ok(detail)
  assert.equal(detail.summary.id, session.id)
  assert.ok(detail.events.some((e) => e.type === 'transcript' && e.text === 'Why did review step fail?'))
})
