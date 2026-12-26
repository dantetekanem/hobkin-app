import { channels, type Background, type Palette } from '#shared/protocol/appearance.ts'
import { scenePalettes } from '#shared/protocol/theme-scene.ts'
import { imageVeil, sceneColors, shiftVariables, themeStylesheet } from '#shared/protocol/theme-sheet.ts'
import { themeStyleImages, type ThemeStyle } from '#shared/protocol/theme-style.ts'
import { getLiveHostAddress, hostStore, runCommand } from '@/lib/host/client.ts'
import { sceneKeeper } from './theme-scene.ts'
import { moveColors } from './theme-shift.ts'
import { windowStage } from './theme-stage.ts'

/**
 * Draws a theme's style (084-theme-styles) as one stylesheet the app writes itself from the checked style, and reads
 * the theme's backdrop image from the host: the window loads no image from anywhere else. Until the image is read the
 * theme shows without it, then it fades in under the veil it needs. What of the theme moves starts and stops here:
 * its colors (`theme-shift.ts`) and its scene (`theme-scene.ts`).
 */

const SHEET_ID = 'hb-theme-style'
/** The image is measured from a copy this many pixels square: enough to find its darkest and lightest parts. */
const MEASURE = 64

interface ReadImage {
  url: string
  /** Its colors with their alpha, 0 to 255 and 0 to 1, from the small copy. */
  pixels: [number, number, number, number][]
}

interface Shown {
  palette: Palette
  style: ThemeStyle
  photo: boolean
}

/** The theme images read so far, by id, and the reads still on their way. */
const images = new Map<string, ReadImage>()
const pending = new Map<string, Promise<void>>()
let shown: Shown | null = null
let stopColors: () => void = () => {}

const scene = sceneKeeper({
  window,
  document,
  stage: windowStage,
  host: {
    address: () => getLiveHostAddress()?.url.replace(/^ws/, 'http').replace(/\/$/, '') ?? null,
    code: async (id) => (await runCommand('appearance.scene-code', { id })).code,
    // An older host has no use for it.
    report: (report) => void runCommand('appearance.scene-report', report).catch(() => {}),
    onOpen: (opened) => hostStore.subscribe((state, before) => {
      if (state.link === 'open' && before.link !== 'open') opened()
    }),
  },
})

/** The page's theme stylesheet, added the first time a style is drawn. */
function sheet(): HTMLStyleElement {
  const existing = document.getElementById(SHEET_ID)
  if (existing instanceof HTMLStyleElement) return existing
  const element = document.createElement('style')
  element.id = SHEET_ID
  document.head.append(element)
  return element
}

/** Holds the colors that move and takes them off the page, before a theme's colors are put on it. */
export function stopThemeColors(): void {
  stopColors()
  stopColors = () => {}
}

/** Draws the style over the theme's colors, or takes it away when there are none or it has no style. */
export function showThemeStyle(palette: Palette | null, style: ThemeStyle | null, background: Background | null): void {
  const root = document.documentElement
  if (!palette || !style) {
    shown = null
    scene.show(null)
    delete root.dataset.themeStyle
    // Nothing to take away when no style was ever drawn, so a theme without one never adds the element.
    const drawn = document.getElementById?.(SHEET_ID)
    if (drawn) drawn.textContent = ''
    return
  }

  shown = { palette, style, photo: background?.kind === 'photo' }
  root.dataset.themeStyle = ''
  draw(shown)
  scene.show(style.scene && !shown.photo ? { ...style.scene, palettes: scenePalettes(palette, style) } : null, sceneColors(palette, style.colors))
  if (style.shift) {
    const round = { key: JSON.stringify([palette, style.colors, style.shift]), seconds: style.shift.seconds, steps: shiftVariables(palette, style) }
    stopColors = moveColors(round, { window, style: root.style, stage: windowStage }, scene.color)
  }
}

function draw(theme: Shown): void {
  const [id] = themeStyleImages(theme.style)
  const image = id ? images.get(id) : undefined
  const extras = { photo: theme.photo, image: image ? { url: image.url, veil: veilFor(image, theme) } : null }
  sheet().textContent = themeStylesheet(theme.palette, theme.style, extras)

  if (!id || image || theme.photo) return
  void readImage(id).then(() => {
    // Drawn again with the image, if this theme is still the one shown.
    if (shown === theme && images.has(id)) draw(theme)
  })
}

/** The veil this theme's colors need over the image. Where the image is see-through, the background shows. */
function veilFor(image: ReadImage, { palette, style }: Shown): number {
  const [backR, backG, backB] = channels(palette.background)
  const over = (channel: number, back: number, alpha: number) => channel * alpha + back * (1 - alpha)
  const colors = image.pixels.map(([r, g, b, alpha]) => [over(r, backR, alpha), over(g, backG, alpha), over(b, backB, alpha)] as const)
  return imageVeil(colors, palette, style.backdrop?.dim ?? 0)
}

/** Reads a theme image from the host once. A failure is not kept: the next connection tries again. */
function readImage(id: string): Promise<void> {
  const already = pending.get(id)
  if (already) return already

  const attempt = (async () => {
    try {
      const { type, data } = await runCommand('appearance.image-data', { id })
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type }))
      try {
        images.set(id, { url, pixels: await measure(url) })
      } catch (error) {
        URL.revokeObjectURL(url)
        throw error
      }
    } catch {
      // An older host, no connection yet, or an image it no longer has: the theme shows without it for now.
    } finally {
      pending.delete(id)
    }
  })()
  pending.set(id, attempt)
  return attempt
}

/** The image's colors from a small copy of it, which averages its pixels as it shrinks. */
async function measure(url: string): Promise<ReadImage['pixels']> {
  const image = new Image()
  image.src = url
  await image.decode()

  const canvas = document.createElement('canvas')
  canvas.width = MEASURE
  canvas.height = MEASURE
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw Error('No canvas to measure the image on.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, MEASURE, MEASURE)

  const { data } = context.getImageData(0, 0, MEASURE, MEASURE)
  const pixels: ReadImage['pixels'] = []
  for (let at = 0; at < data.length; at += 4) {
    const [r = 0, g = 0, b = 0, alpha = 0] = data.subarray(at, at + 4)
    pixels.push([r, g, b, alpha / 255])
  }
  return pixels
}

// A theme shown before the host answered, such as the first paint, reads its image once the host is there.
const stopWatching = hostStore.subscribe((state, before) => {
  if (state.link === 'open' && before.link !== 'open' && shown) draw(shown)
})
// A hot update draws the theme again, so what this copy started stops first.
import.meta.hot?.dispose(() => {
  stopWatching()
  stopThemeColors()
  scene.show(null)
})
