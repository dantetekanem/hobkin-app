import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { useView } from '../src/app/view-store.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { VoiceAudioEngine } from '../src/features/voice/audio.ts'
import { prepareVoiceForReload, resolveVoiceHostAddress, restoreVoiceAfterReload, useVoice } from '../src/features/voice/store.ts'
import { clearCachedHostAddress, getCachedHostAddress, getLiveHostAddress, hostStore, startHostConnection } from '../src/lib/host/client.ts'
import { memoryStorage } from '../src/features/review/state/memory.ts'
import type { Review } from '#shared/review/types.ts'

const first = { url: 'ws://127.0.0.1:5432', token: 'fixture-one' }
const replacement = { ...first, token: 'fixture-two' }

function override(object: object, name: string, value: unknown) {
  const desc = Object.getOwnPropertyDescriptor(object, name)
  Object.defineProperty(object, name, { value, configurable: true, writable: true })
  return () => { if (desc) Object.defineProperty(object, name, desc); else Reflect.deleteProperty(object, name) }
}

test('voice resolves the confirmed main address or reload hint without discovery; cold discovery retries once', async () => {
  const events: number[] = []
  const lookup = { live: () => null, cached: () => null,
    discover: async ({ timeoutMs = 0 } = {}) => { events.push(timeoutMs); return null },
    wait: async (ms: number) => { events.push(ms) } }
  assert.equal(await resolveVoiceHostAddress({ ...lookup, live: () => first, cached: () => assert.fail('no hint needed') }), first)
  assert.equal(await resolveVoiceHostAddress({ ...lookup, cached: () => first }), first)
  assert.deepEqual(events, [])
  assert.equal(await resolveVoiceHostAddress(lookup), null)
  assert.deepEqual(events.splice(0), [5000, 400, 5000])
  let current = true
  assert.equal(await resolveVoiceHostAddress({ ...lookup, current: () => current, wait: async () => { current = false } }), null)
  assert.deepEqual(events.splice(0), [5000])
  let available = false
  assert.equal(await resolveVoiceHostAddress({ ...lookup, live: () => available ? replacement : null, wait: async () => { available = true } }), replacement)
  assert.deepEqual(events, [5000])
})

class Track extends EventTarget {
  enabled = true
  muted = false
  readyState: 'live' | 'ended' = 'live'
  stopped = 0
  stop() { this.stopped++; this.readyState = 'ended'; this.dispatchEvent(new Event('ended')) }
  setMuted(muted: boolean) { this.muted = muted; this.dispatchEvent(new Event(muted ? 'mute' : 'unmute')) }
}

const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} } })
class Context extends EventTarget {
  static latest: Context
  static made: Context[] = []
  state = 'running'
  currentTime = 0
  sampleRate = 16_000
  destination = node()
  resumes = 0
  processor = { ...node(), onaudioprocess: null as ((e: { inputBuffer: { getChannelData(): Float32Array } }) => void) | null }
  constructor() { super(); Context.latest = this; Context.made.push(this) }
  suspend() { this.state = 'suspended'; this.dispatchEvent(new Event('statechange')) }
  interrupt() { this.state = 'interrupted'; this.dispatchEvent(new Event('statechange')) }
  async resume() { this.resumes++; this.state = 'running' }
  async close() { this.state = 'closed' }
  createGain = node
  createAnalyser = node
  createMediaStreamSource = node
  createScriptProcessor() { return this.processor }
  createBuffer(_channels: number, n: number, rate: number) { return { duration: n / rate, getChannelData: () => new Float32Array(n) } }
  createBufferSource() { return { ...node(), start() {}, stop() {} } }
  frame(level: number) {
    this.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(640).fill(level) } })
    this.currentTime += 0.04
  }
}
function audioFixture() {
  const tracks: Track[] = []
  Context.made = []
  const mediaDevices = Object.assign(new EventTarget(), {
    failNext: false as boolean | Error,
    getUserMedia: async () => {
      if (mediaDevices.failNext) {
        const err = mediaDevices.failNext instanceof Error ? mediaDevices.failNext : Object.assign(new Error('No mic'), { name: 'NotAllowedError' })
        throw err
      }
      const track = new Track(); tracks.push(track)
      return { getTracks: () => [track], getAudioTracks: () => [track] }
    },
  })
  const ctor = override(globalThis, 'AudioContext', Context)
  const nav = override(globalThis, 'navigator', { mediaDevices })
  return { tracks, mediaDevices, restore: () => { nav(); ctor() } }
}

