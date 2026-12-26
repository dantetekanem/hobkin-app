import { asBackground, channels, contrastLum, luminance, luminanceRgb, mix, readableInk, type Palette } from './appearance.ts'
import { BUTTON, THEME_ROOT, partCss } from './theme-parts.ts'
import type { SceneColors } from './theme-scene.ts'
import { shiftSteps } from './theme-shift.ts'
import type { DEPTHS, PATTERNS, ThemeStyle } from './theme-style.ts'
import { READABLE, fontStack } from './theme-values.ts'

/**
 * The stylesheet a custom theme's style draws (084-theme-styles), and the veil an image backdrop needs. The window
 * calls these with a style that passed `themeStyleProblems`. Nothing here passes on CSS as the agent wrote it: every
 * rule is written from the checked values.
 */

/** The app's corner radius when no theme changes it: 0.875rem (tokens.css). Pixel corners scale against it. */
const BASE_RADIUS = 14
const NO_SHADOW = '0 0 #0000'
/** Tailwind draws the focus ring as a shadow. A button's own shadow goes after it, so the ring still shows. */
const FOCUS_RING = 'var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000)'
const IMAGE_URL = /^(blob:[a-z0-9:/.\-]+|data:image\/(png|jpeg|gif|webp|avif);base64,[a-z0-9+/=]+)$/i

const cssNumber = (value: number) => String(Math.round(value * 1000) / 1000)
const rgba = (hex: string, alpha: number) => `rgb(${channels(hex).join(' ')} / ${cssNumber(Math.min(1, Math.max(0, alpha)))})`
const clampByte = (channel: number) => Math.min(255, Math.max(0, Math.round(channel)))

type Section<Name extends keyof ThemeStyle> = NonNullable<ThemeStyle[Name]>

// ————— The image veil

/**
 * How much of the background color to lay over an image so text and muted text read at 4.5 to 1 over every part of
 * it: the smallest share, in hundredths, at least `asked`. `pixels` are the image's colors, 0 to 255, such as a small
 * copy of it; the window measures them, since the host cannot decode images.
 */
export function imageVeil(pixels: Iterable<readonly [number, number, number]>, palette: Palette, asked = 0): number {
  // Near colors read alike: the first of each eighth of a channel stands for the rest.
  const seen = new Set<number>()
  let seenOther: Set<string> | null = null
  const rs: number[] = []
  const gs: number[] = []
  const bs: number[] = []
  for (const [r, g, b] of pixels) {
    const qr = r >> 3
    const qg = g >> 3
    const qb = b >> 3
    if ((qr | qg | qb) >= 0 && qr < 32 && qg < 32 && qb < 32) {
      const key = (qr << 10) | (qg << 5) | qb
      if (seen.has(key)) continue
      seen.add(key)
    } else {
      const key = `${qr},${qg},${qb}`
      seenOther ??= new Set()
      if (seenOther.has(key)) continue
      seenOther.add(key)
    }
    rs.push(clampByte(r))
    gs.push(clampByte(g))
    bs.push(clampByte(b))
  }

  const count = rs.length
  const startStep = Math.max(0, Math.ceil(asked * 100))
  if (count === 0) return startStep <= 100 ? startStep / 100 : 1

  const [bgR, bgG, bgB] = channels(palette.background)
  const lumText = luminance(palette.text)
  const lumMuted = luminance(palette.muted)

  const pixelPasses = (index: number, share: number): boolean => {
    const r = clampByte(rs[index]! + (bgR - rs[index]!) * share)
    const g = clampByte(gs[index]! + (bgG - gs[index]!) * share)
    const b = clampByte(bs[index]! + (bgB - bs[index]!) * share)
    const lum = luminanceRgb(r, g, b)
    return contrastLum(lumText, lum) >= READABLE && contrastLum(lumMuted, lum) >= READABLE
  }

  let blocker = 0
  for (let step = startStep; step <= 100; step++) {
    const share = step / 100
    if (!pixelPasses(blocker, share)) continue
    let ok = true
    for (let i = 0; i < count; i++) {
      if (i !== blocker && !pixelPasses(i, share)) {
        blocker = i
        ok = false
        break
      }
    }
    if (ok) return share
  }
  return 1
}

// ————— The stylesheet

