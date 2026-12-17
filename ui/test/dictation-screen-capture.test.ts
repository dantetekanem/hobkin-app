import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'
import { Dictation, type DictationSegment } from '../src/features/voice/dictation.ts'
import {
  addScreenCapture,
  confirmSentScreenCaptures,
  dropScreenCapture,
  restoreScreenCaptures,
  screenCapturesOf,
  takeScreenCaptures,
  useScreenCaptures,
} from '../src/features/voice/screen-capture.ts'
import { resolveKey } from '../src/app/key-map.ts'

function pcmChunk(seconds: number, amplitude: number): ArrayBuffer {
  const samples = Math.round(VOICE_INPUT_RATE * seconds)
  const buf = new Int16Array(samples)
  buf.fill(amplitude)
  return buf.buffer
}

describe('dictation screen-capture chunking, shortcuts, and draft store', () => {
  it('slices on tighter pauses with exact sample-clock timestamps when screen capture is active', async () => {
    let onPcm: ((pcm: ArrayBuffer) => void) | undefined
    const segments: DictationSegment[] = []
    let completedDuration = -1
    let micClosedCount = 0
    const transcripts = ['First phrase', 'Second phrase']
    const session = new Dictation(
      {
        ready: async () => {},
        tightChunking: () => true,
        transcribe: async () => transcripts.shift() ?? '',
        insert: () => {},
        onMicClosed: () => { micClosedCount += 1 },
        onComplete: (segs, durationMs) => {
          segments.push(...segs)
          completedDuration = durationMs
        },
        changed: () => {},
      },
      (callbacks) => {
        onPcm = callbacks.onPcmChunk
        return {
          start: async () => {},
          stop: () => {},
        }
      },
    )

    await session.start()
    assert.equal(session.phase, 'recording')
    // 0.5s silence, then 3.0s speech, then 0.5s quiet -> triggers tight pause cut at 4.0s.
    onPcm!(pcmChunk(0.5, 0))
    onPcm!(pcmChunk(3.0, 2000))
    onPcm!(pcmChunk(0.5, 0))
    // 1.5s more speech, then stop.
    onPcm!(pcmChunk(1.5, 2000))
    session.stop()
    await new Promise((resolve) => setTimeout(resolve, 20))

    assert.equal(session.phase, 'idle')
    assert.equal(micClosedCount, 1)
    assert.equal(completedDuration, 5500)
    assert.equal(segments.length, 2)
    assert.deepEqual(segments[0], { startMs: 500, endMs: 3500, text: 'First phrase' })
    assert.deepEqual(segments[1], { startMs: 4000, endMs: 5500, text: 'Second phrase' })
  })

  it('invokes onDiscard (not onComplete) when cancelled', async () => {
    let completed = false
    let discarded = false
    const session = new Dictation(
      {
        ready: async () => {},
        transcribe: async () => 'ignored',
        insert: () => {},
        onComplete: () => { completed = true },
        onDiscard: () => { discarded = true },
        changed: () => {},
      },
      () => ({ start: async () => {}, stop: () => {} }),
    )
    await session.start()
    session.discard()
    assert.equal(discarded, true)
    assert.equal(completed, false)
    assert.equal(session.phase, 'idle')
  })

  it('maps Ctrl+Cmd+V and Shift+Ctrl+Cmd+V to distinct actions while idle and while dictating', () => {
    const base = {
      zone: 'input' as const,
      messageEmpty: true,
      screens: ['home'] as const,
      screen: 'home' as const,
      inOverlay: false,
      veilOpen: false,
      veilSection: null,
      asking: false,
      sharing: false,
      outOfMenu: [] as const,
      typing: true,
      agentComposer: false,
      dictating: false,
      board: null,
      canvasShowing: null,
    }
    const plainV = { key: 'v', code: 'KeyV', meta: true, ctrl: true, alt: false, shift: false, repeat: false }
    const shiftV = { ...plainV, shift: true }

    assert.deepEqual(resolveKey(plainV, base), { do: 'toggle-dictation' })
    assert.deepEqual(resolveKey(shiftV, base), { do: 'toggle-dictation-screen' })
    // Even after navigating into an overlay/other screen while dictating, both shortcuts remain active.
    assert.deepEqual(resolveKey(plainV, { ...base, dictating: true, inOverlay: true }), { do: 'toggle-dictation' })
    assert.deepEqual(resolveKey(shiftV, { ...base, dictating: true, inOverlay: true }), { do: 'toggle-dictation-screen' })
  })

  it('binds draft screen captures per target with take, restore, and drop', () => {
    const target = 'hobkin:abcd1234'
    const sample = {
      id: '20261217-091022-a3f8c201',
      metadataPath: '/tmp/hobkin-screen-dictation/20261217-091022-a3f8c201/metadata.txt',
      framesDir: '/tmp/hobkin-screen-dictation/20261217-091022-a3f8c201/screenshots',
      frameCount: 7,
      durationMs: 7000,
    }
    addScreenCapture(target, sample)
    assert.equal(screenCapturesOf(useScreenCaptures.getState(), target).length, 1)
    assert.equal(screenCapturesOf(useScreenCaptures.getState(), 'main').length, 0)

    const taken = takeScreenCaptures(target)
    assert.equal(taken.length, 1)
    assert.equal(screenCapturesOf(useScreenCaptures.getState(), target).length, 0)

    restoreScreenCaptures(target, taken)
    assert.equal(screenCapturesOf(useScreenCaptures.getState(), target).length, 1)

    dropScreenCapture(target, sample.id)
    assert.equal(screenCapturesOf(useScreenCaptures.getState(), target).length, 0)

    confirmSentScreenCaptures(taken)
  })
})