test('suspended or WebKit-interrupted audio resumes only when unpaused, recovers transient mic drops, and reports permanent disconnection once', async () => {
  const fixture = audioFixture()
  let ends = 0
  const mutedEvents: boolean[] = []
  const sent: ArrayBuffer[] = []
  const make = () => new VoiceAudioEngine({
    onPcmChunk(chunk) { sent.push(chunk) },
    onMicEnded: () => { ends++ },
    onMicMutedChange: (muted) => mutedEvents.push(muted),
    captureWatchdogMs: 0,
    micRecoveryRetryMs: 0,
  })
  const audio = make(), intentional = make()
  try {
    await audio.start()
    const ctx = Context.latest
    // Both standard suspended and Apple WebKit 'interrupted' states resume when unpaused.
    ctx.suspend(); assert.equal(ctx.resumes, 1)
    ctx.interrupt(); assert.equal(ctx.resumes, 2)
    // Software pause never toggles track.enabled (avoids WKWebView CoreAudio stall) and stays suspended while paused.
    audio.setPaused(true)
    assert.equal(fixture.tracks[0]!.enabled, true)
    ctx.suspend(); assert.equal(ctx.resumes, 2)
    ctx.interrupt(); assert.equal(ctx.resumes, 2)
    audio.setPaused(false); assert.equal(ctx.resumes, 3)
    ctx.frame(0.1)
    assert.equal(sent.length, 1, 'audio resumes immediately after unpause')

    // Hardware mute -> unmute keeps the session alive, reports mute status, and resumes interrupted audio.
    fixture.tracks[0]!.setMuted(true)
    ctx.interrupt()
    fixture.tracks[0]!.setMuted(false)
    assert.deepEqual(mutedEvents, [true, false])
    assert.equal(ctx.resumes, 4)

    // Transient unexpected track end recovers seamlessly when a microphone is available.
    fixture.tracks[0]!.readyState = 'ended'
    fixture.tracks[0]!.dispatchEvent(new Event('ended'))
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(ends, 0)
    assert.equal(fixture.tracks.length, 2, 'reacquired a fresh microphone track')
    assert.equal(ctx.state, 'running')

    // Permanent disconnection (no microphone available) tears down cleanly and reports once.
    fixture.mediaDevices.failNext = true
    fixture.tracks[1]!.readyState = 'ended'
    fixture.tracks[1]!.dispatchEvent(new Event('ended'))
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(ends, 1); assert.equal(ctx.state, 'closed'); assert.equal(fixture.tracks[1]!.stopped, 1)
    ctx.suspend(); assert.equal(ctx.resumes, 4)

    fixture.mediaDevices.failNext = false
    await intentional.start(); intentional.stop(); assert.equal(ends, 1)
  } finally { audio.stop(); intentional.stop(); fixture.restore() }
})

test('capture watchdog rebuilds a silently stalled AudioContext and mic graph after unpause', async () => {
  const fixture = audioFixture()
  const sent: ArrayBuffer[] = []
  const audio = new VoiceAudioEngine({
    onPcmChunk(chunk) { sent.push(chunk) },
    captureWatchdogMs: 20,
    micRecoveryRetryMs: 0,
  })
  try {
    await audio.start()
    const firstCtx = Context.latest
    firstCtx.frame(0.1)
    assert.equal(sent.length, 1)
    audio.setPaused(true)
    audio.setPaused(false)
    // Simulate WKWebView silently delivering zero capture callbacks after unpause.
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
    const rebuiltCount = Context.made.length
    assert.ok(rebuiltCount >= 2, 'watchdog rebuilt the stalled AudioContext')
    assert.equal(fixture.tracks.length, rebuiltCount, 'watchdog reacquired the microphone')
    Context.latest.frame(0.1)
    assert.equal(sent.length, 2, 'rebuilt audio graph delivers PCM frames again')
    // Once frames flow again, the watchdog disarms and stops rebuilding.
    await new Promise<void>((resolve) => setTimeout(resolve, 35))
    assert.equal(Context.made.length, rebuiltCount)
  } finally { audio.stop(); fixture.restore() }
})

