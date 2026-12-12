import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { WebSocket } from 'ws'
import type { VoiceClientEvent, VoiceHostEvent } from '#shared/protocol/voice.ts'
import { VoiceBridge, type VoiceBridgeOptions } from '../src/voice/bridge.ts'
import { GeminiKeyStore, type ResolvedGeminiKey } from '../src/voice/credentials.ts'
import { GeminiLiveClient, type GeminiLiveOptions } from '../src/voice/gemini-live.ts'
import { VoiceTranscriptStore } from '../src/voice/transcripts.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'

const cloud = 'projects/test/locations/test/publishers/google/models/test-live'
class Keys extends GeminiKeyStore {
  calls: boolean[] = []
  clears = 0
  override async resolve(_opRef?: string, options?: { forceRefresh?: boolean }): Promise<ResolvedGeminiKey> {
    this.calls.push(!!options?.forceRefresh)
    return { source: 'proxy', apiKey: options?.forceRefresh ? 'fixture-fresh-token' : 'fixture-old-token', wsUrl: 'wss://voice.invalid/live',
      authMode: 'bearer', headers: { 'X-Client': 'fixture' }, model: cloud }
  }
  override clear() { this.clears++ }
}
class Socket extends EventEmitter {
  readyState = 1
  sent: string[] = []
  closedCode?: number
  closedReason?: string
  send(s: string) { this.sent.push(s) }
  close(code = 1000, reason = '') { this.readyState = 3; this.closedCode = code; this.closedReason = reason; this.emit('close', code, Buffer.from(reason)) }
  remoteClose(code: number, reason = '') { this.readyState = 3; this.emit('close', code, Buffer.from(reason)) }
  frame(obj: unknown) { this.emit('message', JSON.stringify(obj)) }
  setup() { this.emit('open'); this.frame({ setupComplete: {} }) }
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
async function live(options: Partial<VoiceBridgeOptions> = {}, overrides: Partial<VoiceHostSeat> = {}) {
  const keys = new Keys(), ui = new Socket(), upstream: Socket[] = [], configs: GeminiLiveOptions[] = []
  const handshakes: Array<{ url: string; headers?: Record<string, string> }> = []
  const bridge = new VoiceBridge({ seat: { home: tmpdir(), dataRoot: () => '/tmp/absent-voice-reconnect-fixture', listHobkins: async () => [], listRuns: () => [],
    readHobkin: async () => { throw Error('No agent') }, startHobkin: async () => ({ id: 'abcd0011' }), sayHobkin: async () => {},
    stopRun: async () => {}, endHobkin: async () => {}, sayRun: async () => {}, openScreen: () => {}, ...overrides },
    keys, reconnectBaseDelayMs: 1, companionFlushMs: 8, updateFlushMs: 8, ...options,
    createLiveClient: opts => {
      const socket = new Socket(); upstream.push(socket); configs.push(opts)
      return new GeminiLiveClient({ ...opts, createSocket: (url, headers) => { handshakes.push({ url, ...headers }); return socket } })
    },
  })
  const control = (msg: VoiceClientEvent) => ui.emit('message', JSON.stringify(msg), false)
  bridge.handleConnection(ui as unknown as WebSocket); control({ type: 'start', context: { screen: 'home', openAgent: null } }); await tick()
  const events = () => ui.sent.filter(line => typeof line === 'string').map(line => JSON.parse(line) as VoiceHostEvent)
  const first = upstream[0]!; first.setup()
  return { bridge, ui, configs, upstream, first, keys, handshakes, events, control }
}

test('proxy options authenticate the handshake, preserve the full cloud model path, refresh once and redact both close and error diagnostics', async t => {
  const logs: string[] = []
  const h = await live({ log: line => logs.push(line) }); t.after(() => h.bridge.close())
  assert.deepEqual(h.handshakes[0], { url: 'wss://voice.invalid/live', headers: { 'X-Client': 'fixture', Authorization: 'Bearer fixture-old-token' } })
  assert.equal(JSON.parse(h.first.sent[0]!).setup.model, cloud)
  h.first.remoteClose(4401, 'expired token: fixture-old-token'); await tick()
  assert.equal(h.keys.clears, 1); assert.deepEqual(h.keys.calls, [false, true]); assert.equal(h.configs[1]?.model, cloud)
  assert.equal(h.handshakes[1]?.headers?.Authorization, 'Bearer fixture-fresh-token')
  h.upstream[1]!.setup(); const ready = h.events().filter(e => e.type === 'ready'); assert.deepEqual(ready.map(e => e.model), [cloud, cloud])
  h.upstream[1]!.frame({ error: { message: 'Unauthorized: Bearer fixture-fresh-token' } }); await tick()
  assert.deepEqual(h.keys.calls, [false, true]); assert.equal(h.keys.clears, 2); assert.equal(h.upstream.length, 2)
  const error = h.events().filter(e => e.type === 'error').at(-1); assert.equal(error?.code, 'provider'); assert.match(error?.message ?? '', /reconnect/i)
  assert.doesNotMatch(JSON.stringify([h.events(), logs]), /fixture-(fresh|old)-token/)
})

test('goAway waits for speech then rotates with a resumption handle, same session/transcript and guaranteed companion/agent delivery', async t => {
  const root = mkdtempSync(join(tmpdir(), 'voice-rotate-')), transcripts = new VoiceTranscriptStore(root)
  const h = await live({ transcripts, goAwayGraceMs: 500 }, {
    sendMainChat: async () => ({ id: 'main-rot-1', queued: false }),
    listHobkins: async () => [{ id: 'abcd0001', state: 'working', title: 'Check', turns: 1 }],
  })
  t.after(async () => { h.bridge.close(); await transcripts.flush(); rmSync(root, { recursive: true, force: true }) })
  const cb = h.configs[0]!.callbacks
  cb.onToolCalls([{ id: 'a', name: 'ask_companion', args: { question: 'Check it' } }]); await tick()
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'resume-token', resumable: true } }); cb.onAudio(Buffer.alloc(8))
  h.first.frame({ goAway: { timeLeft: '30s' } }); assert.equal(h.upstream.length, 1)
  cb.onTurnComplete(); assert.equal(h.upstream.length, 2); assert.equal(h.configs[1]?.resumptionHandle, 'resume-token')
  // Old callbacks arriving after replacement must not dispatch work, change phase, or create a third socket.
  cb.onClose(1001, 'stale'); cb.onError('stale error'); assert.equal(h.upstream.length, 2)
  h.bridge.observeHostState({
    busy: false,
    runs: [{ id: 'main-rot-1', kind: 'main', state: 'completed' }],
    messages: [
      { id: 'u1', role: 'user', content: '[voice mode]: Check it' },
      { id: 'a1', role: 'assistant', content: 'Verified through rotation' },
    ],
    hobkins: [{ id: 'abcd0001', title: 'Check', state: 'waiting', turns: 2, last: { said: 'Agent result', at: 'now' } }],
  })
  await delay(20); const second = h.upstream[1]!; assert.equal(second.sent.length, 0)
  second.setup(); await delay(40)
  assert.equal(JSON.parse(second.sent[0]!).setup.sessionResumption.handle, 'resume-token'); assert.equal(JSON.parse(second.sent[0]!).setup.model, cloud)
  const spoken = second.sent.slice(1).join(' '); assert.match(spoken, /Verified through rotation/); assert.match(spoken, /Agent result/)
  const ready = h.events().filter(e => e.type === 'ready'); assert.equal(ready.length, 2); assert.ok(ready[0]?.sessionId); assert.equal(ready[1]?.sessionId, ready[0]?.sessionId)
  h.bridge.close(); await transcripts.flush()
  const events = transcripts.read(ready[0]?.sessionId)?.events; assert.equal(events?.filter(e => e.type === 'session_start').length, 1)
  assert.equal(events?.filter(e => e.type === 'session_reconnect')[0]?.resumed, true); assert.equal(events?.filter(e => e.type === 'companion_delivery')[0]?.status, 'done')
})