export interface SheetExtras {
  /** The backdrop image once the window has read it: a blob or data URL, and the veil it needs (`imageVeil`). */
  image?: { url: string; veil: number } | null
  /** The bundled photo shows, so the style's backdrop does not. */
  photo?: boolean
}

/** A color a rule is drawn in: as it is, or, in a theme whose colors move, by the variable that moves. */
interface Ink {
  solid: string
  faded(alpha: number): string
}
/** The colors a style's hard shadows and glows are drawn in, and the veil over its image. */
interface Inks {
  shadow: Ink
  glow: Ink
  veil: Ink
}
const fixedInk = (color: string): Ink => ({ solid: color, faded: (alpha) => rgba(color, alpha) })
const movingInk = (name: string): Ink => ({ solid: `var(${name})`, faded: (alpha) => `color-mix(in srgb, var(${name}) ${cssNumber(alpha * 100)}%, transparent)` })

/** A stylesheet being written: the theme's variables on the root, then its rules in order. */
class Sheet {
  private readonly variables: string[] = []
  private readonly rules: string[] = []

  variable(name: string, value: string): void {
    this.variables.push(`${name}: ${value}`)
  }

  /** A rule with the declarations given. One left with none is not written. */
  rule(selector: string, declarations: readonly (string | false | null | undefined)[]): void {
    const kept = declarations.filter((declaration): declaration is string => Boolean(declaration))
    if (kept.length) this.rules.push(block(selector, kept))
  }

  /** Rules written elsewhere, such as the part CSS, after this sheet's own. */
  append(rules: readonly string[]): void {
    this.rules.push(...rules)
  }

  text(): string {
    const blocks = this.variables.length ? [block(THEME_ROOT, this.variables), ...this.rules] : this.rules
    return blocks.length ? `${blocks.join('\n')}\n` : ''
  }
}

function block(selector: string, declarations: readonly string[]): string {
  return `${selector} {\n  ${declarations.join(';\n  ')};\n}`
}

/** A selector of the theme's own: scoped to the custom theme, and with no weight beyond that, so part CSS wins over it. */
const scoped = (selector: string) => `${THEME_ROOT} :where(${selector})`

/**
 * The stylesheet a style draws: one block of theme variables, then a rule set per section of the style, then its part
 * CSS written out again. Every rule is scoped to `THEME_ROOT`, so it shows only while the custom theme is on. Empty
 * when the style asks for nothing.
 */
export function themeStylesheet(palette: Palette, style: ThemeStyle, extras: SheetExtras = {}): string {
  const sheet = new Sheet()
  const moves = Boolean(style.shift)
  const ink = (name: string, color: string) => (moves ? movingInk(name) : fixedInk(color))
  const inks: Inks = {
    shadow: ink('--hb-shade', style.colors?.shadow ?? palette.text),
    glow: ink('--hb-glow', style.colors?.glow ?? palette.accent),
    veil: ink('--hb-bg', palette.background),
  }

  drawColors(sheet, palette, style)
  drawType(sheet, style.type ?? {})
  drawShape(sheet, style.shape ?? {})
  drawButtons(sheet, palette, style.buttons ?? {}, inks, moves)
  drawDepth(sheet, style.depth ?? {}, inks)
  drawEffects(sheet, style.effects ?? {})
  if (style.backdrop && !extras.photo) drawBackdrop(sheet, inks.veil, style.backdrop, extras.image ?? null)

  // Part CSS that does not pass is left out whole, never in part.
  const parts = style.css ? partCss(style.css, palette, style.colors) : null
  if (parts && !parts.problems.length) sheet.append(parts.rules)
  return sheet.text()
}

/**
 * The colors beyond the five as the page's variables. Status words are set in a version of the fill that reads on the
 * background and cards.
 */
function styleVariables(palette: Palette, colors: Section<'colors'>): Record<string, string> {
  const set: Record<string, string> = {}
  if (colors.border) set['--hb-border'] = colors.border
  if (colors.borderStrong) set['--hb-border-strong'] = colors.borderStrong
  if (colors.raised) set['--hb-surface-2'] = colors.raised
  if (colors.focus) set['--hb-focus'] = colors.focus
  if (colors.onAccent) set['--hb-on-accent'] = colors.onAccent
  for (const status of ['ok', 'warn', 'bad'] as const) {
    const fill = colors[status]
    if (!fill) continue
    set[`--hb-${status}`] = fill
    set[`--hb-${status}-fg`] = readableInk(fill, [palette.background, palette.surface])
  }
  if (colors.codeBackground && colors.codeText) {
    set['--hb-code-bg'] = colors.codeBackground
    set['--hb-code-text'] = colors.codeText
  }
  if (colors.link) set['--hb-link'] = colors.link
  return set
}