test('only sustained speech during actual assistant playback triggers a local barge-in and echo is gated during playback', async () => {
  const fixture = audioFixture()
  let interrupts = 0
  const sent: ArrayBuffer[] = []
  const audio = new VoiceAudioEngine({ onPcmChunk(chunk) { sent.push(chunk) }, onBargeIn() { interrupts++ } })
  try {
    await audio.start()
    const ctx = Context.latest
    for (let i = 0; i < 8; ++i) ctx.frame(0.2)
    assert.equal(interrupts, 0)
    assert.equal(sent.length, 8)
    sent.length = 0

    // During playback, faint speaker echo (< threshold) is gated and never sent upstream.
    audio.enqueuePcm24k(new Int16Array(24000).buffer)
    ctx.currentTime += 0.07
    ctx.frame(0.03); ctx.frame(0.04); ctx.frame(0.02)
    assert.equal(interrupts, 0)
    assert.equal(sent.length, 0)

    // Brief loud spikes reset on quiet frames; sustained speech triggers barge-in and forwards pre-roll.
    ctx.frame(0.2); ctx.frame(0); ctx.frame(0.2); ctx.frame(0.2); ctx.frame(0.2)
    assert.equal(interrupts, 0)
    assert.equal(sent.length, 0)
    ctx.frame(0.2)
    assert.equal(interrupts, 1)
    assert.equal(sent.length, 4)

    // After barge-in flushes playback, subsequent frames flow immediately without re-interrupting.
    for (let i = 0; i < 5; ++i) ctx.frame(0.2)
    assert.equal(interrupts, 1)
    assert.equal(sent.length, 9)

    // During the short post-playback reverb tail, faint echo stays gated, then normal quiet listening resumes.
    sent.length = 0
    audio.enqueuePcm24k(new Int16Array(2400).buffer) // 100ms playback
    ctx.currentTime += 0.20 // past playback end (0.06 + 0.10 = 0.16), inside 180ms echo tail (until 0.34)
    ctx.frame(0.03)
    assert.equal(sent.length, 0)
    ctx.currentTime += 0.20 // past echo tail
    ctx.frame(0.03)
    assert.equal(sent.length, 1)
  } finally { audio.stop(); fixture.restore() }
})

class Socket {
  static OPEN = 1
  static made: Socket[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void | Promise<void>) | null = null
  onclose: ((event?: { code?: number; reason?: string }) => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: {data: string | ArrayBuffer}) => void) | null = null
  private didClose!: () => void
  closed = new Promise<void>((resolve) => { this.didClose = resolve })
  url: string
  constructor(url: string) { this.url = url; Socket.made.push(this) }
  send(message: string | ArrayBuffer) { this.sent.push(typeof message === 'string' ? message : `[binary:${message.byteLength}]`) }
  close(code?: number, reason?: string) { this.readyState = 3; this.onclose?.(code !== undefined ? { code, reason } : undefined); this.didClose() }
  receive(message: object) { this.onmessage?.({data: JSON.stringify(message)}) }
  receiveBinary(bytes: ArrayBuffer) { this.onmessage?.({data: bytes}) }
  async open() { this.readyState = 1; await this.onopen?.() }
}

