import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createElement, Fragment } from 'react'
import { mountView } from './view-draws.ts'
import { useView } from '../src/app/view-store.ts'
import { openPane, useGrids } from '../src/app/grid-store.ts'
import { gridsFromPairs } from '../src/app/grids.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { agentDraftOf, changeAgentDraft } from '../src/features/work/use-agent-draft.ts'
import { VoiceAudioEngine } from '../src/features/voice/audio.ts'
import { Dictation, insertSpeech, TRANSCRIBED_AUDIO_PREFIX } from '../src/features/voice/dictation.ts'
import { BackgroundDictation } from '../src/features/voice/DictationButton.tsx'
import { resolveDictation, setScreenCaptureBackendForTest, toggleDictation, toggleDictationScreenCapture, useDictation } from '../src/features/voice/dictation-window.ts'
import { screenCapturesOf, takeScreenCaptures, useScreenCaptures } from '../src/features/voice/screen-capture.ts'
import { useChat } from '../src/features/chat/chat-store.ts'
import { localVoiceAgent, prepareVoiceForReload, resolveVoiceHostAddress, restoreVoiceAfterReload, useVoice } from '../src/features/voice/store.ts'
import { rowsOnScreen, showRows } from '../src/features/voice/screen-rows.ts'
import { clearCachedHostAddress, getCachedHostAddress, getLiveHostAddress, hostStore, startHostConnection } from '../src/lib/host/client.ts'
import { memoryStorage } from '../src/features/review/state/memory.ts'
import type { Review } from '#shared/review/types.ts'
import { VOICE_MODEL_DEFAULT } from '#shared/protocol/voice.ts'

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

class Gain {
  value = 1
  private events: { time: number; value: number; ramp: boolean }[] = []
  cancelScheduledValues(time: number) { this.events = this.events.filter(event => event.time < time) }
  setValueAtTime(value: number, time: number) { this.events.push({ time, value, ramp: false }) }
  linearRampToValueAtTime(value: number, time: number) { this.events.push({ time, value, ramp: true }) }
  at(time: number) {
    let prev = { time: 0, value: this.value }
    for (const event of this.events) {
      if (event.time > time) {
        if (!event.ramp) break
        return prev.value + (event.value - prev.value) * (time - prev.time) / (event.time - prev.time)
      }
      prev = event
    }
    return prev.value
  }
}
class GraphNode {
  gain = new Gain()
  outputs = new Set<GraphNode>()
  connect = (dest: GraphNode) => this.outputs.add(dest)
  disconnect = (dest?: GraphNode) => dest ? this.outputs.delete(dest) : this.outputs.clear()
  levelAt(dest: GraphNode, time: number): number {
    if (this === dest) return 1
    let level = 0
    for (const output of this.outputs) level += output.levelAt(dest, time)
    return level * this.gain.at(time)
  }
}
const node = () => new GraphNode()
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
  gains: Gain[] = []
  createGain = () => { const made = node(); this.gains.push(made.gain); return made }
  createAnalyser = node
  createMediaStreamSource = node
  createScriptProcessor() { return this.processor }
  createBuffer(_channels: number, n: number, rate: number) {
    const samples = new Float32Array(n)
    return { duration: n / rate, rate, getChannelData: () => samples }
  }
  playback: { start: number; gain: Gain; sample: (dest: GraphNode, time: number) => number }[] = []
  createBufferSource() {
    let target: GraphNode
    let end = Infinity
    const source = {
      buffer: null as ReturnType<Context['createBuffer']> | null,
      connect(dest: GraphNode) { target = dest },
      start: (start: number) => {
        const buffer = source.buffer!
        this.playback.push({ start, gain: target.gain, sample(dest, time) {
          const index = Math.floor((time - start) * buffer.rate)
          return time >= end ? 0 : (buffer.getChannelData()[index] ?? 0) * target.levelAt(dest, time)
        } })
      },
      stop(time: number) { end = time },
    }
    return source
  }
  sample(dest: GraphNode, time: number) {
    return this.playback.reduce((sum, source) => sum + source.sample(dest, time), 0)
  }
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

test('voice fades at silence, not at each packet boundary, and restarts softly after an underrun', async () => {
  const fixture = audioFixture()
  const audio = new VoiceAudioEngine({ onPcmChunk() {} })
  const packet = new Int16Array(2400).fill(16_384).buffer // 100 ms, nonzero at both edges
  try {
    await audio.start()
    const ctx = Context.latest
    audio.enqueuePcm24k(packet)
    const first = ctx.playback[0]!
    assert.equal(first.gain.at(first.start), 0)
    assert.ok(first.gain.at(first.start + 0.001) > 0 && first.gain.at(first.start + 0.001) < 1)
    assert.equal(first.gain.at(first.start + 0.01), 1)

    ctx.currentTime = first.start + 0.05
    audio.enqueuePcm24k(packet)
    const second = ctx.playback[1]!
    assert.equal(second.start, first.start + 0.1)
    assert.equal(first.gain.at(second.start - 0.001), 1)
    assert.equal(second.gain.at(second.start), 1)
    const end = second.start + 0.1
    assert.ok(second.gain.at(end - 0.001) > 0 && second.gain.at(end - 0.001) < 1)
    assert.equal(second.gain.at(end), 0)

    ctx.currentTime = end + 0.01
    audio.enqueuePcm24k(packet)
    const restart = ctx.playback[2]!
    assert.equal(restart.gain.at(restart.start), 0)
    assert.equal(restart.gain.at(restart.start + 0.01), 1)

    // A packet or an interrupt arriving during the last millisecond must not undo a fade in progress.
    ctx.currentTime = restart.start + 0.099
    const fading = restart.gain.at(ctx.currentTime)
    audio.enqueuePcm24k(packet)
    const late = ctx.playback[3]!
    assert.equal(late.gain.at(ctx.currentTime), fading)
    assert.equal(late.gain.at(late.start), 0)
    assert.equal(late.gain.at(late.start + 0.01), 1)
    ctx.currentTime = late.start + 0.099
    audio.flushOutput()
    assert.equal(late.gain.at(late.start + 0.1), 0)
    audio.enqueuePcm24k(packet)
    const fresh = ctx.playback[4]!
    assert.notEqual(fresh.gain, restart.gain)
    assert.equal(fresh.gain.at(fresh.start + 0.01), 1)
  } finally { audio.stop(); fixture.restore() }
})

/** hobkin talking at an ordinary level: 24 kHz PCM16 with a loudness of about 0.2. */
const talking = (seconds: number) => new Int16Array(24_000 * seconds).fill(6554).buffer