/** The colors a rule of the sheet is drawn in, by the names a theme whose colors move gives them. */
function drawnVariables(palette: Palette, colors: Section<'colors'>, fill: Section<'buttons'>['fill']): Record<string, string> {
  const set: Record<string, string> = { '--hb-glow': colors.glow ?? palette.accent, '--hb-shade': colors.shadow ?? palette.text }
  if (colors.selection) set['--hb-selection'] = colors.selection
  for (const [name, color] of Object.entries(primaryFill(palette, fill))) set[`--hb-accent-${name}`] = color
  return set
}

/** One step of a shift as the window sets it: when it begins, every variable of the theme's colors then, and the colors by name for its scene. */
export interface SheetStep {
  at: number
  variables: Record<string, string>
  colors: SceneColors
}

/** The steps of a theme whose colors move, each as the variables the page reads. Empty when its colors stay. */
export function shiftVariables(palette: Palette, style: ThemeStyle): SheetStep[] {
  return shiftSteps(palette, style).map((step) => ({
    at: step.at,
    variables: {
      '--hb-custom-bg': step.palette.background,
      '--hb-custom-surface': step.palette.surface,
      '--hb-custom-text': step.palette.text,
      '--hb-custom-muted': step.palette.muted,
      '--hb-custom-accent': step.palette.accent,
      '--hb-custom-on-accent': step.colors.onAccent!,
      ...styleVariables(step.palette, step.colors),
      ...drawnVariables(step.palette, step.colors, style.buttons?.fill),
    },
    colors: sceneColors(step.palette, step.colors),
  }))
}

/** The colors a scene draws with, by name: the five and the style's, with the glow in the accent when the style sets none. */
export const sceneColors = (palette: Palette, colors: Section<'colors'> = {}): SceneColors => ({ ...palette, glow: palette.accent, ...colors })

function drawColors(sheet: Sheet, palette: Palette, style: ThemeStyle): void {
  const colors = style.colors ?? {}
  const moving = style.shift ? drawnVariables(palette, colors, style.buttons?.fill) : {}
  for (const [name, color] of Object.entries({ ...styleVariables(palette, colors), ...moving })) sheet.variable(name, color)
  // A part may name the glow in a theme whose colors stay as well.
  if (!style.shift && colors.glow && style.css?.includes('--hb-glow')) sheet.variable('--hb-glow', colors.glow)
  if (colors.link) sheet.rule(scoped('[data-part="message"] a[href], a[href]:not([class])'), ['color: var(--hb-link)'])
  if (colors.selection) {
    sheet.rule(`${THEME_ROOT} ::selection`, [`background: ${style.shift ? 'var(--hb-selection)' : colors.selection}`, 'color: var(--hb-text)'])
  }
}

function drawType(sheet: Sheet, type: Section<'type'>): void {
  const text = type.font ? fontStack(type.font) : null
  const heading = type.headingFont ? fontStack(type.headingFont, 'system-ui, sans-serif') : null
  const code = type.codeFont ? fontStack(type.codeFont, 'ui-monospace, monospace') : null

  if (text) sheet.variable('--font-text', text)
  if (heading) {
    sheet.variable('--font-heading', heading)
    sheet.rule(scoped('.font-heading'), ['font-family: var(--font-heading)'])
  }
  if (code) {
    sheet.variable('--font-mono', code)
    sheet.variable('--default-mono-font-family', code)
    sheet.rule(scoped('.font-mono'), ['font-family: var(--font-mono)'])
  }
  if (type.size !== undefined) sheet.variable('--hb-theme-scale', cssNumber(type.size))
  if (type.weight !== undefined) sheet.variable('--weight-base', cssNumber(type.weight))
  if (type.tracking !== undefined) sheet.variable('--tracking-text', `${cssNumber(type.tracking)}em`)

  sheet.rule(`${THEME_ROOT} body`, [type.leading !== undefined && `line-height: ${cssNumber(type.leading)}`])
  sheet.rule(scoped('h1, h2, h3, h4'), [
    type.headingWeight !== undefined && `font-weight: ${cssNumber(type.headingWeight)}`,
    type.headingTracking !== undefined && `letter-spacing: ${cssNumber(type.headingTracking)}em`,
    type.headingCase && `text-transform: ${type.headingCase}`,
  ])
  sheet.rule(scoped('.eyebrow, .font-label'), [type.labelCase && `text-transform: ${type.labelCase}`])
}