test('voice follows the main hello, invalidates only a failed hint, and tears down mic and tools on terminal events', async () => {
  const f = audioFixture(), storage = memoryStorage()
  const home = '/fixture-home', selector = 'http://localhost/?host=5432'
  let address = first, lookups = 0
  const restore = [override(globalThis, 'location', new URL(selector)), override(globalThis, 'sessionStorage', storage), override(globalThis, 'WebSocket', Socket),
    override(globalThis, '__HOBKIN_HOST__', () => { lookups++; return address })]
  const prior = useVoice.getState(), priorHost = hostStore.getState(), priorView = useView.getState()
  const {reviewMemory} = await import('../src/features/review/state/context.tsx')
  const priorMemory = reviewMemory.getState()
  const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
  const review = { ...sample, id: 'change:local:example', snapshot: 'revision', memoryScope: `host:${home}` }
  reviewMemory.setState({reviews: {}})
  const session = createSession(review, reviewMemory), stop = session.connect()
  const unregister = registerActiveReviewSession({reviewId: review.id, session, place:'fixture', shown: shownPlaces(null)})
  useView.setState({ screen:'review', openReview:review.id })
  const latest = () => Socket.made.at(-1)!
  const hello = {type: 'hello', home, protocol: 1, owner: {state: 'live'}}
  const ready = {type:'ready', model:'projects/demo/models/fixture-model', thinking:'low', voice:'tars', keySource:'proxy'}
  let release: (() => void) | undefined
  const openMain = async () => {
    release = startHostConnection()
    await new Promise<void>((done) => setImmediate(done))
    const s = latest(); await s.open(); assert.equal(getLiveHostAddress(), null); s.receive(hello); return s
  }
  const stopMain = async (s: Socket) => { release!(); release = undefined; await s.closed }
  try {
    const main = await openMain()
    assert.deepEqual(getLiveHostAddress(), first)
    await stopMain(main)
    assert.equal(getLiveHostAddress(), null)
    assert.deepEqual(getCachedHostAddress(), first, 'reload hint survives without a main socket')
    await useVoice.getState().start()
    const stale = latest(); await stale.open()
    assert.equal(JSON.parse(stale.sent[0]!).context.reviewProgress[review.id].opened, true, 'cache-only reload sends the correct home’s initial progress')
    assert.equal(lookups, 1, 'only main connection discovered')
    stale.onclose?.()
    assert.equal(f.tracks.at(-1)!.stopped, 1)
    assert.equal(getCachedHostAddress(), null)
    address = replacement
    await useVoice.getState().retry()
    assert.equal(lookups, 2, 'discarded hint forces discovery')
    const racing = latest()
    const current = await openMain()
    racing.onerror?.()
    assert.deepEqual(getLiveHostAddress(), replacement, 'a newer confirmation with identical values survives')
    assert.equal(f.tracks.at(-1)!.stopped, 1)
    await useVoice.getState().retry()
    assert.equal(lookups, 3, 'a confirmed main socket avoids discovery')
    const voice = latest(); await voice.open(); voice.receive(ready)
    assert.equal(useVoice.getState().model, ready.model)
    const start = JSON.parse(voice.sent[0]!)
    assert.equal(start.context.reviewProgress[review.id].opened, true)
    assert.equal(start.context.reviewState.step, 1)
    session.getState().step(1)
    await Promise.resolve()
    const moved = JSON.parse(voice.sent.at(-1)!).context
    assert.equal(moved.reviewState.step, 2); assert.equal(moved.reviewProgress[review.id].currentStep, 2)
    reviewMemory.getState().addNote(review, {step:'one', intent:'comment', text:'local text', target:{kind:'step'}})
    await Promise.resolve()
    const pushed = JSON.parse(voice.sent.at(-1)!)
    assert.equal(pushed.type, 'context'); assert.equal(pushed.context.reviewProgress[review.id].savedNoteCount, 1)
    assert.equal(pushed.context.reviewState.savedNoteCount, 1)
    assert.ok(!JSON.stringify(pushed).includes('local text'))
    const tool = (name: string, id: string, status: string) => voice.receive({type:'tool', id, name, summary:name, status})
    tool('ask_companion', 'a', 'running'); tool('ask_companion', 'b', 'running')
    for (let i = 0; i < 10; ++i) tool('navigate', `other-${i}`, 'done')
    assert.equal(useVoice.getState().tools.length, 4); assert.equal(useVoice.getState().verifyingCompanion, true)
    useVoice.getState().interrupt(); assert.equal(useVoice.getState().verifyingCompanion, true)
    assert.equal(useVoice.getState().phase, 'listening'); assert.equal(JSON.parse(voice.sent.at(-1)!).type, 'interrupt')
    tool('ask_companion', 'a', 'done'); assert.equal(useVoice.getState().verifyingCompanion, true)
    tool('ask_companion', 'b', 'error'); assert.equal(useVoice.getState().verifyingCompanion, false)
    tool('ask_companion', 'c', 'running'); voice.onerror?.()
    assert.equal(useVoice.getState().verifyingCompanion, false); assert.equal(f.tracks.at(-1)!.stopped, 1)
    assert.deepEqual(getCachedHostAddress(), replacement, 'a ready voice socket failing does not invalidate its host')
    await useVoice.getState().retry()
    f.mediaDevices.failNext = true
    f.tracks.at(-1)!.readyState = 'ended'
    f.tracks.at(-1)!.dispatchEvent(new Event('ended'))
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(useVoice.getState().phase, 'error'); assert.equal(useVoice.getState().errorCode, 'network')
    assert.match(useVoice.getState().error ?? '', /Microphone permission was denied|Microphone disconnected/i)
    assert.equal(latest().readyState, 3)
    f.mediaDevices.failNext = false
    const restoreCtor = override(globalThis, 'WebSocket', class { static OPEN = 1; constructor() { throw Error('invalid socket') } })
    try {
      await useVoice.getState().retry()
      assert.equal(useVoice.getState().phase, 'error'); assert.equal(f.tracks.at(-1)!.stopped, 1)
      assert.equal(getCachedHostAddress(), null, 'a failing live address is not re-used on retry')
    } finally { restoreCtor() }
    await stopMain(current)
    const key = 'hobkin-host-addr:http://localhost:5432'
    for (const url of ['https://127.0.0.1:5432', 'wss://invalid.example:5432', 'ws://127.0.0.1:6000', 'ws://localhost:5432/elsewhere']) {
      storage.setItem(key, JSON.stringify({ ...first, url })); assert.equal(getCachedHostAddress(), null)
    }
    clearCachedHostAddress()
    let starts = 0
    useVoice.setState({configLoaded: true, enabled: true, detectedSource: 'proxy', open: false, start: async () => { starts++ }})
    useVoice.getState().toggle(); assert.equal(starts, 1, 'the shortcut immediately starts an enabled proxy conversation')
  } finally {
    useVoice.getState().end(); release?.(); useVoice.setState(prior, true); hostStore.setState(priorHost, true)
    unregister(); stop(); useView.setState(priorView, true); reviewMemory.setState(priorMemory, true); Socket.made = []; restore.reverse().forEach((undo) => undo()); f.restore()
  }
})

