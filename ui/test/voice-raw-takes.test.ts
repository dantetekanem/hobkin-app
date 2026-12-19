import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { VoiceAudioEngine } from '../src/features/voice/audio.ts'

const worklet = readFileSync(new URL('../public/voice-worklet.js', import.meta.url), 'utf8')
const rate = 16_000
const block = (value: number, count = 640) => new Float32Array(count).fill(value)

type Message = { data: unknown }
type Processor = {
  port: { onmessage(event: Message): void }
  process(inputs: Float32Array[][]): boolean
}
type InputEvent = { playbackTime: number; inputBuffer: { getChannelData(): Float32Array } }

function fixture(mode: 'standby' | 'cold' | 'duplex', fallback = false) {
  const counts = { opens: 0, contexts: 0, sources: 0, processors: 0, disconnects: 0, ready: 0 }
  let grant: () => void = () => assert.fail('No pending request')
  const track = Object.assign(new EventTarget(), { readyState: 'live', enabled: true, stop() { this.readyState = 'ended' } })
  const chunks: Int16Array[] = []
  const posted: unknown[] = []
  const node = () => ({ connect() {}, disconnect() { counts.disconnects++ }, gain: { value: 1 } })
  const clock = { frame: 0 }
  const script = { ...node(), onaudioprocess: null as ((event: InputEvent) => void) | null }
  const port = {
    onmessage: null as ((event: Message) => void) | null,
    postMessage(data: unknown) { processor.port.onmessage({ data }) },
  }
  let processor: Processor
  class WorkletNode {
    port = port
    connect() {}
    disconnect() { counts.disconnects++ }
    constructor(_context: unknown, name: string, options: unknown) {
      counts.processors++
      runInNewContext(worklet, {
        sampleRate: rate,
        AudioWorkletProcessor: class {
          port = { postMessage(data: unknown, transfer?: ArrayBuffer[]) { posted.push(structuredClone(data, { transfer })) } }
        },
        registerProcessor(id: string, Ctor: new (options: unknown) => Processor) {
          assert.equal(id, name)
          processor = new Ctor(options)
        },
      })
    }
  }
  class Context extends EventTarget {
    audioWorklet = fallback ? undefined : { async addModule() {} }
    state = 'running'
    sampleRate = rate
    get currentTime() { return clock.frame / rate }
    destination = node()
    constructor() { super(); counts.contexts++ }
    async close() { this.state = 'closed' }
    createGain = node
    createAnalyser = node
    createMediaStreamSource() { counts.sources++; return node() }
    createScriptProcessor() { counts.processors++; return script }
  }
  const restore = Object.entries({
    AudioContext: Context,
    AudioWorkletNode: WorkletNode,
    navigator: { mediaDevices: { getUserMedia() {
      counts.opens++
      return new Promise(resolve => { grant = () => resolve({ getTracks: () => [track], getAudioTracks: () => [track] }) })
    } } },
  }).map(([key, value]) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    return () => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) }
  })
  const engine = new VoiceAudioEngine({
    rawRecording: mode !== 'duplex', rawStandby: mode === 'standby', captureWatchdogMs: 0,
    onRawReady() { counts.ready++ }, onPcmChunk(bytes) { chunks.push(new Int16Array(bytes)) },
  })
  const started = engine.start()
  const deliver = (data: unknown) => port.onmessage?.({ data })
  return {
    engine, counts, grant, started, chunks, clock, track, posted, deliver,
    render(samples: Float32Array) { assert.equal(processor.process([[samples]]), true) },
    flush() { posted.splice(0).forEach(deliver) },
    input(start: number, samples: Float32Array) {
      script.onaudioprocess?.({ playbackTime: (start + 2 * samples.length) / rate, inputBuffer: { getChannelData: () => samples } })
    },
    close() { engine.stop(); restore.forEach(off => off()) },
  }
}

