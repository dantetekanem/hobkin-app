import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveKey, type KeyContext } from '../src/app/key-map.ts'
import { downsampleToPcm16, pcm16BytesToFloat32, pcm16Rms } from '../src/features/voice/audio.ts'

const baseContext: KeyContext = {
  zone: 'input',
  messageEmpty: true,
  screens: ['home', 'work'],
  screen: 'home',
  inOverlay: false,
  veilOpen: false,
  asking: false,
  outOfMenu: [],
}

test('Ctrl+Cmd+E toggles voice mode from anywhere and ignores repeats or partial modifiers', () => {
  assert.deepEqual(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true }, baseContext), { do: 'toggle-voice' })
  assert.deepEqual(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true }, { ...baseContext, inOverlay: true }), { do: 'toggle-voice' })
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true, repeat: true }, baseContext), null)
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: false }, baseContext), null)
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: false, meta: true }, baseContext), null)
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true, shift: true }, baseContext), null)
})

test('downsampleToPcm16 and pcm16BytesToFloat32 clamp and round-trip cleanly', () => {
  const input = new Float32Array(480) // 10ms at 48kHz
  for (let i = 0; i < input.length; i++) {
    input[i] = Math.sin((i / input.length) * Math.PI * 2) * 1.2 // intentionally slightly > 1 to test clamping
  }
  const pcm = downsampleToPcm16(input, 48_000, 16_000)
  assert.equal(pcm.byteLength, 160 * 2)
  const decoded = pcm16BytesToFloat32(pcm)
  assert.equal(decoded.length, 160)
  for (let i = 0; i < decoded.length; i++) {
    assert.ok(decoded[i]! >= -1 && decoded[i]! <= 1)
  }
})

test('pcm16Rms measures silence vs active speech amplitude cleanly for barge-in detection', () => {
  const silent = new Int16Array(640).buffer
  assert.equal(pcm16Rms(silent), 0)

  const loud = new Int16Array(640)
  for (let i = 0; i < loud.length; i++) loud[i] = Math.round(Math.sin(i * 0.2) * 10_000)
  const rms = pcm16Rms(loud.buffer)
  assert.ok(rms > 0.15 && rms < 0.3, `expected speech RMS ~0.21, got ${rms}`)
})