test('voice survives host restart (1012), pause/resume across reconnects, and window reload handoff without auto-starting after end', async () => {
  const f = audioFixture(), storage = memoryStorage()
  const selector = 'http://localhost/?host=5432'
  let address = first
  const restore = [
    override(globalThis, 'location', new URL(selector)),
    override(globalThis, 'sessionStorage', storage),
    override(globalThis, 'WebSocket', Socket),
    override(globalThis, '__HOBKIN_HOST__', () => address),
  ]
  const prior = useVoice.getState(), priorHost = hostStore.getState(), priorView = useView.getState()
  const latest = () => Socket.made.at(-1)!
  const ready = { type: 'ready', model: 'gemini-4-live', thinking: 'medium', voice: 'tars', keySource: 'zshrc' }
  try {
    await useVoice.getState().start()
    const sock1 = latest(); await sock1.open(); sock1.receive(ready); sock1.receive({ type: 'phase', phase: 'listening' })
    assert.equal(useVoice.getState().phase, 'listening')

    // Pause -> stale 'speaking' host phase cannot clobber local paused state; unpause works even during reconnect.
    useVoice.getState().togglePause()
    assert.equal(useVoice.getState().paused, true)
    assert.equal(useVoice.getState().phase, 'paused')
    sock1.receive({ type: 'phase', phase: 'speaking' })
    assert.equal(useVoice.getState().phase, 'paused')
    sock1.receive({ type: 'phase', phase: 'connecting', detail: 'Reconnecting…' })
    assert.equal(useVoice.getState().phase, 'connecting')
    useVoice.getState().togglePause()
    assert.equal(useVoice.getState().paused, false)
    assert.equal(JSON.parse(sock1.sent.at(-1)!).type, 'pause')
    assert.equal(JSON.parse(sock1.sent.at(-1)!).paused, false)
    sock1.receive({ type: 'phase', phase: 'paused' }) // stale pre-unpause frame ignored
    assert.equal(useVoice.getState().phase, 'listening')

    // Host restart close (1012) keeps the microphone alive and auto-reconnects to the new host address with resume: true.
    const micCountBeforeHostRestart = f.tracks.length
    address = replacement
    sock1.close(1012, 'Host closing')
    assert.equal(useVoice.getState().open, true)
    assert.equal(useVoice.getState().phase, 'connecting')
    assert.equal(f.tracks.at(-1)!.stopped, 0, 'microphone stays alive across host restart')
    await new Promise<void>((resolve) => setTimeout(resolve, 300))
    const sock2 = latest()
    assert.notEqual(sock2, sock1)
    assert.equal(f.tracks.length, micCountBeforeHostRestart, 'did not tear down and recreate the mic on host restart')
    await sock2.open()
    assert.equal(JSON.parse(sock2.sent[0]!).resume, true)
    sock2.receive(ready); sock2.receive({ type: 'phase', phase: 'listening' })
    assert.equal(useVoice.getState().phase, 'listening')

    // Window reload handoff preserves active/paused state without sending stop, then restores once after reload.
    useVoice.getState().togglePause()
    assert.equal(prepareVoiceForReload(), true)
    assert.ok(!sock2.sent.some((m) => JSON.parse(m).type === 'stop'), 'reload must not send stop to host')
    // Simulate fresh reloaded window state.
    useVoice.setState({ open: false, phase: 'idle', paused: false })
    assert.equal(restoreVoiceAfterReload(), true)
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    const sock3 = latest()
    await sock3.open()
    const resumedStart = JSON.parse(sock3.sent[0]!)
    assert.equal(resumedStart.type, 'start')
    assert.equal(resumedStart.resume, true)
    assert.equal(resumedStart.paused, true)
    assert.equal(useVoice.getState().paused, true)
    // One-shot: a second restore does nothing.
    assert.equal(restoreVoiceAfterReload(), false)

    // Explicit end clears any reload handoff so reloading after closing never auto-starts voice.
    useVoice.getState().end()
    assert.equal(prepareVoiceForReload(), false)
    assert.equal(restoreVoiceAfterReload(), false)
  } finally {
    useVoice.getState().end(); useVoice.setState(prior, true); hostStore.setState(priorHost, true)
    useView.setState(priorView, true); Socket.made = []; restore.reverse().forEach((undo) => undo()); f.restore()
  }
})