test('worklet parks without PCM, discards partial frames and rejects stale queued messages on reuse', async () => {
  const mic = fixture('standby')
  try {
    mic.grant(); await mic.started
    mic.render(block(0))
    assert.deepEqual(mic.posted, [])
    mic.render(block(1e-8, 128)) // Real input, even below PCM16 resolution.
    mic.render(block(1))
    assert.deepEqual(mic.posted, [{ type: 'ready' }])
    mic.flush()
    assert.equal(mic.counts.ready, 1)
    const armed = mic.engine.beginRawTake()
    mic.render(block(-0.5))
    mic.flush()
    await armed
    assert.deepEqual(mic.chunks, [new Int16Array(640).fill(-16384)])
    mic.render(block(1)) // Queued on the old port generation.
    mic.render(block(1, 256)) // Partial output must not survive the pause.
    mic.engine.setPaused(true)
    mic.render(block(1))
    assert.equal(mic.posted.length, 1)
    await mic.engine.beginRawTake()
    mic.flush()
    mic.deliver(new Int16Array(640).fill(1).buffer)
    mic.deliver({ type: 'ready' })
    mic.render(block(0, 512))
    assert.equal(mic.posted.length, 0)
    mic.render(block(0, 128))
    mic.flush()
    assert.deepEqual(mic.chunks, [new Int16Array(640).fill(-16384), new Int16Array(640)])
    assert.deepEqual(mic.counts, { opens: 1, contexts: 1, sources: 1, processors: 1, disconnects: 0, ready: 1 })
    assert.equal(mic.track.readyState, 'live')
  } finally { mic.close() }
  assert.equal(mic.track.readyState, 'ended')
})

for (const fallback of [false, true]) {
  test(`${fallback ? 'fallback' : 'worklet'} arms before permission; first frame and silence survive startup`, async () => {
    const mic = fixture('standby', fallback)
    try {
      await mic.engine.beginRawTake()
      mic.grant(); await mic.started
      if (fallback) mic.input(0, block(0))
      else { mic.render(block(0)); mic.flush() }
      assert.equal(mic.counts.ready, 0)
      if (fallback) mic.input(640, block(-1))
      else { mic.render(block(-1)); mic.flush() }
      assert.equal(mic.counts.ready, 1)
      assert.deepEqual(mic.chunks, [new Int16Array(640), new Int16Array(640).fill(-32768)])
      assert.equal(mic.counts.opens, 1)
    } finally { mic.close() }
  })
}

test('fallback cuts overlapping and delayed input at each Record boundary without replacing the graph', async () => {
  const mic = fixture('standby', true)
  try {
    mic.grant(); await mic.started
    mic.input(0, block(0, 512))
    assert.equal(mic.counts.ready, 0)
    mic.input(512, block(1, 512))
    assert.equal(mic.counts.ready, 1)
    assert.equal(mic.chunks.length, 0)
    mic.clock.frame = 1280
    await mic.engine.beginRawTake()
    mic.input(512, block(1, 512))
    mic.input(Number.NaN, block(1, 512))
    mic.input(1024, block(1, 512).fill(-1, 256))
    mic.engine.setPaused(true)
    mic.input(1536, block(1, 512))
    mic.clock.frame = 2048
    await mic.engine.beginRawTake()
    mic.input(1024, block(1, 512))
    mic.input(2048, block(0, 512))
    assert.deepEqual(mic.chunks, [new Int16Array(256).fill(-32768), new Int16Array(512)])
    assert.deepEqual(mic.counts, { opens: 1, contexts: 1, sources: 1, processors: 1, disconnects: 0, ready: 1 })
  } finally { mic.close() }
})

for (const mode of ['cold', 'duplex'] as const) {
  test(`${mode} worklet starts with plain PCM, pauses and resumes on the same graph`, async () => {
    const mic = fixture(mode)
    try {
      mic.grant(); await mic.started
      mic.render(block(0))
      assert.ok(mic.posted[0] instanceof ArrayBuffer)
      mic.flush()
      mic.engine.setPaused(true)
      mic.render(block(1))
      if (mode === 'cold') await mic.engine.beginRawTake()
      else mic.engine.setPaused(false)
      mic.render(block(-1))
      mic.flush()
      assert.deepEqual(mic.chunks, [new Int16Array(640), new Int16Array(640).fill(-32768)])
      assert.equal(mic.counts.ready, 0)
      assert.equal(mic.counts.processors, 1)
    } finally { mic.close() }
  })
}