/** The app's CSS reads these from its build step (ui/css-scale.ts): every corner, round thing and line follows them. */
function drawShape(sheet: Sheet, shape: Section<'shape'>): void {
  if (shape.radius !== undefined) {
    sheet.variable('--radius', `${cssNumber(shape.radius)}px`)
    sheet.variable('--hb-radius-scale', cssNumber(shape.radius / BASE_RADIUS))
  }
  if (shape.round !== undefined) sheet.variable('--hb-round', `${cssNumber(shape.round)}px`)
  if (shape.line !== undefined) sheet.variable('--hb-line', `${cssNumber(shape.line)}px`)
  if (shape.density !== undefined) sheet.variable('--spacing', `calc(0.25rem * ${cssNumber(shape.density)})`)
  if (shape.lineStyle) sheet.rule(`${THEME_ROOT} *, ${THEME_ROOT} ::before, ${THEME_ROOT} ::after`, [`--tw-border-style: ${shape.lineStyle}`])
}

function drawButtons(sheet: Sheet, palette: Palette, buttons: Section<'buttons'>, inks: Inks, moves: boolean): void {
  const font = buttons.font ? fontStack(buttons.font, 'system-ui, sans-serif') : null
  sheet.rule(scoped(BUTTON), [
    buttons.round !== undefined && `border-radius: ${cssNumber(buttons.round)}px`,
    buttons.line !== undefined && `border-width: ${cssNumber(buttons.line)}px`,
    buttons.case && `text-transform: ${buttons.case}`,
    buttons.weight !== undefined && `font-weight: ${cssNumber(buttons.weight)}`,
    buttons.tracking !== undefined && `letter-spacing: ${cssNumber(buttons.tracking)}em`,
    font && `font-family: ${font}`,
  ])
  drawButtonFill(sheet, palette, buttons.fill, moves)
  drawButtonShadow(sheet, buttons.shadow, inks)

  if (buttons.brackets) {
    const worded = scoped(`${BUTTON}:not([data-size^="icon"], [data-variant="link"])`)
    // Brackets are decoration: screen readers skip them where the alternative-text syntax is known.
    sheet.rule(`${worded}::before`, ['content: "["', 'content: "[" / ""'])
    sheet.rule(`${worded}::after`, ['content: "]"', 'content: "]" / ""'])
  }
}

/** The colors a main button that is not solid needs beside the accent: its words, and for a soft one what is behind them. */
function primaryFill(palette: Palette, fill: Section<'buttons'>['fill']): Record<string, string> {
  if (fill === 'outline' || fill === 'ghost') return { ink: readableInk(palette.accent, [palette.background, palette.surface]) }
  if (fill !== 'soft') return {}
  const soft = mix(palette.surface, palette.accent, 0.2)
  const softer = mix(palette.surface, palette.accent, 0.32)
  return { soft, softer, ink: readableInk(palette.text, [soft, softer]) }
}

/** The main button's fill. Outline and ghost fill in the accent on hover; every text color is one that reads there. */
function drawButtonFill(sheet: Sheet, palette: Palette, fill: Section<'buttons'>['fill'], moves: boolean): void {
  const primary = scoped(`${BUTTON}[data-variant="default"]`)
  const filled = `${primary}:is(:hover, [aria-expanded="true"])`
  const own = primaryFill(palette, fill)
  const color = (name: string) => (moves ? `var(--hb-accent-${name})` : own[name])

  if (fill === 'outline' || fill === 'ghost') {
    const edge = fill === 'outline' ? 'var(--hb-accent)' : 'transparent'
    sheet.rule(primary, ['background-color: transparent', `color: ${color('ink')}`, `border-color: ${edge}`])
    sheet.rule(filled, ['background-color: var(--hb-accent)', 'color: var(--hb-on-accent)'])
  } else if (fill === 'soft') {
    sheet.rule(primary, [`background-color: ${color('soft')}`, `color: ${color('ink')}`])
    sheet.rule(filled, [`background-color: ${color('softer')}`, `color: ${color('ink')}`])
  }
}