test('mid-session stall watchdog recovers after frames stop flowing and dynamic output-RMS gating blocks speaker echo without blocking loud barge-in', async () => {
  const fixture = audioFixture()
  let interrupts = 0
  const sent: ArrayBuffer[] = []
  const audio = new VoiceAudioEngine({
    onPcmChunk(chunk) { sent.push(chunk) },
    onBargeIn() { interrupts++ },
    captureWatchdogMs: 0,
    stallWatchdogMs: 25,
    micRecoveryRetryMs: 0,
  })
  try {
    await audio.start()
    const ctx1 = Context.latest
    // Deliver one normal frame, which arms the mid-session stall watchdog.
    ctx1.frame(0.1)
    assert.equal(sent.length, 1)

    // Simulate CoreAudio/WKWebView silently stopping capture callbacks mid-call.
    await new Promise<void>((resolve) => setTimeout(resolve, 65))
    assert.ok(Context.made.length >= 2, 'mid-session stall watchdog rebuilt the stalled AudioContext')
    const ctx2 = Context.latest

    // Queue loud 24kHz PCM playback (~0.5 amplitude -> dynamic threshold 0.5 * 0.72 = 0.36).
    const loudOut = new Int16Array(24000).fill(16384)
    sent.length = 0
    audio.enqueuePcm24k(loudOut.buffer)
    // Even during the initial 60ms cushion and active playback, speaker echo at 0.22 stays gated.
    for (let i = 0; i < 6; i++) ctx2.frame(0.22)
    assert.equal(interrupts, 0, 'loud speaker playback raises dynamic threshold to block self-echo')
    assert.equal(sent.length, 0)

    // Clear louder human speech (0.45 > 0.36) for 4 frames still barges in cleanly.
    for (let i = 0; i < 4; i++) ctx2.frame(0.45)
    assert.equal(interrupts, 1, 'clear human speech louder than speaker output still barges in')
    assert.equal(sent.length, 4)
  } finally {
    audio.stop()
    fixture.restore()
  }
})