test('a goAway grace cap bounds waiting for a missing turnComplete; rejected handle before setup retries fresh', async t => {
  const h = await live({ goAwayGraceMs: 8 }); t.after(() => h.bridge.close())
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'expired-handle', resumable: true } })
  h.configs[0]!.callbacks.onAudio(Buffer.alloc(8)); h.first.frame({ goAway: {} }); await delay(25)
  assert.equal(h.upstream.length, 2); assert.equal(h.configs[1]?.resumptionHandle, 'expired-handle')
  h.upstream[1]!.remoteClose(1008, 'Invalid session resumption handle'); await tick()
  assert.equal(h.upstream.length, 3); assert.equal(h.configs[2]?.resumptionHandle, null)
  h.upstream[2]!.setup(); assert.deepEqual(JSON.parse(h.upstream[2]!.sent[0]!).setup.sessionResumption, {}); assert.equal(h.events().at(-1)?.type, 'phase')
})

test('server-initiated 1000 and 1001 reconnect and preserve pause and watches, while true client stop fences old watches and callbacks', async t => {
  const h = await live({}, { sendMainChat: async () => ({ id: 'main-keep-1', queued: false }) }); t.after(() => h.bridge.close())
  h.configs[0]!.callbacks.onToolCalls([{ id: 'long', name: 'ask_companion', args: { question: 'Lookup' } }]); await tick()
  h.control({ type: 'pause', paused: true })
  for (const [i, code] of [1000, 1001].entries()) {
    h.upstream[i]!.remoteClose(code); await delay(15); h.upstream[i + 1]!.setup()
    assert.equal(h.events().filter(e => e.type === 'phase').at(-1)?.phase, 'paused')
  }
  h.control({ type: 'stop' }); const count = h.events().length
  h.bridge.observeHostState({
    busy: false,
    runs: [{ id: 'main-keep-1', kind: 'main', state: 'completed' }],
    messages: [{ id: 'u1', role: 'user', content: '[voice mode]: Lookup' }, { id: 'a1', role: 'assistant', content: 'Too late' }],
  })
  h.configs[2]!.callbacks.onClose(1000, 'late'); await tick(); assert.equal(h.upstream.length, 3); assert.equal(h.events().length, count)
})

