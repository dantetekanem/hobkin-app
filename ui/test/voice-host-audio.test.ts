import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { useView } from '../src/app/view-store.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { VoiceAudioEngine } from '../src/features/voice/audio.ts'
import { resolveVoiceHostAddress, useVoice } from '../src/features/voice/store.ts'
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
  stopped = 0
  stop() { this.stopped++; this.dispatchEvent(new Event('ended')) }
}

const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} } })
class Context extends EventTarget {
  static latest: Context
  state = 'running'
  currentTime = 0
  sampleRate = 16_000
  destination = node()
  resumes = 0
  processor = { ...node(), onaudioprocess: null as ((e: { inputBuffer: { getChannelData(): Float32Array } }) => void) | null }
  constructor() { super(); Context.latest = this }
  suspend() { this.state = 'suspended'; this.dispatchEvent(new Event('statechange')) }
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
  const ctor = override(globalThis, 'AudioContext', Context)
  const nav = override(globalThis, 'navigator', { mediaDevices: { getUserMedia: async () => {
    const track = new Track(); tracks.push(track)
    return { getTracks: () => [track], getAudioTracks: () => [track] }
  } } })
  return { tracks, restore: () => { nav(); ctor() } }
}

test('suspended audio resumes only when unpaused and the mic reports unexpected disconnection once', async () => {
  const fixture = audioFixture()
  let ends = 0
  const make = () => new VoiceAudioEngine({ onPcmChunk() {}, onMicEnded: () => { ends++ } })
  const audio = make(), intentional = make()
  try {
    await audio.start()
    const ctx = Context.latest
    ctx.suspend(); assert.equal(ctx.resumes, 1)
    audio.setPaused(true); ctx.suspend(); assert.equal(ctx.resumes, 1)
    audio.setPaused(false); assert.equal(ctx.resumes, 2)
    fixture.tracks[0]!.dispatchEvent(new Event('ended'))
    assert.equal(ends, 1); assert.equal(ctx.state, 'closed'); assert.equal(fixture.tracks[0]!.stopped, 1)
    ctx.suspend(); assert.equal(ctx.resumes, 2)
    await intentional.start(); intentional.stop(); assert.equal(ends, 1)
  } finally { audio.stop(); intentional.stop(); fixture.restore() }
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
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: {data: string}) => void) | null = null
  private didClose!: () => void
  closed = new Promise<void>((resolve) => { this.didClose = resolve })
  url: string
  constructor(url: string) { this.url = url; Socket.made.push(this) }
  send(message: string) { this.sent.push(message) }
  close() { this.readyState = 3; this.onclose?.(); this.didClose() }
  receive(message: object) { this.onmessage?.({data: JSON.stringify(message)}) }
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
    await useVoice.getState().retry(); f.tracks.at(-1)!.dispatchEvent(new Event('ended'))
    assert.equal(useVoice.getState().phase, 'error'); assert.equal(useVoice.getState().errorCode, 'network')
    assert.equal(useVoice.getState().error, 'Microphone disconnected. Reconnect your microphone and try again.')
    assert.equal(latest().readyState, 3)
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