test('client interrupt gates in-flight pre-interrupt PCM audio and stale speaking phases until the host acks that exact sequence', async () => {
  const f = audioFixture(), storage = memoryStorage()
  const selector = 'http://localhost/?host=5432'
  const restore = [
    override(globalThis, 'location', new URL(selector)),
    override(globalThis, 'sessionStorage', storage),
    override(globalThis, 'WebSocket', Socket),
    override(globalThis, '__HOBKIN_HOST__', () => first),
  ]
  const prior = useVoice.getState(), priorHost = hostStore.getState(), priorView = useView.getState()
  const latest = () => Socket.made.at(-1)!
  const ready = { type: 'ready', model: 'gemini-4-live', thinking: 'medium', voice: 'tars', keySource: 'zshrc' }
  try {
    await useVoice.getState().start()
    const sock = latest(); await sock.open(); sock.receive(ready); sock.receive({ type: 'phase', phase: 'speaking' })
    const ctx = Context.latest

    // Queue initial assistant audio so playback is active.
    sock.receiveBinary(new Int16Array(2400).fill(8000).buffer)
    ctx.currentTime += 0.07

    // Client interrupts -> stamps monotonic seq and flushes playback.
    useVoice.getState().interrupt()
    const sentInterrupt = JSON.parse(sock.sent.at(-1)!) as { type: string; seq?: number }
    assert.equal(sentInterrupt.type, 'interrupt')
    assert.equal(typeof sentInterrupt.seq, 'number')
    assert.equal(useVoice.getState().phase, 'listening')

    // Stale in-flight audio & speaking phase arriving BEFORE the sequenced ack must NOT re-engage playback/echo gate or flip phase!
    sock.receive({ type: 'phase', phase: 'speaking' })
    assert.equal(useVoice.getState().phase, 'listening', 'stale speaking phase ignored while awaiting interrupt ack')
    sock.receiveBinary(new Int16Array(24000).fill(16000).buffer)

    // Unsolicited provider interrupt (no seq) must NOT prematurely clear the gate either.
    sock.receive({ type: 'interrupted' })
    sock.receiveBinary(new Int16Array(24000).fill(16000).buffer)

    // Because stale audio was never enqueued, normal quiet user speech flows straight to host without being echo-gated!
    const sentBeforeMic = sock.sent.length
    ctx.frame(0.05)
    assert.equal(sock.sent.length, sentBeforeMic + 1, 'mic capture remained unbroken after interrupt')

    // Host echoes the exact interrupt sequence ack -> gate clears and new-turn audio plays cleanly.
    sock.receive({ type: 'interrupted', seq: sentInterrupt.seq })
    sock.receive({ type: 'phase', phase: 'speaking' })
    assert.equal(useVoice.getState().phase, 'speaking')
    sock.receiveBinary(new Int16Array(24000).fill(16000).buffer)
    ctx.currentTime += 0.07
    const sentDuringNewPlayback = sock.sent.length
    ctx.frame(0.03)
    assert.equal(sock.sent.length, sentDuringNewPlayback, 'new-turn audio plays normally after interrupt ack')
  } finally {
    useVoice.getState().end(); useVoice.setState(prior, true); hostStore.setState(priorHost, true)
    useView.setState(priorView, true); Socket.made = []; restore.reverse().forEach((undo) => undo()); f.restore()
  }
})
