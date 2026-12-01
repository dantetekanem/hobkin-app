/**
 * The build step that lets one setting reach every size the app's CSS writes as a fixed number. Most of the app's text,
 * corners and lines are Tailwind utilities with pixel values, such as text-[13px], rounded-[18px] and border. Each
 * becomes a calc over a variable whose fallback is the value as written, so with nothing set every size is exactly as
 * before. Text scales with --hb-font-scale (the Text size setting and a theme's size), corners with
 * --hb-radius-scale, fully round corners become --hb-round, and line widths follow --hb-line (084-theme-styles).
 */

/** The part of a PostCSS declaration this step reads and writes. */
interface Declaration {
  prop: string
  value: string
}

/** Pixels from this many up draw fully round: Tailwind's rounded-full and the app's 999px and 9999px pills. */
const ROUND_PX = 999
/** Lines wider than this are drawings, not borders, and keep their width. */
const LINE_MAX_PX = 8

const FONT_SIZE = /^(?:[\d.]+(?:px|rem)|var\(--text-[\w-]+\))$/
const PIXELS = /^(\d*\.?\d+(?:e[+-]?\d+)?)px$/i
const INFINITE = /^calc\(\s*infinity\s*\*\s*1px\s*\)$/i

const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left', 'start-start', 'start-end', 'end-start', 'end-end']
const SIDES = ['top', 'right', 'bottom', 'left', 'inline', 'block', 'inline-start', 'inline-end', 'block-start', 'block-end']
const RADIUS = new Set(['border-radius', ...CORNERS.map((corner) => `border-${corner}-radius`)])
const LINE = new Set(['border', 'border-width', ...SIDES.flatMap((side) => [`border-${side}`, `border-${side}-width`])])

/** A value's parts at top-level spaces, keeping a function's arguments together. */
function tokens(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of value.trim()) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (/\s/.test(char) && depth === 0) {
      if (current) parts.push(current)
      current = ''
    } else current += char
  }
  if (current) parts.push(current)
  return parts
}

/** The value with each pixel length in it changed, or the value itself when none changed. */
function mapPixelLengths(value: string, change: (token: string, pixels: number) => string): string {
  const parts = tokens(value)
  const changed = parts.map((token) => {
    const pixels = PIXELS.exec(token)?.[1]
    return pixels === undefined ? token : change(token, Number(pixels))
  })
  return changed.some((token, index) => token !== parts[index]) ? changed.join(' ') : value
}

/** A fixed text size scales with --hb-font-scale. */
export function scaleFontSize(value: string): string {
  return FONT_SIZE.test(value) ? `calc(${value} * var(--hb-font-scale, 1))` : value
}

/** Pixel corners scale with --hb-radius-scale; fully round ones become --hb-round. Corners from --radius already follow it. */
export function scaleRadius(value: string): string {
  if (INFINITE.test(value.trim())) return `var(--hb-round, ${value.trim()})`
  return mapPixelLengths(value, (token, pixels) => {
    if (pixels === 0) return token
    return pixels >= ROUND_PX ? `var(--hb-round, ${token})` : `calc(${token} * var(--hb-radius-scale, 1))`
  })
}

/** Border widths in pixels follow --hb-line: one pixel is the line, two pixels twice it. Shorthands keep their style and color. */
export function scaleLine(value: string): string {
  return mapPixelLengths(value, (token, pixels) => {
    if (pixels === 0 || pixels > LINE_MAX_PX) return token
    return pixels === 1 ? 'var(--hb-line, 1px)' : `calc(var(--hb-line, 1px) * ${pixels})`
  })
}

function scaled(prop: string, value: string): string {
  if (prop === 'font-size') return scaleFontSize(value)
  if (RADIUS.has(prop)) return scaleRadius(value)
  if (LINE.has(prop)) return scaleLine(value)
  return value
}

/** Rewrites one declaration. A rewritten value is left alone when PostCSS visits it again. */
export function scaleDeclaration(declaration: Declaration): void {
  const value = scaled(declaration.prop.toLowerCase(), declaration.value)
  if (value !== declaration.value) declaration.value = value
}

/** The PostCSS plugin Vite runs over every stylesheet, Tailwind's output included. */
export const cssScale = { postcssPlugin: 'hobkin-css-scale', Declaration: scaleDeclaration }