function macAudioFixture(play: () => Promise<void> = async () => {}) {
  const fixture = audioFixture()
  const players: Player[] = []
  class Player extends EventTarget {
    srcObject: unknown = null
    plays = 0
    paused = true
    constructor() { super(); players.push(this) }
    async play() { this.plays++; this.paused = false; await play() }
    pause() { this.paused = true; this.dispatchEvent(new Event('pause')) }
  }
  class MacContext extends Context {
    track = new Track()
    speaker = Object.assign(node(), { stream: { getTracks: () => [this.track], getAudioTracks: () => [this.track] } })
    createMediaStreamDestination() { return this.speaker }
  }
  const undo = [override(globalThis, 'window', Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} })),
    override(globalThis, 'AudioContext', MacContext), override(globalThis, 'Audio', Player)]
  return { players, context: () => { assert.ok(Context.latest instanceof MacContext); return Context.latest },
    restore() { undo.reverse().forEach(reset => reset()); fixture.restore() } }
}

test('Mac voice carries acknowledgement, answer and next turn through a single media output when the context destination is silent', async () => {
  const f = macAudioFixture()
  const mic: ArrayBuffer[] = []
  const audio = new VoiceAudioEngine({ onPcmChunk(chunk) { mic.push(chunk) } })
  try {
    await audio.start()
    const ctx = f.context()
    ctx.frame(0.1)
    assert.equal(mic.length, 1)
    const reply = (level: number) => {
      // Model the one-sample lead-in seen on the wire, then two adjoining PCM packets.
      audio.enqueuePcm24k(new Int16Array(1).buffer)
      for (let i = 0; i < 2; ++i) audio.enqueuePcm24k(new Int16Array(2400).fill(level).buffer)
      for (const offset of [0.09, 0.2]) {
        const time = ctx.currentTime + offset
        assert.equal(ctx.sample(ctx.speaker, time), level / 32768, 'nonzero post-gain sample reaches the media track')
        assert.equal(ctx.sample(ctx.destination, time), 0, 'the same speech must not play twice')
      }
    }
    reply(8192)
    ctx.currentTime += 4
    ctx.frame(0.02)
    reply(-4096)
    audio.flushOutput()
    assert.equal(ctx.sample(ctx.speaker, ctx.currentTime + 0.1), 0, 'interruption clears the pending voice')
    ctx.currentTime += 1
    reply(16384)
    assert.equal(f.players.length, 1)
    const player = f.players[0]!
    assert.equal(player.srcObject, ctx.speaker.stream)
    assert.equal(player.plays, 1)
    assert.equal(player.paused, false)
    audio.stop()
    assert.equal(player.srcObject, null)
    assert.equal(player.paused, true)
    assert.equal(ctx.track.stopped, 1)
  } finally { audio.stop(); f.restore() }
})

test('Mac voice falls back once on play rejection or later media failure and ignores late events', async () => {
  for (const reject of [true, false]) {
    const f = macAudioFixture(async () => { if (reject) throw Error('Playback blocked') })
    const audio = new VoiceAudioEngine({ onPcmChunk() {} })
    try {
      await audio.start()
      const ctx = f.context(), player = f.players[0]!
      assert.ok(player)
      audio.enqueuePcm24k(talking(1))
      if (!reject) assert.ok(ctx.sample(ctx.speaker, 0.1) > 0)
      player.dispatchEvent(new Event('error'))
      player.dispatchEvent(new Event('ended'))
      assert.equal(ctx.sample(ctx.speaker, 0.2), 0)
      assert.equal(ctx.sample(ctx.destination, 0.2), 6554 / 32768)
      assert.equal(ctx.track.stopped, 1)
      assert.equal(player.srcObject, null)
      audio.stop()
      player.dispatchEvent(new Event('error'))
      assert.equal(ctx.sample(ctx.destination, 0.3), 0)
    } finally { audio.stop(); f.restore() }
  }
})

test('Mac voice releases the microphone when its output graph cannot be built', async () => {
  const f = audioFixture()
  const restore = override(globalThis, 'AudioContext', class extends Context {
    createGain = () => { throw Error('Output unavailable') }
  })
  const audio = new VoiceAudioEngine({ onPcmChunk() {} })
  try {
    await assert.rejects(audio.start(), /Output unavailable/)
    assert.equal(f.tracks[0]?.stopped, 1)
    assert.equal(Context.latest.state, 'closed')
  } finally { audio.stop(); restore(); f.restore() }
})

test('Mac voice does not strand the first acknowledgement if the player never starts', async () => {
  const f = macAudioFixture(() => new Promise<void>(() => {}))
  const audio = new VoiceAudioEngine({ onPcmChunk() {}, captureWatchdogMs: 0 })
  const setTimer = globalThis.setTimeout
  let deadline: (() => void) | undefined
  const undo = override(globalThis, 'setTimeout', (callback: () => void, delay: number) => {
    if (delay === 2000) deadline = callback
    return setTimer(callback, delay)
  })
  try {
    const opening = audio.start()
    await new Promise<void>(done => setImmediate(done))
    assert.ok(deadline)
    deadline()
    await opening
    const ctx = f.context()
    audio.enqueuePcm24k(talking(1))
    assert.equal(ctx.sample(ctx.destination, 0.1), 6554 / 32768)
    assert.equal(ctx.sample(ctx.speaker, 0.1), 0)
    assert.equal(ctx.track.stopped, 1)
  } finally { undo(); audio.stop(); f.restore() }
})

test('closing Mac voice while play is pending releases the route; raw note capture never opens a speaker', async () => {
  let reject!: (err: Error) => void
  const f = macAudioFixture(() => new Promise((_, fail) => { reject = fail }))
  const audio = new VoiceAudioEngine({ onPcmChunk() {} })
  const note = new VoiceAudioEngine({ rawRecording: true, onPcmChunk() {} })
  try {
    await note.start(); note.stop()
    assert.equal(f.players.length, 0)
    let ready = false
    const opening = audio.start().then(() => { ready = true })
    await new Promise<void>(done => setImmediate(done))
    const ctx = f.context()
    assert.equal(ready, false, 'do not accept the first acknowledgement before the speaker starts')
    audio.stop()
    await opening
    reject(Error('late rejection'))
    await new Promise<void>(done => setImmediate(done))
    assert.equal(f.players[0]!.srcObject, null)
    assert.equal(ctx.track.stopped, 1)
  } finally { audio.stop(); note.stop(); f.restore() }
})