function drawButtonShadow(sheet: Sheet, shadow: Section<'buttons'>['shadow'], inks: Inks): void {
  const lifted = scoped(`${BUTTON}:not([data-variant="ghost"], [data-variant="link"])`)
  if (shadow === 'soft') {
    sheet.rule(lifted, [`box-shadow: ${FOCUS_RING}, 0 1px 2px rgb(0 0 0 / 0.14), 0 4px 12px rgb(0 0 0 / 0.12)`])
  } else if (shadow === 'hard') {
    sheet.rule(lifted, [`box-shadow: ${FOCUS_RING}, 3px 3px 0 0 ${inks.shadow.solid}`])
    sheet.rule(`${lifted}:active`, [`box-shadow: ${FOCUS_RING}, 1px 1px 0 0 ${inks.shadow.solid}`])
  } else if (shadow === 'glow') {
    sheet.rule(lifted, [`box-shadow: ${FOCUS_RING}, 0 0 0 1px ${inks.glow.faded(0.55)}, 0 0 14px ${inks.glow.faded(0.45)}`])
  }
}

/** The shadows of cards (`--hb-shadow`) and of what floats, menus and popovers (`--hb-float`). Soft keeps the app's own. */
function panelShadows(depth: (typeof DEPTHS)[number], inks: Inks): { card: string; float: string } | null {
  switch (depth) {
    case 'none':
      return { card: NO_SHADOW, float: NO_SHADOW }
    case 'deep':
      return {
        card: '0 2px 6px rgb(0 0 0 / 0.22), 0 18px 48px rgb(0 0 0 / 0.32)',
        float: '0 0 0 1px rgb(0 0 0 / 0.08), 0 4px 12px rgb(0 0 0 / 0.25), 0 32px 80px rgb(0 0 0 / 0.45)',
      }
    case 'hard':
      return { card: `4px 4px 0 0 ${inks.shadow.solid}`, float: `6px 6px 0 0 ${inks.shadow.solid}` }
    case 'glow':
      return {
        card: `0 0 0 1px ${inks.glow.faded(0.35)}, 0 0 22px ${inks.glow.faded(0.28)}`,
        float: `0 0 0 1px ${inks.glow.faded(0.5)}, 0 0 36px ${inks.glow.faded(0.35)}`,
      }
    case 'soft':
      return null
  }
}

function drawDepth(sheet: Sheet, depth: Section<'depth'>, inks: Inks): void {
  const shadows = depth.shadow ? panelShadows(depth.shadow, inks) : null
  if (shadows) {
    sheet.variable('--hb-shadow', shadows.card)
    sheet.variable('--hb-float', shadows.float)
  }
  if (depth.glow) {
    // Kept small, so the halo glows around letters and never washes them out.
    const blur = cssNumber(1 + depth.glow * 4)
    sheet.rule(`${THEME_ROOT} body`, [`text-shadow: 0 0 ${blur}px ${inks.glow.faded(0.15 + depth.glow * 0.4)}`])
  }
}

/** One background layer: its image, and how it is sized, placed and repeated. */
interface Layer {
  image: string
  size: string
  position: string
  repeat: string
}

/** A layer over the whole of what it paints, once. */
const whole = (image: string): Layer => ({ image, size: '100% 100%', position: '0 0', repeat: 'no-repeat' })
/** A layer tiled from the top left in tiles of `size`. */
const tiled = (image: string, size: string): Layer => ({ image, size, position: '0 0', repeat: 'repeat' })

/** A film-grain tile, drawn by the app, at this opacity. */
function grain(opacity: number): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter><rect width='100%' height='100%' filter='url(#n)' opacity='${cssNumber(opacity)}'/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}")`
}