test('consecutive reconnects exhaust the budget instead of leaving a listening phase; a healthy connection resets that budget', async t => {
  const h = await live({ healthyResetMs: 40 }); t.after(() => h.bridge.close())
  const rotate = async () => { const before = h.upstream.length; h.upstream.at(-1)!.remoteClose(1011, 'Upstream unavailable'); await delay(16); assert.equal(h.upstream.length, before + 1); h.upstream.at(-1)!.setup() }
  for (let i = 0; i < 4; i++) await rotate()
  await delay(65); for (let i = 0; i < 4; i++) await rotate()
  assert.equal(h.upstream.length, 9); h.upstream.at(-1)!.remoteClose(1011, 'Upstream unavailable'); await delay(20)
  assert.equal(h.upstream.length, 9); assert.equal(h.events().filter(e => e.type === 'phase').at(-1)?.phase, 'error')
  assert.match(h.events().filter(e => e.type === 'error').at(-1)?.message ?? '', /reconnect/i)
})

test('personal key auth failure does not retry, and credential-resolution diagnostics are scrubbed before entering events', async t => {
  const keys = new GeminiKeyStore({ env: { GEMINI_API_KEY: 'fixture-personal-token' }, fileExists: () => false })
  const h = await live({ keys }); t.after(() => h.bridge.close())
  h.first.frame({ error: { message: 'Unauthorized: fixture-personal-token' } }); await tick()
  assert.equal(h.upstream.length, 1); assert.equal(h.events().filter(e => e.type === 'phase').at(-1)?.phase, 'error')
  assert.doesNotMatch(JSON.stringify(h.events()), /fixture-personal-token/)
  keys.resolve = async () => { throw Error('Failed Authorization: Bearer private-fixture-token') }
  h.control({ type: 'start' }); await tick(); assert.equal(h.upstream.length, 1); assert.doesNotMatch(JSON.stringify(h.events()), /private-fixture-token/)
})

