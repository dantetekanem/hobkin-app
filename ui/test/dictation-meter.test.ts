import { expect, test } from 'bun:test'
import { Dictation } from '../src/features/voice/dictation.ts'
import { DictationMeter } from '../src/features/voice/dictation-meter.ts'
import { WindowUpdates } from '../src/lib/window-updates.ts'

const frame = (amplitude: number) => new Int16Array(640).fill(amplitude).buffer

test('the meter rests on silence, reflects the latest PCM and forgets stale samples', () => {
  const meter = new DictationMeter()
  meter.note(frame(0), 0)
  expect(meter.scale(0)).toBe(1)
  meter.note(frame(500), 20)
  const quiet = meter.scale(20)
  expect(quiet).toBeGreaterThan(1)
  meter.note(frame(32_000), 40)
  expect(meter.scale(40)).toBe(1.25)
  expect(meter.scale(180)).toBe(1)
  meter.note(frame(32_000), 200)
  meter.clear()
  expect(meter.scale(200)).toBe(1)
})

test('one mic powers both the icon and transcription; the final clip survives a failed delivery', async () => {
  const gate = new WindowUpdates()
  const release = gate.hold()
  const events: string[] = []
  let feed: ((buffer: ArrayBuffer) => void) | undefined
  let finish: ((text: string) => void) | undefined
  let first = true
  const processing = new Promise<string>(resolve => { finish = resolve })
  const session = new Dictation({
    ready: async () => {},
    transcribe: () => first ? processing : Promise.resolve('final text'),
    insert(words) {
      if (first) { first = false; throw Error('Original draft not ready') }
      events.push(words)
      gate.setDrafts(true)
    },
    changed(phase) { if (phase === 'idle') release() },
  }, callbacks => {
    feed = callbacks.onPcmChunk
    return { start: async () => { events.push('one mic') }, stop: () => {} }
  })
  await session.start()
  expect(session.sampleScale()).toBe(1)
  feed?.(frame(12_000))
  expect(session.sampleScale()).toBeGreaterThan(1)
  session.stop()
  expect(session.sampleScale()).toBe(1)
  gate.request('reload', () => events.push('updated'))
  expect(events).toEqual(['one mic'])
  finish?.('final text')
  await Promise.resolve()
  expect(session.phase).toBe('retry')
  expect(events).toEqual(['one mic'])
  session.retry()
  await Promise.resolve()
  expect(session.phase).toBe('idle')
  expect(events).toEqual(['one mic', 'final text'])
  gate.setDrafts(false)
  await Promise.resolve()
  expect(events).toEqual(['one mic', 'final text', 'updated'])
})