test('the user talks over hobkin at an ordinary level: its echo is held back, and the first words are not lost', async () => {
  const fixture = audioFixture()
  let interrupts = 0
  const sent: ArrayBuffer[] = []
  const audio = new VoiceAudioEngine({ onPcmChunk(chunk) { sent.push(chunk) }, onBargeIn() { interrupts++ } })
  const loudness = (chunk: ArrayBuffer) => Math.round(new Int16Array(chunk)[0]! / 327.67) / 100
  try {
    await audio.start()
    const ctx = Context.latest
    for (let i = 0; i < 8; ++i) ctx.frame(0.2)
    assert.equal(interrupts, 0)
    assert.equal(sent.splice(0).length, 8)
    for (let i = 0; i < 40; ++i) ctx.frame(0.004)
    sent.length = 0

    audio.enqueuePcm24k(talking(4))
    for (let i = 0; i < 40; ++i) ctx.frame(0.01)
    ctx.frame(0.3); ctx.frame(0.01); ctx.frame(0.01); ctx.frame(0.01)
    assert.deepEqual([interrupts, sent.length], [0, 0], 'neither an echo nor one knock is sent')

    // A soft first sound, then a voice far below the 0.14 that talking over once needed.
    for (const level of [0.02, 0.08, 0.09, 0.03, 0.08, 0.09]) ctx.frame(level)
    assert.equal(interrupts, 1)
    const said = sent.map(loudness)
    assert.deepEqual(said.slice(said.indexOf(0.02)), [0.02, 0.08, 0.09, 0.03, 0.08, 0.09])

    for (let i = 0; i < 5; ++i) ctx.frame(0.08)
    assert.deepEqual([interrupts, sent.length - said.length], [1, 5], 'the rest flows without interrupting again')

    // Esc or a button can stop hobkin before the voice is recognized. What was being said still goes out.
    sent.length = 0
    audio.enqueuePcm24k(talking(4))
    for (let i = 0; i < 30; ++i) ctx.frame(0.01)
    ctx.frame(0.08)
    assert.equal(sent.length, 0)
    audio.flushOutput()
    assert.equal(sent.map(loudness).at(-1), 0.08)
    assert.equal(interrupts, 1)

    // hobkin's last sound still rings for a moment. A word begun then is kept too.
    sent.length = 0
    audio.enqueuePcm24k(talking(0.1))
    ctx.currentTime += 0.2
    ctx.frame(0.01)
    assert.equal(sent.length, 0)
    ctx.currentTime += 0.15
    ctx.frame(0.07); ctx.currentTime += 0.2; ctx.frame(0.07)
    assert.deepEqual([interrupts, sent.map(loudness).filter((level) => level === 0.07).length], [1, 2])
  } finally { audio.stop(); fixture.restore() }
})

test('hobkin turns itself down to hear whether a sound is its own echo, and turns back up when it is', async () => {
  const fixture = audioFixture()
  let interrupts = 0
  const sent: ArrayBuffer[] = []
  const audio = new VoiceAudioEngine({ onPcmChunk(chunk) { sent.push(chunk) }, onBargeIn() { interrupts++ } })
  try {
    await audio.start()
    const ctx = Context.latest
    const volume = ctx.gains[0]!
    const echoing = (frames: number) => {
      let lowest = 1
      for (let i = 0; i < frames; ++i) {
        const now = volume.at(ctx.currentTime)
        lowest = Math.min(lowest, now)
        ctx.frame(0.2 * 0.6 * now)
      }
      return lowest
    }
    audio.enqueuePcm24k(talking(8))
    assert.equal(echoing(50), 0.25)
    assert.deepEqual([interrupts, sent.length, volume.at(ctx.currentTime)], [0, 0, 1])
    assert.equal(echoing(50), 1, 'it asks once, then knows this room')

    // The same loudness from a person stays when hobkin turns down.
    for (let i = 0; i < 12 && interrupts === 0; ++i) ctx.frame(0.25)
    assert.equal(interrupts, 1)
    assert.ok(sent.length >= 8)
    assert.equal(volume.at(ctx.currentTime + 1), 1, 'the next reply is not left quiet')
  } finally { audio.stop(); fixture.restore() }
})