/** Effects over everything, never in the way of a click. */
function drawEffects(sheet: Sheet, effects: Section<'effects'>): void {
  const layers: Layer[] = []
  if (effects.noise) layers.push(tiled(grain(0.05 + effects.noise * 0.13), '160px 160px'))
  if (effects.scanlines) {
    const stripe = rgba('#000000', 0.03 + effects.scanlines * 0.15)
    layers.push(whole(`repeating-linear-gradient(to bottom, ${stripe} 0 1px, transparent 1px 3px)`))
  }
  if (effects.vignette) {
    const edge = rgba('#000000', effects.vignette * 0.35)
    layers.push(whole(`radial-gradient(ellipse at center, transparent 55%, ${edge} 100%)`))
  }
  if (!layers.length) return

  sheet.rule(`${THEME_ROOT} body::after`, [
    'content: ""',
    'position: fixed',
    'inset: 0',
    'z-index: 2147483600',
    'pointer-events: none',
    `background-image: ${layers.map((layer) => layer.image).join(', ')}`,
    `background-size: ${layers.map((layer) => layer.size).join(', ')}`,
    `background-repeat: ${layers.map((layer) => layer.repeat).join(', ')}`,
  ])
}

function patternLayers(pattern: (typeof PATTERNS)[number], paint: string, size: number): Layer[] {
  const tile = `${size}px ${size}px`
  switch (pattern) {
    case 'grid':
      return [
        tiled(`linear-gradient(to right, ${paint} 1px, transparent 1px)`, tile),
        tiled(`linear-gradient(to bottom, ${paint} 1px, transparent 1px)`, tile),
      ]
    case 'dots':
      return [tiled(`radial-gradient(circle, ${paint} 1.25px, transparent 1.75px)`, tile)]
    case 'lines':
      return [tiled(`linear-gradient(to bottom, ${paint} 1px, transparent 1px)`, `100% ${size}px`)]
    case 'diagonal':
      return [whole(`repeating-linear-gradient(45deg, ${paint} 0 1px, transparent 1px ${size}px)`)]
    case 'none':
      return []
  }
}

/** How the image is sized: covering the window, or contained or tiled, at `size` percent of its height when given. */
function imageSize({ fit = 'cover', size }: Section<'backdrop'>): string {
  if (fit === 'cover') return 'cover'
  if (size !== undefined) return `auto ${cssNumber(size)}%`
  return fit === 'contain' ? 'contain' : 'auto'
}

/** The image and the veil over it, in the background color, that keeps text readable on it. */
function imageLayers(over: Ink, backdrop: Section<'backdrop'>, image: { url: string; veil: number }): Layer[] {
  const veil = over.faded(Math.max(image.veil, backdrop.dim ?? 0))
  const fit = backdrop.fit ?? 'cover'
  return [
    whole(`linear-gradient(${veil}, ${veil})`),
    {
      image: `url("${image.url}")`,
      size: imageSize(backdrop),
      position: backdrop.position ?? 'center',
      repeat: fit === 'tile' ? 'repeat' : 'no-repeat',
    },
  ]
}

/** Behind the window, from the top: pattern, veil, image, gradient. */
function drawBackdrop(sheet: Sheet, over: Ink, backdrop: Section<'backdrop'>, read: SheetExtras['image']): void {
  // Only an image the window read from the host, by a URL it made itself.
  const image = backdrop.image && read && IMAGE_URL.test(read.url) ? read : null
  const gradient = backdrop.gradient ? asBackground({ kind: 'gradient', value: backdrop.gradient }) : null
  const layers = [
    ...(backdrop.pattern ? patternLayers(backdrop.pattern, backdrop.patternColor?.toLowerCase() ?? 'var(--hb-border)', backdrop.patternSize ?? 24) : []),
    ...(image ? imageLayers(over, backdrop, image) : []),
    ...(gradient?.kind === 'gradient' ? [whole(gradient.value)] : []),
  ]
  if (!layers.length) return

  sheet.variable('--hb-bg-image', layers.map((layer) => layer.image).join(', '))
  const blur = image && backdrop.blur ? backdrop.blur : 0
  sheet.rule(`${THEME_ROOT} body::before`, [
    `background-size: ${layers.map((layer) => layer.size).join(', ')}`,
    `background-position: ${layers.map((layer) => layer.position).join(', ')}`,
    `background-repeat: ${layers.map((layer) => layer.repeat).join(', ')}`,
    blur > 0 && `filter: blur(${cssNumber(blur)}px)`,
    blur > 0 && `inset: -${cssNumber(blur * 2)}px`,
  ])
}