test('restarting on the same window socket fences a stale companion watch even when the provider reuses a tool id', async t => {
  let seq = 0
  const h = await live({ companionFlushMs: undefined }, {
    sendMainChat: async () => ({ id: `main-restart-${++seq}`, queued: false }),
  })
  t.after(() => h.bridge.close())
  const call = { id: 'reused', name: 'ask_companion', args: { question: 'Check' } }
  h.configs[0]!.callbacks.onToolCalls([call]); await tick()
  h.control({ type: 'start' }); await tick()
  const second = h.upstream[1]!; second.setup(); h.configs[1]!.callbacks.onToolCalls([call]); await tick()
  // Old run finishes first — fenced by generation + runId.
  h.bridge.observeHostState({
    busy: true,
    runs: [{ id: 'main-restart-1', kind: 'main', state: 'completed' }, { id: 'main-restart-2', kind: 'main', state: 'running' }],
    messages: [
      { id: 'u1', role: 'user', content: '[voice mode]: Check' },
      { id: 'a1', role: 'assistant', content: 'OLD answer' },
      { id: 'u2', role: 'user', content: '[voice mode]: Check' },
    ],
  })
  // New run finishes.
  h.bridge.observeHostState({
    busy: false,
    runs: [{ id: 'main-restart-1', kind: 'main', state: 'completed' }, { id: 'main-restart-2', kind: 'main', state: 'completed' }],
    messages: [
      { id: 'u1', role: 'user', content: '[voice mode]: Check' },
      { id: 'a1', role: 'assistant', content: 'OLD answer' },
      { id: 'u2', role: 'user', content: '[voice mode]: Check' },
      { id: 'a2', role: 'assistant', content: 'NEW answer' },
    ],
  })
  await tick()
  // Production quiet-window default: do not speak immediately, then deliver without another provider turn.
  assert.doesNotMatch(second.sent.join(' '), /NEW answer/); await delay(220)
  assert.match(second.sent.join(' '), /NEW answer/); assert.doesNotMatch(second.sent.join(' '), /OLD answer/)
  assert.equal(h.events().filter(e => e.type === 'tool' && e.status !== 'running').length, 1)
})

test('unpausing after audioStreamEnd rotates cleanly with resumption handle and buffers speech spoken during reconnect', async t => {
  const h = await live(); t.after(() => h.bridge.close())
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'pause-resume-handle', resumable: true } })
  h.control({ type: 'pause', paused: true })
  assert.ok(h.first.sent.some((m) => JSON.parse(m).realtimeInput?.audioStreamEnd === true))

  // Unmute triggers a fresh resumed stream so Gemini Live VAD never wedges after audioStreamEnd.
  h.control({ type: 'pause', paused: false })
  assert.equal(h.upstream.length, 2)
  assert.equal(h.configs[1]?.resumptionHandle, 'pause-resume-handle')

  // Audio spoken immediately while the resumed stream is connecting is buffered and flushed on setupComplete.
  const pcm = Buffer.alloc(1280)
  for (let i = 0; i < 640; i++) pcm.writeInt16LE(4000, i * 2)
  h.ui.emit('message', pcm, true)
  const second = h.upstream[1]!
  assert.equal(second.sent.length, 0)
  second.setup()
  const audioFrames = second.sent.filter((m) => Boolean(JSON.parse(m).realtimeInput?.audio?.data))
  assert.equal(audioFrames.length, 1, 'buffered speech flushed into the resumed stream')
  assert.equal(h.events().filter((e) => e.type === 'phase').at(-1)?.phase, 'listening')
})

test('repeated upstream disconnects while paused park cleanly instead of killing the session, and resume reconnects immediately', async t => {
  const h = await live(); t.after(() => h.bridge.close())
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'parked-handle', resumable: true } })
  h.control({ type: 'pause', paused: true })
  for (let i = 0; i < 4; i++) {
    h.upstream.at(-1)!.remoteClose(1001, 'Idle timeout')
    await delay(15)
    h.upstream.at(-1)!.setup()
  }
  // 5th idle close while paused parks instead of failing into error.
  h.upstream.at(-1)!.remoteClose(1001, 'Idle timeout')
  await delay(15)
  assert.equal(h.events().filter((e) => e.type === 'error').length, 0)
  assert.equal(h.events().filter((e) => e.type === 'phase').at(-1)?.phase, 'paused')

  // Unpausing resets the budget and reconnects immediately with the saved resumption handle.
  const beforeUnpause = h.upstream.length
  h.control({ type: 'pause', paused: false })
  await tick()
  assert.equal(h.upstream.length, beforeUnpause + 1)
  assert.equal(h.configs.at(-1)?.resumptionHandle, 'parked-handle')
  h.upstream.at(-1)!.setup()
  assert.equal(h.events().filter((e) => e.type === 'phase').at(-1)?.phase, 'listening')
})

