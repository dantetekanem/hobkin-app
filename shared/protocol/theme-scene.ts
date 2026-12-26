import { channels, type Palette } from './appearance.ts'
import { imageVeil } from './theme-sheet.ts'
import { shiftSteps } from './theme-shift.ts'
import type { ThemeStyle } from './theme-style.ts'

/**
 * A theme's scene (084-theme-styles): JavaScript of the theme's own that draws behind the window. It runs in a worker
 * inside a page of the host's that has no origin, no network and no way to the window, so the most it can do is draw.
 * This is what the window and that page say to each other, and how strong what it draws may be.
 */

/** Where the host serves the page. It holds nothing of the user's: the window sends it the code. */
export const SCENE_PATH = '/theme-scene'
/** The most a scene's code may hold, in bytes. */
export const SCENE_MAX_BYTES = 65536
/** Pictures a second when the theme does not say. */
export const SCENE_PACE = 24
/** The most pictures a second once nobody has touched the window for a while: it still moves, at half the work. */
export const RESTING_PACE = 12

/** The colors a scene draws with: the theme's as they are now, by the names `appearance.set` gives them. */
export type SceneColors = Record<string, string>

export interface SceneStart {
  code: string
  colors: SceneColors
  sharpness: number
  pace: number
  /** False draws one picture and holds: nobody sees the window, or movement is Still. */
  moving: boolean
}

/** What the window tells the page. */
export type ToScene = { start: SceneStart } | { colors: SceneColors } | { move: number } | { hold: true } | { ask: true }

/** A picture is measured from a copy this many pixels square. */
const SEEN = 64

/** What the page tells the window. The code runs behind it, so nothing in it is taken as said. */
export type FromScene =
  | { scene: 'ready' }
  | { scene: 'picture' }
  /** What a picture looks like: a small copy, four channels a pixel. */
  | { scene: 'seen'; pixels: Uint8ClampedArray }
  | { scene: 'answer'; pictures: number; cost: number }
  | { scene: 'failed'; words: string }
  | { scene: 'lost' }

const WORDS_MAX = 300
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)

/** A message from the page, or null when it is none. */
export function readSceneMessage(data: unknown): FromScene | null {
  if (typeof data !== 'object' || data === null) return null
  const { scene, words, pictures, cost, pixels } = data as Record<string, unknown>
  if (scene === 'ready' || scene === 'picture' || scene === 'lost') return { scene }
  if (scene === 'seen') return pixels instanceof Uint8ClampedArray && pixels.length === SEEN * SEEN * 4 ? { scene, pixels } : null
  if (scene === 'answer') return { scene, pictures: amount(pictures), cost: amount(cost) }
  if (scene !== 'failed') return null
  const said = typeof words === 'string' ? words.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, WORDS_MAX) : ''
  return { scene, words: said || 'It failed without saying why.' }
}

/** The palettes a scene is seen behind: the theme's own and every one of its shift that text reads differently on. */
export function scenePalettes(palette: Palette, style: ThemeStyle): Palette[] {
  const palettes = [palette, ...shiftSteps(palette, style).map((step) => step.palette)]
  return [...new Map(palettes.map((colors) => [`${colors.background}${colors.text}${colors.muted}`, colors])).values()]
}

/** How strong a scene may be drawn, 0 to 1, for text and muted text to read over a picture of it: as it is when they do, as an image is. */
export function sceneStrength(pixels: Uint8ClampedArray, palettes: readonly Palette[]): number {
  const veils = palettes.map((palette) => {
    const back = channels(palette.background)
    const colors: [number, number, number][] = []
    for (let at = 0; at < pixels.length; at += 4) {
      const alpha = pixels[at + 3]! / 255
      const over = (channel: 0 | 1 | 2) => pixels[at + channel]! * alpha + back[channel] * (1 - alpha)
      colors.push([over(0), over(1), over(2)])
    }
    return imageVeil(colors, palette)
  })
  return Math.round((1 - Math.max(...veils)) * 100) / 100
}

/** The scenes a style uses, by the id of their code. */
export function themeStyleScenes(style: ThemeStyle | null | undefined): string[] {
  return style?.scene ? [style.scene.code] : []
}

/** What the window tells the host of a scene: it draws, or why it stopped. */
export interface SceneReport {
  id: string
  drawing: boolean
  words?: string
}

/** What became of the scene of the theme on now, for hobkin to read after it set one. Null when the theme has none. */
export type SceneState = { id: string; state: 'waiting' | 'drawing' | 'stopped'; words: string | null } | null
