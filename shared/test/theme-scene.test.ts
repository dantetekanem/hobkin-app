import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contrast } from '#shared/protocol/appearance.ts'
import { NORTHERN_LIGHTS } from '#shared/protocol/northern-lights.ts'
import { readSceneMessage, scenePalettes, sceneStrength } from '#shared/protocol/theme-scene.ts'

const { palette: NIGHT, style } = NORTHERN_LIGHTS
const SIDE = 64
const picture = (at: (index: number) => readonly [number, number, number, number]) =>
  new Uint8ClampedArray(Array.from({ length: SIDE * SIDE }, (_, index) => at(index)).flat())

test('a scene shows as it draws while words read over it, and is held back just enough when they would not', () => {
  assert.equal(sceneStrength(picture(() => [0, 0, 0, 0]), [NIGHT]), 1, 'where it draws nothing the background shows')
  assert.equal(sceneStrength(picture(() => [30, 90, 70, 90]), [NIGHT]), 1)

  // One bright spot is enough: words may be right on it.
  const strength = sceneStrength(picture((index) => (index === 70 ? [255, 255, 255, 255] : [0, 0, 0, 0])), [NIGHT])
  const shown = (share: number) => `#${[17, 19, 27].map((channel) => Math.round(channel + (255 - channel) * share).toString(16).padStart(2, '0')).join('')}`
  assert.ok(contrast(NIGHT.muted, shown(strength)) >= 4.5)
  assert.ok(contrast(NIGHT.muted, shown(strength + 0.01)) < 4.5, 'and no more than it needs')
})

test('it has to read under every background and text the theme goes through, once each', () => {
  assert.equal(scenePalettes(NIGHT, style).length, 1, 'only the accent moves in the northern lights')
  const dimmer = { ...NIGHT, muted: '#8f929c' }
  const palettes = scenePalettes(NIGHT, { shift: { seconds: 60, moments: [{ muted: dimmer.muted }] } })
  assert.ok(palettes.some(({ muted }) => muted === dimmer.muted))
  const bright = picture(() => [120, 200, 160, 255])
  assert.equal(sceneStrength(bright, palettes), sceneStrength(bright, [dimmer]))
  assert.ok(sceneStrength(bright, palettes) < sceneStrength(bright, [NIGHT]))
})

test('what the code behind a page says is read as numbers and plain words, or not at all', () => {
  assert.deepEqual(readSceneMessage({ scene: 'failed', words: ' one\n\u0007two ' }), { scene: 'failed', words: 'one two' })
  assert.equal((readSceneMessage({ scene: 'failed', words: 'x'.repeat(5000) }) as { words: string }).words.length, 300)
  assert.deepEqual(readSceneMessage({ scene: 'answer', pictures: Infinity, cost: '9' }), { scene: 'answer', pictures: 0, cost: 0 })
  for (const nothing of [null, 'ready', {}, { scene: 'close' }, { scene: 'seen' }, { scene: 'seen', pixels: new Uint8ClampedArray(4) }]) assert.equal(readSceneMessage(nothing), null)
})