test('long dictation transcribes in order across pauses, stops the mic before the last result and keeps every word editable', async () => {
  const f = audioFixture()
  const clips: number[] = [], words: string[] = []
  const results: ((text: string) => void)[] = []
  const session = new Dictation({
    ready: async () => {},
    transcribe: async (audio) => {
      clips.push(audio.byteLength)
      return new Promise<string>(resolve => results.push(resolve))
    },
    insert: text => { words.push(text) },
    changed() {},
  })
  try {
    await session.start()
    const ctx = Context.latest
    const speak = (seconds: number, level: number) => {
      for (let i = 0; i < seconds * 25; ++i) ctx.frame(level)
    }
    speak(15, 0.1); speak(1, 0)
    assert.equal(clips.length, 1, 'a pause yields an interim transcript without ending the recording')
    assert.equal(session.phase, 'recording')
    speak(35, 0.1)
    session.stop()
    assert.equal(f.tracks[0]!.stopped, 1)
    assert.equal(session.phase, 'transcribing')
    assert.equal(clips.length, 1, 'only one request at a time')
    for (const text of ['Start.', 'Middle.', 'End.']) {
      results.shift()!(text)
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    assert.equal(clips.reduce((a, b) => a + b, 0), 51 * 32_000)
    assert.ok(clips.every(bytes => bytes <= 30 * 32_000))
    assert.deepEqual(words, ['Start.', 'Middle.', 'End.'])
    assert.equal(session.phase, 'idle')
  } finally { session.discard(); f.restore() }
})

test('slow transcription stops capture at four outstanding clips without losing the uncut tail', async () => {
  const f = audioFixture(), words: string[] = []
  let release!: () => void
  const busy = new Promise<void>(done => { release = done })
  let total = 0
  const session = new Dictation({
    ready: async () => {},
    transcribe: async audio => { await busy; total += audio.byteLength; return 'word' },
    insert: text => { words.push(text) }, changed() {},
  })
  try {
    await session.start()
    // Force quietest-frame splits one second before the end of each 28 s interval.
    let frames = 0
    while (session.phase === 'recording' && frames < 120 * 25) {
      Context.latest.frame(++frames % (27 * 25) === 0 ? 0 : 0.1)
    }
    assert.equal(session.phase, 'transcribing')
    assert.equal(f.tracks[0]!.stopped, 1)
    release()
    await new Promise<void>(done => setImmediate(done))
    assert.equal(session.phase, 'idle')
    assert.equal(total, frames * 1280)
    assert.equal(words.length, 5)
  } finally { release(); session.discard(); f.restore() }
})

test('dictation prefixes transcribed audio once, preserves in-flight edits, replaces only the initial selection and continues before the suffix', () => {
  const empty = { text: '', start: 0, end: 0 }
  const spoken = insertSpeech(empty, '', '  Hello world.  ')
  assert.equal(spoken.text, `${TRANSCRIBED_AUDIO_PREFIX} Hello world.`)
  assert.equal(insertSpeech(spoken, spoken.text, 'Next clip.').text, `${TRANSCRIBED_AUDIO_PREFIX} Hello world. Next clip.`)
  assert.equal(insertSpeech(empty, '', '   ').text, '')
  const resumed = insertSpeech({ text: spoken.text, start: spoken.text.length, end: spoken.text.length }, spoken.text, 'Second session.')
  assert.equal(resumed.text, `${TRANSCRIBED_AUDIO_PREFIX} Hello world. Second session.`)

  const selection = { text: 'Before here after', start: 7, end: 11 }
  const first = insertSpeech(selection, selection.text, '  one  ')
  assert.equal(first.text, `Before ${TRANSCRIBED_AUDIO_PREFIX} one after`)
  assert.equal(insertSpeech(first, first.text, 'two.').text, `Before ${TRANSCRIBED_AUDIO_PREFIX} one two. after`)
  assert.equal(insertSpeech(first, 'I edited this!', 'two.').text, `I edited this! ${TRANSCRIBED_AUDIO_PREFIX} two.`)
  assert.equal(insertSpeech(selection, 'Draft\n', 'Next line.').text, `Draft\n${TRANSCRIBED_AUDIO_PREFIX} Next line.`)
  assert.equal(insertSpeech(selection, '', 'a'.repeat(40_000)).text.length, `${TRANSCRIBED_AUDIO_PREFIX} `.length + 40_000)
})

test('dictation can be stopped during startup, retries the same clip without reopening the mic and ignores discarded results', async () => {
  const f = audioFixture(), words: string[] = []
  let ready!: () => void, resolve!: (text: string) => void
  const clips: ArrayBuffer[] = []
  const session = () => new Dictation({
    ready: () => new Promise<void>(done => { ready = done }),
    transcribe: async audio => {
      clips.push(audio)
      if (clips.length === 1) throw new Error('offline')
      return new Promise<string>(done => { resolve = done })
    },
    insert(text) { words.push(text) }, changed() {},
  })
  const cancelled = session(), recording = session(), silent = session()
  try {
    const opening = cancelled.start()
    cancelled.stop(); ready(); await opening
    assert.equal(f.tracks.length, 0)
    const waiting = recording.start()
    ready(); await waiting
    for (let i = 0; i < 25; i++) Context.latest.frame(0.1)
    recording.stop()
    await new Promise<void>(done => setImmediate(done))
    assert.equal(recording.phase, 'retry')
    assert.equal(f.tracks[0]!.stopped, 1)
    recording.retry()
    assert.equal(clips.length, 2)
    assert.equal(clips[0], clips[1])
    assert.equal(f.tracks.length, 1)
    recording.discard()
    resolve('Must not enter a new draft.')
    await new Promise<void>(done => setImmediate(done))
    assert.deepEqual(words, [])
    const starting = silent.start()
    ready(); await starting
    for (let i = 0; i < 25; i++) Context.latest.frame(0)
    silent.stop()
    assert.equal(clips.length, 2)
    assert.equal(silent.phase, 'idle')
  } finally { cancelled.discard(); recording.discard(); silent.discard(); f.restore() }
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

test('trusted V and the mic keep dictating into the original draft across screen changes over local HTTP', async () => {
  const f = audioFixture(), home = '/fixture-home', id = 'acbd1234', agent = `hobkin:${id}`
  const grids = useGrids.getState(), other = 'hobkin:dcba4321'
  const pair = gridsFromPairs([{ first: agent, second: other, axis: 'row' }])
  const requests: string[] = []
  let releaseText!: () => void
  const text = new Promise<void>(done => { releaseText = done })
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/voice/dictation')
    assert.equal(req.headers.authorization, `Bearer ${first.token}`)
    assert.equal(req.headers['x-hobkin-home'], encodeURIComponent(home))
    requests.push(req.method!)
    if (req.method === 'HEAD') return res.writeHead(204).end()
    assert.equal(req.headers['content-type'], 'application/octet-stream')
    let bytes = 0
    for await (const chunk of req) bytes += chunk.length
    assert.equal(bytes, 32_000)
    await text
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'Write this.' }))
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = `ws://127.0.0.1:${address.port}`
  const prior = useVoice.getState(), host = hostStore.getState(), view = useView.getState(), chat = useChat.getState()
  const restore = [override(globalThis, 'location', new URL(`http://localhost/?host=${address.port}`)), override(globalThis, 'sessionStorage', memoryStorage()),
    override(globalThis, 'WebSocket', Socket), override(globalThis, '__HOBKIN_HOST__', () => ({ ...first, url }))]
  const window = new EventTarget()
  let mounted = true
  const input = { getClientRects: () => mounted ? [{}] : [], closest: () => null, selectionStart: 5, selectionEnd: 5 }
  const events = Object.assign(new EventTarget(), { hidden: false, defaultView: window, activeElement: null,
    querySelectorAll: () => [], querySelector: () => mounted ? input : null })
  const page = events as unknown as Document
  const hide = (hidden: boolean) => {
    events.hidden = hidden
    events.dispatchEvent(new Event('visibilitychange'))
  }
  const phase = (expected: string) => new Promise<void>(done => {
    if (useDictation.getState().phase === expected) return done()
    const off = useDictation.subscribe(state => { if (state.phase === expected) { off(); done() } })
  })
  const release = startHostConnection()
  let main: Socket | undefined
  try {
    await new Promise<void>(done => setImmediate(done))
    main = Socket.made.at(-1)!
    await main.open()
    main.receive({ type: 'hello', home, protocol: 1, owner: { state: 'live' }, signIn: { status: 'signed-in' }, models: null })
    const hobkin = { id, title: 'Fixture agent', cwd: '/fixture', engine: { kind: 'tier', tier: 'mid' }, state: 'waiting', turns: 0,
      run: null, last: null, waiting: null, createdAt: '' } as const
    hostStore.setState({ snapshotReady: true, snapshot: { connection: 'connected', hobkins: [hobkin, { ...hobkin, id: 'dcba4321' }] } })
    useView.setState({ screen: 'agent', openAgent: agent, veil: null, spotlight: false })
    useGrids.setState({ grids: pair })
    useVoice.setState({ open: false, enabled: false })
    changeAgentDraft(agent, 'Draft')
    assert.equal(toggleDictation(agent, new Event('click'), page), false)
    assert.equal(toggleDictation(other, 'native', page), false, 'ignore a shortcut sent to the previously focused pane')
    assert.equal(toggleDictation(agent, { isTrusted: true }, page), true)
    await phase('recording')
    const recording = useDictation.getState()
    assert.equal(typeof recording.startedAt, 'number')
    for (let i = 0; i < 10; ++i) Context.latest.frame(0.1)
    restore.push(override(globalThis, 'window', window), override(navigator, 'userAgent', 'test'), override(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true))
    const { AgentPane } = await import('../src/features/hobkins/HobkinScreen.tsx')
    class NoLayoutObserver { observe() {} disconnect() {} unobserve() {} }
    restore.push(override(globalThis, 'ResizeObserver', NoLayoutObserver), override(globalThis, 'MutationObserver', NoLayoutObserver),
      override(globalThis, 'requestAnimationFrame', () => 1), override(globalThis, 'cancelAnimationFrame', () => {}))
    const controls = await mountView(() => {
      Object.assign(document, { documentElement: document.body, visibilityState: 'visible' })
      const here = useView(s => s.screen === 'agent')
      return createElement(Fragment, null,
        here && createElement(AgentPane, { agent }),
        here && createElement(AgentPane, { agent: other }),
        createElement(BackgroundDictation, { mainCovered: false }))
    }, true)
    try {
      const socket = main
      await controls.change(() => {
        for (const line of socket.sent) {
          const request = JSON.parse(line)
          if (request.name === 'hobkin.read') socket.receive({
            type: 'result', id: request.id, ok: true, value: { hobkin: { ...hobkin, id: request.args.id }, turns: [] },
          })
        }
      })
      assert.ok(controls.container.querySelector(`textarea[data-dictation="${agent}"]`))
      assert.ok(controls.container.querySelector(`textarea[data-dictation="${other}"]`))
      await controls.change(() => openPane(other))
      assert.equal(useView.getState().openAgent, other)
      assert.equal(controls.container.querySelectorAll('button[aria-label="Stop dictation"]').length, 1, 'no floating duplicate while the owner is visible')
      assert.ok(controls.container.querySelector('button[aria-label="Dictate with Hex"][disabled]'))
      assert.equal(toggleDictation(other, { isTrusted: true }, page), false, 'the other mic cannot take over')
      mounted = false
      await controls.change(() => useView.getState().openMenuScreen('home'))
      assert.equal(f.tracks[0]!.stopped, 0, 'unmounting the original mic button must not close the microphone')
      assert.match(controls.container.querySelector('[role="status"]')!.textContent, /Fixture agent/)
      assert.equal(useDictation.getState().target, agent)
      assert.equal(useDictation.getState().startedAt, recording.startedAt, 'navigation does not restart the timer')
      assert.equal(toggleDictation('main', { isTrusted: true }, page), false, 'another composer cannot take over')
      for (let i = 0; i < 15; ++i) Context.latest.frame(0.1)
      const stop = controls.container.querySelector('button[aria-label="Stop dictation"]')
      assert.ok(stop)
      await controls.change(() => stop.click())
    } finally { await controls.unmount() }
    assert.equal(f.tracks.length, 1)
    assert.equal(f.tracks[0]!.stopped, 1)
    changeAgentDraft(agent, 'Edited')
    releaseText()
    await phase('idle')
    assert.equal(agentDraftOf(agent), `Edited ${TRANSCRIBED_AUDIO_PREFIX} Write this.`)
    assert.equal(useChat.getState().draft.text, chat.draft.text)
    assert.equal(agentDraftOf(other), '')
    useGrids.setState(grids, true)

    mounted = true
    assert.equal(toggleDictation('main', 'native', page), true)
    // Navigate before the local readiness check returns, with the original input gone.
    mounted = false
    useView.setState({ screen: 'agent', openAgent: agent })
    assert.equal(useDictation.getState().phase, 'starting')
    await phase('recording')
    useView.getState().openSpotlight()
    useView.getState().closeSpotlight()
    hide(true)
    assert.equal(useDictation.getState().phase, 'recording', 'switching desktops is not a window unload')
    hide(false)
    assert.equal(useDictation.getState().target, 'main')
    assert.equal(f.tracks[1]!.stopped, 0)
    for (let i = 0; i < 25; ++i) Context.latest.frame(0.1)
    useVoice.setState({ open: true })
    assert.equal(f.tracks[1]!.stopped, 1, 'opening E releases the dictation mic')
    await phase('idle')
    assert.equal(useChat.getState().draft.text, `${TRANSCRIBED_AUDIO_PREFIX} Write this.`)
    assert.equal(useChat.getState().outbox, chat.outbox)
    assert.equal(Socket.made.at(-1), main)
    assert.deepEqual(requests, ['HEAD', 'POST', 'HEAD', 'POST'])

    useVoice.setState({ open: false })
    mounted = true
    hide(true)
    assert.equal(toggleDictation(agent, 'native', page), false, 'a hidden window cannot start dictation')
    hide(false)
    // The main input is still usable beside an agent until a split covers it.
    assert.equal(toggleDictation('main', { isTrusted: true }, page), true)
    await phase('recording')
    assert.equal(useDictation.getState().target, 'main')
    useChat.getState().change({ type: 'editor-toggled' })
    assert.equal(f.tracks[2]!.stopped, 1, 'the mic cannot stay open behind the full editor')
    await phase('idle')
    useChat.getState().change({ type: 'editor-toggled' })

    assert.equal(toggleDictation(agent, 'native', page), true)
    await phase('recording')
    for (let i = 0; i < 25; ++i) Context.latest.frame(0.1)
    hostStore.setState({ home: '/different-home' })
    assert.equal(f.tracks[3]!.stopped, 1)
    await phase('retry')
    assert.equal(agentDraftOf(agent), `Edited ${TRANSCRIBED_AUDIO_PREFIX} Write this.`)
    assert.deepEqual(requests.slice(4), ['HEAD', 'HEAD'], 'a changed home cannot receive the old recording')
    resolveDictation(agent, 'discard')
    hostStore.setState({ home })

    useGrids.setState({ grids: pair })
    openPane(other)
    assert.equal(toggleDictation(other, 'native', page), true)
    await phase('recording')
    assert.equal(useDictation.getState().target, other)
    useView.getState().openMenuScreen('home')
    assert.equal(toggleDictation('main', 'native', page), true, 'the shortcut stops it from Home')
    assert.equal(f.tracks[4]!.stopped, 1)

    assert.equal(toggleDictation('main', 'native', page), true)
    await phase('recording')
    window.dispatchEvent(new Event('pagehide'))
    assert.equal(f.tracks[5]!.stopped, 1, 'unloading the window still releases the microphone')
    assert.equal(useDictation.getState().phase, 'idle')

    assert.equal(toggleDictation('main', 'native', page), true)
    hide(true)
    assert.equal(useDictation.getState().phase, 'idle', 'a pending microphone cannot open in a hidden window')
  } finally {
    useGrids.setState(grids, true)
    releaseText(); release(); await main?.closed
    server.close(); changeAgentDraft(agent, '')
    useDictation.setState({ target: null, phase: 'idle', screenCapture: false, screenCaptureId: null, armedScreenCapture: {} }, true)
    useVoice.setState(prior, true); hostStore.setState(host, true); useView.setState(view, true); useChat.setState(chat, true)
    Socket.made = []; restore.reverse().forEach(undo => undo()); f.restore()
  }
})

