import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { VoiceTile } from '../src/features/settings/VoiceTile.tsx'
import { useVoice } from '../src/features/voice/store.ts'
import { VoiceOverlay, voiceShadowSkirt, voiceSheetHeight, voiceSheetScale } from '../src/features/voice/VoiceOverlay.tsx'
import { sizeOrbBuffer } from '../src/features/voice/VoiceOrb.tsx'

test('the sheet covers 95% before the input and its shadow skirt completes the remaining 5% without crossing the composer', () => {
  // Pane top through the end of the message log, above the entire Composer, dock and hints.
  expect(voiceSheetHeight(800 - 152)).toBe(615)
  expect(voiceSheetHeight(800 - 152 - 90 - 50)).toBe(482) // a taller draft and two new rows underneath
  expect(voiceSheetHeight(3.5)).toBeLessThanOrEqual(3.5 * 0.95)
  expect(voiceSheetHeight(-2)).toBe(0)

  const area = 800 - 152
  const skirt = voiceShadowSkirt(area)
  expect(skirt.top).toBe(voiceSheetHeight(area) - 24)
  expect(skirt.top + skirt.height).toBe(area)
  expect(voiceShadowSkirt(10)).toEqual({ top: 0, height: 10 })
  expect(voiceShadowSkirt(-5)).toEqual({ top: 0, height: 0 })
})

test('orb, transcript and gaps shrink with the sheet; orb also respects the pane width', () => {
  const tall = voiceSheetScale(460, 720), short = voiceSheetScale(460, 275)
  expect(tall.orbSize).toBe(312)
  expect(short.orbSize).toBeLessThan(tall.orbSize)
  expect(short.gap).toBeLessThan(tall.gap)
  expect(short.transcriptHeight).toBeLessThan(tall.transcriptHeight)
  expect(voiceSheetScale(125, 800).orbSize).toBeLessThanOrEqual(125 - 32)
  expect(voiceSheetScale(0, 0).orbSize).toBe(0)
})

test('the orb resizes its existing backing buffer, and never resets it on unchanged frames', () => {
  let width = 0, height = 0, writes = 0
  const canvas = {
    get width() { return width }, set width(value) { writes++; width = value },
    get height() { return height }, set height(value) { writes++; height = value },
  }
  expect(sizeOrbBuffer(canvas, 100, 3)).toBe(200)
  sizeOrbBuffer(canvas, 100, 3)
  expect(writes).toBe(2)
  sizeOrbBuffer(canvas, 96, 1.5)
  expect([width, height, writes]).toEqual([144, 144, 4])
})

// SSR draws the store's initial snapshot rather than opening an audio device, socket or host config.
function drawWithVoice(component: typeof VoiceTile | typeof VoiceOverlay, patch: Partial<ReturnType<typeof useVoice.getState>>) {
  const snapshot = useVoice.getInitialState(), prior = { ...snapshot }
  try {
    Object.assign(snapshot, patch)
    return renderToStaticMarkup(createElement(component))
  } finally { Object.assign(snapshot, prior) }
}

test('the live sheet renders a short model label, the reconnect detail, and a pinned lookup independent of the latest tools', () => {
  const model = 'projects/fixture/locations/test/publishers/sample/models/test-live'
  const tools = Array.from({ length: 4 }, (_, i) => ({ name: 'read_status', status: 'done' as const, summary: 'Checked', id: String(i) }))
  const html = drawWithVoice(VoiceOverlay, { open: true, model, phase: 'connecting', statusDetail: 'Reconnecting…', verifyingCompanion: true, tools })
  expect(html).toContain('>test-live</span>')
  expect(html).not.toContain('projects/fixture')
  expect(html).toContain('Reconnecting…')
  expect(html).toContain('Verifying with companion...')
  expect(html).toContain('data-voice-shadow')
  expect(html.match(/data-voice-overlay=/g)).toHaveLength(1)
})

test('error recovery is independent of the orb, and retry is a dock control', () => {
  const html = drawWithVoice(VoiceOverlay, { open: true, phase: 'error', error: 'Disconnected.' })
  expect(html).toContain('Disconnected.')
  expect(html).toContain('data-voice-control="retry"')
  expect(html).toContain('Try again')
  expect(html).not.toContain('<canvas')
})

test('the Settings proxy source label is independent of endpoints, keys and commands', () => {
  const html = drawWithVoice(VoiceTile, { detectedSource: 'proxy', keyHint: 'private-fixture-detail', hasStoredKey: true })
  expect(html).toContain('Using the configured local proxy.')
  expect(html).not.toContain('private-fixture-detail')
  expect(html).not.toContain('No Gemini API key configured yet.')
})

test('VoiceTile renders the Save session transcripts toggle reflecting store state', () => {
  const onHtml = drawWithVoice(VoiceTile, { saveTranscripts: true })
  expect(onHtml).toContain('Save session transcripts')
  expect(onHtml).toContain('data-voice-settings-field="save-transcripts"')
  expect(onHtml).toContain('aria-checked="true"')

  const offHtml = drawWithVoice(VoiceTile, { saveTranscripts: false })
  expect(offHtml).toContain('data-voice-settings-field="save-transcripts"')
  expect(offHtml).toContain('aria-checked="false"')
})
