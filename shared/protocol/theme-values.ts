import { asBackground, contrast, mix } from './appearance.ts'

/**
 * The values a custom theme may write (084-theme-styles): font lists, colors as they show over a background, and
 * gradients of #rrggbb colors. Each is read strictly and written out again. The style's checks, its part CSS and its
 * stylesheet all read them here, so they agree on what a value means.
 */

/** Reading text needs 4.5 to 1 (WCAG AA). */
export const READABLE = 4.5

/** Why a value is refused, in words. */
export type Problem = string

/** A contrast ratio as a problem says it: rounded down, so 4.48 never reads as a passing 4.5. */
export const roundedDown = (ratio: number) => Math.floor(ratio * 10) / 10

/** Why `fore` does not read on `back`, or nothing when it does. */
export function unreadable(label: string, fore: string, back: string): Problem[] {
  const ratio = contrast(fore, back)
  if (ratio >= READABLE) return []
  return [`${label} is ${roundedDown(ratio)} to 1. Reading needs ${READABLE}.`]
}

/** A #rgb color written as #rrggbb. Any other color comes back as it was. */
export function fullHex(color: string): string {
  if (color.length !== 4) return color
  const digits = [...color.slice(1)].map((digit) => digit + digit)
  return `#${digits.join('')}`
}

/** A #rrggbb or #rrggbbaa color as it shows over `back`. */
export function over(color: string, back: string): string {
  const solid = color.slice(0, 7).toLowerCase()
  if (color.length !== 9) return solid
  const alpha = Number.parseInt(color.slice(7), 16) / 255
  return mix(back, solid, alpha)
}

// ————— Fonts

const GENERIC_FONTS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji'])
const FONT_NAME = /^[a-z0-9][a-z0-9 -]{0,47}$/i
const MOST_FONTS = 4
/** Faces that draw letters as pictures: a theme set in one would leave nothing to read. */
const PICTURE_FONTS = new Set(['webdings', 'wingdings', 'wingdings 2', 'wingdings 3', 'zapf dingbats', 'zapfdingbats', 'symbol', 'bodoni ornaments', 'lastresort', 'noto sans symbols', 'noto sans symbols 2'])
/** The bundled faces by the names people use for them, and the family names their files declare. */
const BUNDLED_FONTS: Readonly<Record<string, string>> = {
  'space grotesk': 'Space Grotesk Variable',
  inter: 'Inter Variable',
  geist: 'Geist Variable',
  'dm sans': 'DM Sans Variable',
  figtree: 'Figtree Variable',
  'jetbrains mono': 'JetBrains Mono Variable',
}

export const FONT_PROBLEM: Problem =
  'must be up to four font names of letters, digits, spaces and hyphens, comma separated, such as "JetBrains Mono, monospace", and none that draws letters as pictures, such as Webdings'

/**
 * A font list as a CSS `font-family` value, with `fallback` after it unless it already ends in a generic family. Null
 * when it is not a list of up to four names a theme may use. A name is never a URL, so nothing downloads.
 */
export function fontStack(list: string, fallback?: string): string | null {
  const names = list.split(',').map((name) => name.trim().replace(/^(["'])(.*)\1$/, '$2').trim())
  if (names.length > MOST_FONTS || names.some((name) => !name)) return null

  const families: string[] = []
  for (const name of names) {
    const family = fontFamily(name)
    if (!family) return null
    families.push(family)
  }

  const endsGeneric = GENERIC_FONTS.has(families[families.length - 1]!)
  return fallback && !endsGeneric ? `${families.join(', ')}, ${fallback}` : families.join(', ')
}

/** One font name as CSS: a generic family bare, any other quoted, a bundled one by its files' name. Null when it may not be used. */
function fontFamily(name: string): string | null {
  const key = name.toLowerCase().replace(/\s+/g, ' ')
  if (GENERIC_FONTS.has(key)) return key
  if (!FONT_NAME.test(name) || PICTURE_FONTS.has(key)) return null

  // Own keys only, so a font named "constructor" is not found on the object's prototype.
  const family = Object.hasOwn(BUNDLED_FONTS, key) ? BUNDLED_FONTS[key]! : name.replace(/\s+/g, ' ')
  return `"${family}"`
}

// ————— Gradients

const HEX_COLORS = /#[0-9a-f]{3,8}\b/g
const NUMBERS = /-?(?:\d+\.?\d*|\.\d+)(?:deg|turn|rad|grad|px|em|rem|%)?/g
const WORDS = /[a-z][a-z-]*/g
/** The words a gradient may hold besides numbers and #rrggbb colors. */
const GRADIENT_WORDS = new Set([
  'linear-gradient', 'radial-gradient', 'conic-gradient', 'repeating-linear-gradient', 'repeating-radial-gradient', 'repeating-conic-gradient',
  'to', 'left', 'right', 'top', 'bottom', 'center', 'circle', 'ellipse', 'at', 'from', 'transparent',
  'closest-side', 'closest-corner', 'farthest-side', 'farthest-corner', 'in', 'srgb', 'oklab', 'oklch', 'hsl', 'shorter', 'longer', 'hue',
])

/**
 * A gradient's colors, each #rrggbb or #rrggbbaa, or why it is not one CSS gradient made of hex colors. Its colors
 * must be hex, so what text sits on can be checked.
 */
export function gradientStops(value: string): string[] | Problem {
  const gradient = asBackground({ kind: 'gradient', value })
  if (gradient?.kind !== 'gradient') return 'must be one CSS gradient of #rrggbb colors and stops, such as linear-gradient(160deg, #0b0f0c, #0f1f14)'

  const stops = gradient.value.match(HEX_COLORS) ?? []
  if (stops.some((stop) => ![4, 7, 9].includes(stop.length))) return 'colors must be #rgb, #rrggbb or #rrggbbaa'

  const words = gradient.value.replace(HEX_COLORS, ' ').replace(NUMBERS, ' ').match(WORDS) ?? []
  const unknown = words.find((word) => !GRADIENT_WORDS.has(word))
  if (unknown) return `uses "${unknown}"; write its colors as #rrggbb`

  return stops.map(fullHex)
}