test('unresponsive upstream after clear speech rotates automatically instead of going silently deaf', async t => {
  const h = await live({ unansweredSpeechTimeoutMs: 25 }); t.after(() => h.bridge.close())
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'vad-recovery-handle', resumable: true } })
  // Send ~500ms of clear speech (13 x 40ms frames = 520ms at 16kHz PCM16).
  const speech = Buffer.alloc(1280)
  for (let i = 0; i < 640; i++) speech.writeInt16LE(6000, i * 2)
  for (let i = 0; i < 13; i++) h.ui.emit('message', speech, true)
  await delay(50)
  assert.equal(h.upstream.length, 2, 'watchdog rotated the silent/wedged upstream stream')
  assert.equal(h.configs[1]?.resumptionHandle, 'vad-recovery-handle')
})

test('window reload socket drop preserves resumption handle for resume: true, while explicit stop clears it and host close uses 1012', async t => {
  const h = await live(); t.after(() => h.bridge.close())
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'reload-handle', resumable: true } })
  // Simulate window reload closing the /voice socket without sending stop.
  h.ui.close(1001, 'Reloading')
  await tick()

  const ui2 = new Socket()
  h.bridge.handleConnection(ui2 as unknown as WebSocket)
  ui2.emit('message', JSON.stringify({ type: 'start', resume: true, paused: true, context: { screen: 'home', openAgent: null } }), false)
  await tick()
  assert.equal(h.upstream.length, 2)
  assert.equal(h.configs[1]?.resumptionHandle, 'reload-handle')
  h.upstream[1]!.setup()
  const ui2Events = ui2.sent.map((line) => JSON.parse(line) as VoiceHostEvent)
  assert.equal(ui2Events.filter((e) => e.type === 'phase').at(-1)?.phase, 'paused')

  // Host shutdown closes the window socket with 1012 Service Restart so UI knows to auto-reconnect.
  h.bridge.close()
  assert.equal(ui2.closedCode, 1012)
})

test('continuous long speech never triggers mid-sentence watchdog reconnect, and soft watchdog rotations never crash the session into error', async t => {
  const h = await live({ unansweredSpeechTimeoutMs: 40 }); t.after(() => h.bridge.close())
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'long-speech-handle', resumable: true } })
  const speech = Buffer.alloc(1280)
  for (let i = 0; i < 640; i++) speech.writeInt16LE(6000, i * 2)

  // Keep speaking continuously for >100ms (> 2.5x timeout): watchdog must defer while speech is active.
  for (let i = 0; i < 16; i++) {
    h.ui.emit('message', speech, true)
    await delay(10)
  }
  assert.equal(h.upstream.length, 1, 'no mid-sentence disconnect during continuous speech')

  // After speech stops, silence past timeout rotates cleanly once.
  await delay(70)
  assert.equal(h.upstream.length, 2, 'rotates only after speech ends with no response')
  h.upstream[1]!.setup()

  // Repeated soft watchdog rotations (e.g. proactive silence) cap without throwing a fatal error.
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 13; i++) h.ui.emit('message', speech, true)
    await delay(70)
    const latest = h.upstream.at(-1)!
    if (latest.sent.length === 0) latest.setup()
  }
  assert.equal(h.events().filter((e) => e.type === 'error').length, 0, 'soft watchdog rotations never crash voice mode')
  assert.ok(h.upstream.length <= 4, 'soft watchdog rotations stay bounded')
})

test('reconnecting from the same local window replaces a stale local socket cleanly without closing the replacement', async t => {
  const h = await live(); t.after(() => h.bridge.close())
  const sameWindow = new Socket()
  h.bridge.handleConnection(sameWindow as unknown as WebSocket)
  assert.equal(sameWindow.closedCode, undefined)
  assert.equal(h.ui.readyState, 3, 'stale previous socket from the same window was cleanly closed')
})