test('Shift+Ctrl+Cmd+V and composer toggle drive screen-captured dictation, mid-recording pause/resume, finalize, and discard', async () => {
  const f = audioFixture(), storage = memoryStorage(), home = '/fixture/home'
  const id = '1234abcd', agent = `hobkin:${id}`
  const server = createServer((req, res) => {
    if (req.method === 'HEAD') return void res.writeHead(204).end()
    req.resume()
    req.once('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'Look at this panel.' })))
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port
  const address = { url: `ws://127.0.0.1:${port}`, token: 'sc-token' }
  const restore = [override(globalThis, 'location', new URL(`http://localhost/?host=${port}`)), override(globalThis, 'sessionStorage', storage),
    override(globalThis, 'WebSocket', Socket), override(globalThis, '__HOBKIN_HOST__', () => address)]
  const prior = useVoice.getState(), host = hostStore.getState(), view = useView.getState(), chat = useChat.getState()
  const events = Object.assign(new EventTarget(), { hidden: false })
  const win = Object.assign(new EventTarget(), { requestAnimationFrame: (fn: FrameRequestCallback) => (fn(0), 0) })
  const input = {
    value: '', selectionStart: 0, selectionEnd: 0, readOnly: false, disabled: false, scrollHeight: 0, scrollTop: 0,
    getClientRects: () => [{}], closest: () => null, matches: () => false, setSelectionRange() {},
  }
  const page = Object.assign(events, {
    activeElement: null, defaultView: win,
    querySelector: (selector: string) => selector.startsWith('textarea[data-dictation=') ? input : null,
    querySelectorAll: () => [],
  }) as unknown as Document
  const phase = (expected: string) => new Promise<void>(done => {
    if (useDictation.getState().phase === expected) return done()
    const off = useDictation.subscribe(state => { if (state.phase === expected) { off(); done() } })
  })

  const ops: string[] = []
  let seq = 0
  let failPermission = false
  setScreenCaptureBackendForTest({
    supported: () => true,
    syncCleanup: (minutes) => { ops.push(`cleanup:${minutes}`) },
    start: async (fps, offsetMs) => {
      if (failPermission) throw Error('PERMISSION_DENIED: Screen Recording permission is required')
      const capId = `20261217-091022-0000000${++seq}`
      ops.push(`start:${capId}:${fps}:${offsetMs}`)
      return { id: capId, dir: `/tmp/${capId}`, framesDir: `/tmp/${capId}/screenshots`, fps }
    },
    pause: async (capId) => {
      ops.push(`pause:${capId}`)
      return { id: capId, active: true, paused: true, frameCount: 3, limitReached: false, lastError: null }
    },
    resume: async (capId, fps) => {
      ops.push(`resume:${capId}:${fps}`)
      return { id: capId, active: true, paused: false, frameCount: 3, limitReached: false, lastError: null }
    },
    finalize: async (capId, segments, durationMs) => {
      ops.push(`finalize:${capId}:${segments.length}:${durationMs}`)
      return { id: capId, metadataPath: `/tmp/${capId}/metadata.txt`, framesDir: `/tmp/${capId}/screenshots`, frameCount: 5, durationMs, limitReached: false }
    },
    release: (capId, deleteNow) => { ops.push(`release:${capId}:${deleteNow}`) },
  })

  const release = startHostConnection()
  let main: Socket | undefined
  try {
    await new Promise<void>(done => setImmediate(done))
    main = Socket.made.at(-1)!
    await main.open()
    main.receive({ type: 'hello', home, protocol: 1, owner: { state: 'live' } })
    const hobkin = { id, title: 'Screen agent', cwd: '/fixture', engine: { kind: 'tier', tier: 'mid' }, state: 'waiting', turns: 0,
      run: null, last: null, waiting: null, createdAt: '' } as const
    hostStore.setState({ snapshotReady: true, snapshot: { connection: 'connected', hobkins: [hobkin] } })
    useView.setState({ screen: 'agent', openAgent: agent, veil: null, spotlight: false })
    useVoice.setState({ open: false, enabled: false })
    changeAgentDraft(agent, '')

    // 1. Shift+Ctrl+Cmd+V starts with screen capture ON, second Shift+Ctrl+Cmd+V pauses/resumes, Ctrl+Cmd+V stops and attaches chip.
    assert.equal(toggleDictation(agent, 'native', page, { screenCapture: true }), true)
    await phase('recording')
    assert.equal(useDictation.getState().screenCapture, true)
    assert.equal(toggleDictation(agent, 'native', page, { screenCapture: true }), true)
    await new Promise<void>(done => setTimeout(done, 10))
    assert.equal(useDictation.getState().phase, 'recording', 'Shift+Ctrl+Cmd+V pauses screen capture without stopping dictation')
    assert.equal(useDictation.getState().screenCapture, false)
    assert.equal(toggleDictation(agent, 'native', page, { screenCapture: true }), true)
    await new Promise<void>(done => setTimeout(done, 10))
    assert.equal(useDictation.getState().screenCapture, true)
    for (let i = 0; i < 12; ++i) Context.latest.frame(0.1)
    assert.equal(toggleDictation(agent, 'native', page, { screenCapture: false }), true)
    await phase('idle')
    const attached = screenCapturesOf(useScreenCaptures.getState(), agent)
    assert.equal(attached.length, 1)
    assert.equal(attached[0]!.frameCount, 5)
    assert.equal(screenCapturesOf(useScreenCaptures.getState(), 'main').length, 0)
    takeScreenCaptures(agent)

    // 2. Pre-recording composer toggle arms normal Ctrl+Cmd+V once, then resets back to false.
    assert.equal(toggleDictationScreenCapture(agent, { isTrusted: true }), true)
    assert.equal(useDictation.getState().armedScreenCapture[agent], true)
    assert.equal(toggleDictation(agent, 'native', page), true)
    await phase('recording')
    assert.equal(useDictation.getState().armedScreenCapture[agent], undefined, 'armed toggle resets so next Ctrl+Cmd+V defaults to false')
    assert.equal(useDictation.getState().screenCapture, true)
    win.dispatchEvent(new Event('pagehide'))
    await phase('idle')
    await new Promise<void>(done => setTimeout(done, 10))
    assert.ok(ops.some(op => op.startsWith('release:20261217-091022-00000002:true')), 'discard immediately deletes capture')

    // 3. Permission denied degrades cleanly to audio-only dictation with a clear notice.
    failPermission = true
    assert.equal(toggleDictation(agent, 'native', page, { screenCapture: true }), true)
    await phase('recording')
    assert.equal(useDictation.getState().screenCapture, false)
    assert.match(useDictation.getState().screenCaptureNotice ?? '', /Screen Recording permission/)
    assert.equal(toggleDictation(agent, 'native', page), true)
    await phase('idle')
  } finally {
    setScreenCaptureBackendForTest(null)
    takeScreenCaptures(agent); takeScreenCaptures('main')
    release(); await main?.closed
    server.close(); changeAgentDraft(agent, '')
    useDictation.setState({ target: null, phase: 'idle', screenCapture: false, screenCaptureId: null, armedScreenCapture: {} }, true)
    useVoice.setState(prior, true); hostStore.setState(host, true); useView.setState(view, true); useChat.setState(chat, true)
    Socket.made = []; restore.reverse().forEach(undo => undo()); f.restore()
  }
})

test('Voice over requires trusted activation and matching ready, and never sends general context', async () => {
  const f = audioFixture(), storage = memoryStorage()
  const restore = [override(globalThis, 'location', new URL('http://localhost/?host=5432')), override(globalThis, 'sessionStorage', storage),
    override(globalThis, 'WebSocket', Socket), override(globalThis, '__HOBKIN_HOST__', () => first)]
  const prior = useVoice.getState(), priorHost = hostStore.getState(), priorView = useView.getState()
  const voice = useVoice.getState
  const id = 'acbd1234', home = '/fixture-home', gesture = { isTrusted: true }
  const receive = (socket: Socket, type: string, data: object = {}) => socket.receive({ type, ...data })
  const agent = { id, title: 'Fixture agent', cwd: '/fixture', engine: { kind: 'tier', tier: 'mid' }, state: 'waiting', turns: 0,
    run: null, last: null, waiting: null, createdAt: '' } as const
  const ready = { model: 'fixture-model', thinking: 'low', voice: 'tars', keySource: 'proxy' }
  const priorGrids = useGrids.getState()
  const release = startHostConnection()
  try {
    await new Promise<void>((done) => setImmediate(done))
    const main = Socket.made.at(-1)!
    await main.open()
    main.receive({ type: 'hello', home, protocol: 1, owner: { state: 'live' } })
    hostStore.setState((host) => ({ snapshotReady: true, snapshot: { ...host.snapshot, connection: 'connected', hobkins: [agent] } }))
    useView.setState({ screen: 'agent', openAgent: `hobkin:${id}`, veil: null, spotlight: false, openReview: 'fixture-review' })
    useVoice.setState({ configLoaded: true, enabled: true, configHostEpoch: hostStore.getState().epoch })

    const target = `hobkin:${id}`
    const toggle = () => voice().toggleAgent(target, gesture)
    await voice().toggleAgent(target, new Event('keydown'))
    await voice().toggleAgent('hobkin:dcba4321', 'native')
    await voice().toggleAgent('job:1234', 'native')
    await voice().toggleAgent(id, gesture)
    useVoice.setState({ enabled: false })
    await toggle()
    useVoice.setState({ enabled: true })
    assert.equal(Socket.made.at(-1), main)
    assert.equal(f.tracks.length, 0)
    const host = hostStore.getState()
    const worker = { name: 'fixture-worker', workerId: '00000000-0000-0000-0000-000000000000', pairedAt: new Date(0).toISOString(), pairingId: 'a'.repeat(64) }
    for (const unavailable of [{ ...agent, origin: 'dream' }, { ...agent, mode: 'autoresearch' }, { ...agent, machine: worker }, { ...agent, subagentMachine: worker }] as const) {
      assert.equal(localVoiceAgent({ ...host, snapshot: { ...host.snapshot, hobkins: [unavailable] } }, id), undefined)
    }

    changeAgentDraft(target, 'An unfinished thought')
    await voice().toggleAgent(target, 'native')
    const viaBrowser = Socket.made.at(-1)!
    await viaBrowser.open()
    assert.equal(voice().agent?.id, id)
    await voice().toggleAgent(target, new Event('keydown'))
    await voice().toggleAgent('hobkin:dcba4321', 'native')
    assert.equal(voice().agent?.id, id, 'untrusted and stale shortcuts cannot end a call')
    await voice().toggleAgent(target, gesture)
    assert.equal(voice().agent, null)
    assert.equal(viaBrowser.readyState, 3)
    assert.equal(agentDraftOf(target), 'An unfinished thought')
    assert.ok(!viaBrowser.sent.some(line => line.includes(agentDraftOf(target))))
    changeAgentDraft(target, '')

    await voice().toggleAgent(target, gesture)
    const wrong = Socket.made.at(-1)!
    await wrong.open()
    assert.equal(voice().open, false, 'no general overlay or CLI surface')
    assert.deepEqual(JSON.parse(wrong.sent[0]!), { type: 'startAgent', agentId: id, readback: 'brief', model: VOICE_MODEL_DEFAULT, voice: 'tars' })
    Context.latest.frame(0.04)
    receive(wrong, 'phase', { phase: 'speaking' })
    receive(wrong, 'agentLine', { agentId: id, kind: 'sent', text: 'unconfirmed' })
    assert.equal(voice().phase, 'connecting')
    assert.equal(wrong.sent.length, 1, 'no microphone frames before matching ready')
    assert.equal(voice().agent?.lines.length, 0)
    receive(wrong, 'ready', { ...ready, agentId: 'other' })
    assert.equal(wrong.readyState, 3)
    assert.equal(voice().phase, 'error')
    assert.equal(f.tracks.at(-1)!.stopped, 1)

    await toggle() // dismiss the failed connection
    await toggle()
    const oldHost = Socket.made.at(-1)!
    await oldHost.open()
    receive(oldHost, 'ready', ready)
    assert.equal(oldHost.readyState, 3, 'missing id must also fail closed')
    assert.equal(voice().phase, 'error')

    await toggle()
    const setTimer = globalThis.setTimeout
    let readyDeadline: (() => void) | undefined
    const undoTimer = override(globalThis, 'setTimeout', (callback: () => void, delay?: number) => {
      if (delay === 30_000) readyDeadline = callback
      return setTimer(callback, delay)
    })
    await toggle().finally(undoTimer)
    const silentOldHost = Socket.made.at(-1)!
    await silentOldHost.open()
    assert.ok(readyDeadline, 'the agent handshake has a deadline even without a close or error')
    readyDeadline()
    assert.equal(silentOldHost.readyState, 3)
    assert.equal(voice().phase, 'error')
    assert.equal(Socket.made.at(-1), silentOldHost, 'no silent fallback or reconnect')

    await toggle()
    await toggle()
    const socket = Socket.made.at(-1)!
    await socket.open()
    receive(socket, 'ready', { ...ready, agentId: id })
    receive(socket, 'phase', { phase: 'listening' })
    voice().readAgentReply()
    assert.deepEqual(JSON.parse(socket.sent.at(-1)!), { type: 'readAgentReply' }, 'the host may have a reply from before this voice session')
    Context.latest.frame(0.04)
    assert.match(socket.sent.at(-1)!, /^\[binary:/)
    receive(socket, 'navigate', { screen: 'review', reviewId: 'other' })
    assert.equal(useView.getState().openAgent, `hobkin:${id}`)
    receive(socket, 'transcript', { role: 'user', text: 'user words', final: true })
    receive(socket, 'transcript', { role: 'assistant', text: 'local explanation', final: true })
    receive(socket, 'tool', { id: '1', name: 'send_to_agent', status: 'done', summary: 'not a receipt' })
    receive(socket, 'agentLine', { agentId: 'other', kind: 'reply', text: 'foreign reply' })
    receive(socket, 'agentLine', { agentId: id, kind: 'queued', text: 'actual queued message' })
    receive(socket, 'agentLine', { agentId: id, kind: 'sent', text: 'actual sent message' })
    receive(socket, 'agentLine', { agentId: id, kind: 'reply', text: 'actual agent reply' })
    receive(socket, 'agentLine', { agentId: id, kind: 'error', text: 'redacted agent error' })
    assert.deepEqual(voice().agent?.lines.map(({ kind, text }) => [kind, text]), [
      ['user', 'user words'], ['explanation', 'local explanation'], ['queued', 'actual queued message'],
      ['sent', 'actual sent message'], ['reply', 'actual agent reply'], ['error', 'redacted agent error'],
    ])
    voice().setAgentReadback('full')
    voice().readAgentReply()
    assert.deepEqual(socket.sent.slice(-2).map((raw) => JSON.parse(raw)), [{ type: 'agentReadback', readback: 'full' }, { type: 'readAgentReply' }])
    receive(socket, 'agentReadback', { agentId: 'other', readback: 'full' })
    assert.equal(voice().agent?.readback, 'brief')
    receive(socket, 'agentReadback', { agentId: id, readback: 'full' })
    assert.equal(voice().agent?.readback, 'full')
    for (let i = 0; i < 30; ++i) receive(socket, 'agentLine', { agentId: id, kind: 'reply', text: 'a'.repeat(12_000) })
    assert.equal(voice().agent?.lines.length, 24)
    assert.ok(voice().agent?.lines.every(({ text }) => text.length <= 4_000))
    voice().togglePause()
    assert.equal(voice().phase, 'paused')
    voice().togglePause()
    voice().interrupt()
    assert.equal(JSON.parse(socket.sent.at(-1)!).type, 'interrupt')

    useView.setState({ openAgent: 'hobkin:deadbeef' })
    assert.equal(socket.readyState, 3, 'voice ends as soon as another agent is chosen')
    assert.equal(voice().agent, null)
    useView.setState({ openAgent: `hobkin:${id}` })
    await toggle()
    const inGrid = Socket.made.at(-1)!
    useGrids.setState({ grids: gridsFromPairs([{ first: `hobkin:${id}`, second: 'hobkin:deadbeef', axis: 'row' }]) })
    assert.equal(inGrid.readyState, 3, 'joining a grid hides the single-agent controls and ends voice immediately')
    assert.equal(voice().agent, null)
    await toggle()
    assert.equal(Socket.made.at(-1), inGrid, 'cannot start under a grid')
    useGrids.setState(priorGrids, true)

    await toggle()
    const hostChanged = Socket.made.at(-1)!
    hostStore.setState(({ epoch }) => ({ epoch: epoch + 1 }))
    assert.equal(hostChanged.readyState, 3, 'main host identity is pinned')
    assert.equal(voice().agent, null)
    useVoice.setState({ configHostEpoch: hostStore.getState().epoch })
    await toggle()
    const endedByVoice = Socket.made.at(-1)!
    await endedByVoice.open()
    receive(endedByVoice, 'ready', { ...ready, agentId: id })
    receive(endedByVoice, 'navigate', { action: 'close-voice' })
    assert.equal(voice().agent, null)
    assert.equal(endedByVoice.readyState, 3)
    assert.equal(useView.getState().openAgent, target)
    await toggle()
    const reloading = Socket.made.at(-1)!
    await reloading.open()
    assert.equal(prepareVoiceForReload(), false)
    assert.equal(reloading.readyState, 3)
    assert.equal(restoreVoiceAfterReload(), false)
  } finally {
    changeAgentDraft(`hobkin:${id}`, '')
    voice().end(); release(); useVoice.setState(prior, true); hostStore.setState(priorHost, true); useView.setState(priorView, true); useGrids.setState(priorGrids, true)
    Socket.made = []; restore.reverse().forEach((undo) => undo()); f.restore()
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

test('mid-session stall watchdog recovers after frames stop flowing, and the rebuilt microphone can still be talked over', async () => {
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

    sent.length = 0
    audio.enqueuePcm24k(talking(4))
    for (let i = 0; i < 40; i++) ctx2.frame(0.01)
    assert.deepEqual([interrupts, sent.length], [0, 0])
    for (let i = 0; i < 4; i++) ctx2.frame(0.1)
    assert.equal(interrupts, 1)
    assert.ok(sent.length >= 4)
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

test('the window sends the lists the user sees, in order, and only Cancel asks to stop the work', async () => {
  const f = audioFixture()
  const restore = [
    override(globalThis, 'location', new URL('http://localhost/?host=5432')),
    override(globalThis, 'sessionStorage', memoryStorage()),
    override(globalThis, 'WebSocket', Socket),
    override(globalThis, '__HOBKIN_HOST__', () => first),
  ]
  const prior = useVoice.getState(), priorView = useView.getState()
  const agents = showRows('agent', [{ id: 'hobkin:aabb0001', title: 'Voice mode' }])
  try {
    useView.setState({ screen: 'reviews' })
    await useVoice.getState().start()
    const sock = Socket.made.at(-1)!; await sock.open()
    sock.receive({ type: 'ready', model: 'gemini-4-live', thinking: 'medium', voice: 'tars', keySource: 'zshrc' })
    const last = () => JSON.parse(sock.sent.at(-1)!)
    const leave = showRows('review', [{ id: 'pr:acme/app/411', title: 'Fix the login page' }, { id: 'pr:acme/app/412', title: 'Queue exports', state: 'waits' }])
    await Promise.resolve()
    assert.deepEqual(last().context.rows.map((row: { kind: string; id: string }) => [row.kind, row.id]),
      [['review', 'pr:acme/app/411'], ['review', 'pr:acme/app/412'], ['agent', 'hobkin:aabb0001']])
    leave()
    assert.deepEqual(rowsOnScreen('review').map((row) => row.kind), ['review', 'review', 'agent'], 'the review opened from the list still has its neighbours')
    assert.deepEqual(rowsOnScreen('home').map((row) => row.kind), ['agent'])

    useVoice.getState().interrupt()
    assert.equal(last().cancel, undefined)
    useVoice.getState().cancel()
    assert.deepEqual([last().type, last().cancel], ['interrupt', true])
  } finally {
    agents(); showRows('review', [])()
    useVoice.getState().end(); useVoice.setState(prior, true); useView.setState(priorView, true)
    Socket.made = []; restore.reverse().forEach((undo) => undo()); f.restore()
  }
})
