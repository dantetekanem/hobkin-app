import { channels, contrast, type Palette } from './appearance.ts'
import type { ThemeStyle } from './theme-style.ts'

/**
 * Colors that move (084-theme-styles). A theme's `shift` names moments, each a set of colors, and the window goes from
 * the theme's own colors through each moment and back, round after round. The round is worked out once, as a list of
 * steps, so the colors a window shows are exactly the colors that were checked.
 *
 * A step costs the window one pass over its whole page, whatever it changes: 11 to 20 ms, measured in WebKit on 1,700
 * elements. So a step comes only once a color has moved as far as an eye can tell, and at most once a second.
 */

type ThemeColors = NonNullable<ThemeStyle['colors']>
type Shift = NonNullable<ThemeStyle['shift']>
/** A color a moment can change: one of the five, or one of the style's. The ink on the accent is worked out. */
export type ShiftKey = keyof Shift['moments'][number]
type Named = Partial<Record<ShiftKey, string>>

/** How far a step moves a color, as a distance in OKLab: about the least an eye tells apart. */
export const JUST_SEEN = 0.02
/** The shortest a step lasts, in seconds. */
const SHORTEST_STEP = 1
const FIVE = ['background', 'surface', 'text', 'muted', 'accent'] as const

/** A theme as it is for one step of its round. */
export interface ShiftStep {
  /** When it begins, as a share of the round. */
  at: number
  /** The moment it is on its way from, 0 for the theme's own colors, and how far it is to the next one. */
  moment: number
  onTheWay: number
  palette: Palette
  colors: ThemeColors
}

// ————— Color, in OKLab, where equal distances look equal

type Lab = readonly [number, number, number]

const toLight = (channel: number) => {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}
const toChannel = (light: number) => {
  const value = light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055
  return Math.round(Math.min(1, Math.max(0, value)) * 255)
}

function oklab(hex: string): Lab {
  const [r, g, b] = channels(hex).map(toLight) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function hexOf([lightness, a, b]: Lab): string {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  const mixed = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  return `#${mixed.map((light) => toChannel(light).toString(16).padStart(2, '0')).join('')}`
}

const distance = (from: Lab, to: Lab) => Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])

/** How far apart two #rrggbb colors look: 0.02 is about the least an eye tells apart. */
export const colorDistance = (from: string, to: string): number => distance(oklab(from), oklab(to))

// ————— The round

/** A theme's own colors by name, lowercase: the five, and the style's. */
function ownColors(palette: Palette, colors: ThemeColors): Named {
  const { onAccent: _ink, ...named } = colors
  return lowercase({ ...palette, ...named })
}

const lowercase = (colors: Named): Named => Object.fromEntries(Object.entries(colors).map(([key, color]) => [key, color.toLowerCase()]))

/** The colors a shift changes that the theme itself does not set, so they have nowhere to start from. */
export function shiftUnset(palette: Palette, style: ThemeStyle): ShiftKey[] {
  const own = ownColors(palette, style.colors ?? {})
  const named = new Set((style.shift?.moments ?? []).flatMap((moment) => Object.keys(moment) as ShiftKey[]))
  return [...named].filter((key) => own[key] === undefined)
}

/** Black or white, whichever reads better on the accent it reads worst on, so the ink never flips as the accent moves. */
function inkFor(accents: readonly string[]): string {
  const worst = (ink: string) => Math.min(...accents.map((accent) => contrast(ink, accent)))
  return worst('#000000') >= worst('#ffffff') ? '#000000' : '#ffffff'
}

/** The way from one moment to the next, cut into steps: how many, and the colors after a share of it. */
function leg(from: Named, to: Named, most: number): { count: number; after: (share: number) => Named } {
  const moving = (Object.keys(from) as ShiftKey[]).filter((key) => to[key] !== from[key])
  const paths = moving.map((key) => [key, oklab(from[key]!), oklab(to[key]!)] as const)
  const farthest = Math.max(0, ...paths.map(([, start, end]) => distance(start, end)))
  const after = (share: number): Named => {
    // The moment itself is its own colors, to the last digit.
    if (share === 0) return from
    const mixed = paths.map(([key, start, end]) => [key, hexOf([0, 1, 2].map((axis) => start[axis]! + (end[axis]! - start[axis]!) * share) as unknown as Lab)])
    return { ...from, ...Object.fromEntries(mixed) }
  }
  return { count: Math.min(most, Math.max(1, Math.ceil(farthest / JUST_SEEN))), after }
}

/** Every step of a theme's round, from its own colors at 0. Empty when its colors stay. */
export function shiftSteps(palette: Palette, style: ThemeStyle): ShiftStep[] {
  const { shift } = style
  if (!shift) return []
  const own = ownColors(palette, style.colors ?? {})
  const stops = [own, ...shift.moments.map((moment) => ({ ...own, ...lowercase(moment) })), own]
  const legs = stops.length - 1
  const mostSteps = Math.max(1, Math.floor(shift.seconds / legs / SHORTEST_STEP))
  const ink = style.colors?.onAccent?.toLowerCase() ?? null

  const steps: ShiftStep[] = []
  let before = ''
  for (let moment = 0; moment < legs; moment++) {
    const { count, after } = leg(stops[moment]!, stops[moment + 1]!, mostSteps)
    for (let index = 0; index < count; index++) {
      const named = after(index / count)
      // A moment that changes nothing lets the colors before it stay.
      const said = JSON.stringify(named)
      if (said === before) continue
      before = said
      const colors: ThemeColors = { ...named, onAccent: ink ?? '' }
      for (const key of FIVE) delete (colors as Named)[key]
      const five = Object.fromEntries(FIVE.map((key) => [key, named[key]])) as Palette
      steps.push({ at: (moment + index / count) / legs, moment, onTheWay: index / count, palette: five, colors })
    }
  }
  const accentInk = ink ?? inkFor(steps.map((step) => step.palette.accent))
  for (const { colors } of steps) colors.onAccent = accentInk
  return steps
}

// ————— The clock

/** Which step a round is at by the clock on the wall, so a window opened again goes on about where it was. */
export function stepAt(steps: readonly { at: number }[], { seconds }: Pick<Shift, 'seconds'>, now: number): number {
  const phase = ((now / 1000) % seconds) / seconds
  return Math.max(0, steps.findLastIndex((step) => step.at <= phase))
}

/** How many milliseconds a step shows before the next one takes over. The last one ends with the round. */
export function stepLasts(steps: readonly { at: number }[], { seconds }: Pick<Shift, 'seconds'>, index: number): number {
  return ((steps[index + 1]?.at ?? 1) - steps[index]!.at) * seconds * 1000
}