test('client interrupt cancels active Gemini turn, suppresses trailing stale audio past 950ms without blinding the speech watchdog, and lets the next reply play immediately', async t => {
  const h = await live({ unansweredSpeechTimeoutMs: 45 }); t.after(() => h.bridge.close())
  h.first.frame({ sessionResumptionUpdate: { newHandle: 'interrupt-handle', resumable: true } })
  const cb = h.configs[0]!.callbacks

  // Assistant starts speaking a long turn.
  cb.onAudio(Buffer.alloc(1600, 1))
  cb.onOutputTranscript('Long rambling brief that keeps going ')
  assert.equal(h.events().filter((e) => e.type === 'phase').at(-1)?.phase, 'speaking')

  // Client barges in with a sequenced interrupt.
  const upstreamBefore = h.first.sent.length
  const uiAudioBefore = h.ui.sent.filter((item) => Buffer.isBuffer(item)).length
  h.control({ type: 'interrupt', seq: 7 })

  // Host immediately sends turn cancellation to Gemini Live and echoes the exact interrupt sequence ack.
  const cancelFrame = h.first.sent
    .slice(upstreamBefore)
    .map((raw) => JSON.parse(raw) as { clientContent?: { turnComplete?: boolean } })
    .find((frame) => frame.clientContent?.turnComplete === false)
  assert.ok(cancelFrame, 'host sent clientContent turnComplete=false to cancel Gemini active turn')
  const ack = h.events().filter((e) => e.type === 'interrupted').at(-1)
  assert.equal(ack?.seq, 7)

  // Even past the old 950ms guard window (simulate 1050ms wait), stale chunks from the same interrupted turn stay completely suppressed.
  await delay(1050)
  const phasesBeforeStale = h.events().filter((e) => e.type === 'phase' && e.phase === 'speaking').length
  cb.onAudio(Buffer.alloc(1600, 2))
  cb.onOutputTranscript('decide whether to refactor the renewal check.')
  assert.equal(h.ui.sent.filter((item) => Buffer.isBuffer(item)).length, uiAudioBefore, 'no stale audio forwarded past 950ms')
  assert.equal(h.events().filter((e) => e.type === 'phase' && e.phase === 'speaking').length, phasesBeforeStale, 'no stale speaking phase flip')
  assert.ok(!h.events().some((e) => e.type === 'transcript' && e.role === 'assistant' && e.text.includes('refactor')))

  // User speaks while stale chunks keep trickling in: suppressed chunks must NOT blind the dead-mic speech watchdog.
  const speech = Buffer.alloc(1280)
  for (let i = 0; i < 640; i++) speech.writeInt16LE(6000, i * 2)
  for (let i = 0; i < 13; i++) h.ui.emit('message', speech, true)
  cb.onAudio(Buffer.alloc(1600, 3))
  await delay(80)
  assert.equal(h.upstream.length, 2, 'watchdog still rotated even though stale suppressed audio arrived after user speech')
  h.upstream[1]!.setup()

  // On the fresh stream, interrupting a turn that already finished on the server (local drain only) must not clip a fast new reply.
  const cb2 = h.configs[1]!.callbacks
  cb2.onAudio(Buffer.alloc(24000, 1))
  cb2.onTurnComplete()
  const sentBeforeIdleInterrupt = h.upstream[1]!.sent.length
  h.control({ type: 'interrupt', seq: 8 })
  assert.equal(h.upstream[1]!.sent.length, sentBeforeIdleInterrupt, 'no spurious turn cancel when server turn already completed')
  const ack2 = h.events().filter((e) => e.type === 'interrupted').at(-1)
  assert.equal(ack2?.seq, 8)

  const uiAudioBeforeNew = h.ui.sent.filter((item) => Buffer.isBuffer(item)).length
  cb2.onInputTranscript('Wait')
  cb2.onAudio(Buffer.alloc(1600, 4))
  assert.equal(h.ui.sent.filter((item) => Buffer.isBuffer(item)).length, uiAudioBeforeNew + 1, 'fast reply after local-drain interrupt plays immediately')
})
