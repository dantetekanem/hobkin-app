import { contrast, type Palette } from './appearance.ts'
import type { ThemeStyle } from './theme-style.ts'
import { FONT_PROBLEM, fontStack, fullHex, gradientStops, over, unreadable, type Problem } from './theme-values.ts'

/**
 * CSS for named parts of the app (084-theme-styles): the `css` a custom theme's style may hold. It is real CSS, limited
 * to parts, states and properties listed here, so a theme changes how things look and never hides, covers, moves or
 * relabels them. `partCss` reads it and writes every rule out again from what it understood: selectors from the parts
 * table, values from each property's grammar. Nothing the agent wrote reaches the page as written.
 */

type ThemeColors = NonNullable<ThemeStyle['colors']>

/** The theme's selector prefix. Every rule a style makes applies only while its custom theme is on. */
export const THEME_ROOT = ':root[data-palette="custom"][data-theme-style]'
/** The app's buttons (`components/ui/button.tsx`). */
export const BUTTON = '[data-slot="button"]'

const MOST_RULES = 120
const MOST_DECLARATIONS = 40

// ————— Parts

interface Part {
  selector: string
  variants?: Readonly<Record<string, string>>
  /** States that mean something else on this part than on the others. */
  states?: Readonly<Record<string, string>>
  description: string
}

const FIELD = ':is([data-slot="input"], textarea, select, [data-slot="select-trigger"], input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="color"], [type="hidden"])):not([data-part="composer"] *)'
const MENU = ':is([data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"], [data-slot="select-content"], [data-slot="popover-content"])'
const MENU_ITEM = ':is([data-slot="dropdown-menu-item"], [data-slot="dropdown-menu-checkbox-item"], [data-slot="dropdown-menu-radio-item"], [data-slot="dropdown-menu-sub-trigger"], [data-slot="select-item"])'

/** The parts a theme's CSS can name, what each one is in the page, and its variants. */
export const THEME_PARTS: Readonly<Record<string, Part>> = {
  window: {
    selector: 'body',
    description: 'The whole window: its default font, spacing and text glow.',
  },
  button: {
    selector: BUTTON,
    variants: {
      primary: `${BUTTON}[data-variant="default"]`,
      outline: `${BUTTON}[data-variant="outline"]`,
      secondary: `${BUTTON}[data-variant="secondary"]`,
      ghost: `${BUTTON}[data-variant="ghost"]`,
      danger: `${BUTTON}[data-variant="destructive"]`,
      link: `${BUTTON}[data-variant="link"]`,
      icon: `${BUTTON}[data-size^="icon"]`,
    },
    description: 'Buttons. primary is the main one in the accent.',
  },
  input: {
    selector: FIELD,
    states: { focus: ':focus' },
    description: 'Text fields and choosers, apart from the composer.',
  },
  composer: {
    selector: '[data-part="composer"]',
    states: { focus: ':focus-within' },
    description: 'The box the user writes to Hobkin in.',
  },
  message: {
    selector: '[data-part="message"]',
    variants: {
      user: '[data-part="message"][data-role="user"]',
      hobkin: '[data-part="message"][data-role="hobkin"]',
    },
    description: "A message's text in the chat: the user's own in a bubble, Hobkin's beside it.",
  },
  card: {
    selector: '[data-part="card"]',
    description: 'Cards and tiles on Home and in Settings.',
  },
  step: {
    selector: '.aa-card:not(.aa-card *)',
    description: 'What an agent did, each in a box of its own: a command, the files it read, a change. The line around it is a box-shadow, `inset 0 0 0 1px`.',
  },
  menu: {
    selector: MENU,
    description: 'Menus, choosers and popovers.',
  },
  'menu-item': {
    selector: MENU_ITEM,
    states: { hover: ':is(:hover, [data-highlighted])' },
    description: 'A row in a menu or chooser.',
  },
  tooltip: {
    selector: '[data-slot="tooltip-content"]',
    description: 'Tooltips.',
  },
  dialog: {
    selector: '[data-slot="dialog-content"]',
    description: 'Dialogs.',
  },
  switch: {
    selector: '[data-slot="switch"]',
    variants: { on: '[data-slot="switch"][data-checked]' },
    description: 'On and off switches.',
  },
  heading: {
    selector: ':is(h1, h2, h3, h4)',
    description: 'Headings.',
  },
  label: {
    selector: ':is(.eyebrow, .font-label)',
    description: 'Small labels above groups.',
  },
  link: {
    selector: 'a[href]',
    description: 'Links.',
  },
  code: {
    selector: ':is(pre, code)',
    variants: { block: 'pre', inline: ':not(pre) > code' },
    description: 'Code, as a block or inline.',
  },
  kbd: {
    selector: ':is(kbd, [data-slot="kbd"])',
    description: 'Keys, such as ⌘K.',
  },
}

const STATES: Readonly<Record<string, string>> = {
  hover: ':hover',
  active: ':active',
  focus: ':focus-visible',
  disabled: ':is(:disabled, [aria-disabled="true"], [data-disabled])',
}

/** An entry of a table by its own key, so a name such as "constructor" is never found on the object's prototype. */
function own<Value>(table: Readonly<Record<string, Value>> | undefined, key: string): Value | undefined {
  return table && Object.hasOwn(table, key) ? table[key] : undefined
}

const SELECTOR = /^([a-z][a-z-]*)(?:\.([a-z][a-z0-9-]*))?(?::([a-z][a-z-]*))?$/

/** One `part`, `part.variant`, `part:state` or `part.variant:state` as the page has it, scoped to the custom theme. */
function partSelector(text: string): string | { problem: Problem } {
  const match = SELECTOR.exec(text)
  if (!match) return { problem: `"${text}" is not a part. Write part, part.variant or part:state, such as button.primary:hover.` }
  const [, name = '', variant, state] = match

  const part = own(THEME_PARTS, name)
  if (!part) return { problem: `"${name}" is not a part. Parts: ${Object.keys(THEME_PARTS).join(', ')}.` }

  let selector = part.selector
  if (variant !== undefined) {
    const chosen = own(part.variants, variant)
    if (!chosen) {
      const variants = part.variants ? `the variants ${Object.keys(part.variants).join(', ')}` : 'no variants'
      return { problem: `${name} has ${variants}, not "${variant}".` }
    }
    selector = chosen
  }
  if (state !== undefined) {
    const pseudo = own(part.states, state) ?? own(STATES, state)
    if (!pseudo) return { problem: `"${state}" is not a state. States: ${Object.keys(STATES).join(', ')}.` }
    selector += pseudo
  }
  return `${THEME_ROOT} ${selector}`
}

// ————— Values

/** The theme colors a part's CSS may use by name, and which color each is in this theme when it is known. */
function themeVariables(palette: Palette, colors: ThemeColors): Map<string, string | null> {
  const onAccent = contrast(palette.accent, '#000000') >= contrast(palette.accent, '#ffffff') ? '#000000' : '#ffffff'
  return new Map<string, string | null>([
    ['--hb-bg', palette.background],
    ['--hb-surface', palette.surface],
    ['--hb-text', palette.text],
    ['--hb-muted', palette.muted],
    ['--hb-accent', palette.accent],
    ['--hb-on-accent', colors.onAccent ?? onAccent],
    ['--hb-surface-2', colors.raised ?? null],
    ['--hb-link', colors.link ?? null],
    ['--hb-focus', colors.focus ?? null],
    ['--hb-glow', colors.glow ?? palette.accent],
    ['--hb-ok', colors.ok ?? null],
    ['--hb-warn', colors.warn ?? null],
    ['--hb-bad', colors.bad ?? null],
    ['--hb-code-bg', colors.codeBackground ?? null],
    ['--hb-code-text', colors.codeText ?? null],
    ['--hb-border', colors.border ?? null],
    ['--hb-border-strong', colors.borderStrong ?? null],
  ])
}

/** What a declaration was written out as, and what it says about the colors its text sits on. */
interface Read {
  css: string
  /** The text color, when the declaration sets one. */
  text?: string
  /** The background color, or transparent. */
  back?: string
  /** A gradient's colors. */
  stops?: string[]
}

/** How one property reads its value. */
type Grammar = (value: string, variables: Map<string, string | null>) => Read | Problem

/** A value's parts at top-level spaces or commas, keeping a function's arguments together. Null when its parentheses do not balance. */
function split(value: string, separator: ' ' | ','): string[] | null {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of value) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (depth < 0) return null

    const separates = separator === ' ' ? /\s/.test(char) : char === ','
    if (separates && depth === 0) {
      if (current.trim()) parts.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  if (depth !== 0) return null
  if (current.trim()) parts.push(current.trim())
  return parts
}

type Bounds = readonly [number, number]

/** The sizes a length may have, by unit. A unit left out is refused. */
interface Limits {
  px?: Bounds
  em?: Bounds
  percent?: Bounds
  /** A number without a unit, such as a line height. */
  number?: Bounds
}

const LENGTH = /^(-?(?:\d+\.?\d*|\.\d+))(px|em|rem|%)?$/
const cssNumber = (value: number) => String(Math.round(value * 1000) / 1000)

/** A length within its limits, written out again, or null. A bare 0 is a length where 0px is. */
function length(token: string, limits: Limits): string | null {
  const match = LENGTH.exec(token)
  if (!match) return null
  const value = Number(match[1])
  const unit = match[2]
  const within = (bounds: Bounds | undefined) => bounds !== undefined && value >= bounds[0] && value <= bounds[1]

  if (unit === undefined) {
    if (value === 0 && within(limits.px)) return '0'
    return within(limits.number) ? cssNumber(value) : null
  }
  if (unit === 'px') return within(limits.px) ? `${cssNumber(value)}px` : null
  if (unit === '%') return within(limits.percent) ? `${cssNumber(value)}%` : null
  return within(limits.em) ? `${cssNumber(value)}${unit}` : null
}

function describeLimits({ px, em, percent, number }: Limits): string {
  const ranges = [
    px && `${px[0]}px to ${px[1]}px`,
    em && `${em[0]}em to ${em[1]}em`,
    percent && `${percent[0]}% to ${percent[1]}%`,
    number && `a number from ${number[0]} to ${number[1]}`,
  ]
  return ranges.filter(Boolean).join(' or ')
}

/** Which colors a property takes beyond solid #rrggbb and theme colors. */
interface ColorRules {
  alpha?: boolean
  transparent?: boolean
  current?: boolean
  /** Only a color whose value is known, so what reads on it can be checked. */
  known?: boolean
}

interface PartColor {
  css: string
  /** The color it is, when known: what the readability check compares. */
  value?: string
}

/** A color let through by so many percent: how a theme color, which has no #rrggbbaa of its own, is faded. */
const FADED = /^color-mix\(\s*in srgb\s*,\s*(#[0-9a-f]{3,6}|var\(--hb-[a-z0-9-]+\))\s+(\d{1,2}(?:\.\d+)?|100)%\s*,\s*transparent\s*\)$/

/** A color a part may use, written out again with its value when known. */
function partColor(token: string, variables: Map<string, string | null>, rules: ColorRules): PartColor | Problem {
  const lower = token.toLowerCase()
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(lower)) {
    const solid = fullHex(lower)
    return { css: solid, value: solid }
  }
  if (/^#[0-9a-f]{8}$/.test(lower)) {
    return rules.alpha ? { css: lower } : `${token} has transparency; use a solid #rrggbb color here`
  }
  if (lower === 'transparent' && rules.transparent) return { css: 'transparent', value: 'transparent' }
  if (lower === 'currentcolor' && rules.current) return { css: 'currentColor' }

  const variable = /^var\((--hb-[a-z0-9-]+)\)$/.exec(lower)?.[1]
  if (variable) {
    if (!variables.has(variable)) return `${variable} is not a theme color; use one of ${[...variables.keys()].join(', ')}`
    const value = variables.get(variable)
    if (rules.known && !value) {
      return `${variable} is not set by this theme, so what reads on it cannot be checked; set it in style.colors or use a #rrggbb color`
    }
    return value ? { css: `var(${variable})`, value } : { css: `var(${variable})` }
  }

  const faded = FADED.exec(lower)
  if (faded) {
    if (!rules.alpha) return `${token} has transparency; use a solid #rrggbb color here`
    const color = partColor(faded[1]!, variables, {})
    return typeof color === 'string' ? color : { css: `color-mix(in srgb, ${color.css} ${cssNumber(Number(faded[2]))}%, transparent)` }
  }

  const also = [rules.alpha && ', #rrggbbaa', rules.transparent && ', transparent'].filter(Boolean).join('')
  return `${token} is not a color here; use #rrggbb${also} or var(--hb-…)`
}

// ————— Grammars

const LINE_COLOR: ColorRules = { alpha: true, transparent: true, current: true }
const LINE_WIDTH: Limits = { px: [0, 8] }
const BORDER_STYLES = ['none', 'solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'inset', 'outset']
const OUTLINE_STYLES = [...BORDER_STYLES, 'auto']
const RADIUS: Limits = { px: [0, 999], percent: [0, 50], em: [0, 4] }
const PADDING: Limits = { px: [0, 48], em: [0, 3] }

/** One word from a list. */
function keyword(words: readonly string[]): Grammar {
  return (value) => {
    const lower = value.toLowerCase()
    return words.includes(lower) ? { css: lower } : `must be one of ${words.join(', ')}`
  }
}

/** Up to `count` words from a list, as `border-style` takes one per side. */
function keywords(words: readonly string[], count: number): Grammar {
  return (value) => {
    const tokens = split(value.toLowerCase(), ' ') ?? []
    const fits = tokens.length >= 1 && tokens.length <= count && tokens.every((token) => words.includes(token))
    return fits ? { css: tokens.join(' ') } : `must be one to ${count} of ${words.join(', ')}`
  }
}

/** Up to `count` lengths, as `padding` and `border-radius` take one per side or corner. */
function lengths(limits: Limits, count = 4): Grammar {
  return (value) => {
    const tokens = split(value, ' ')
    if (!tokens || !tokens.length || tokens.length > count) return `must be ${count === 1 ? 'one length' : `one to ${count} lengths`}`
    const read = tokens.map((token) => length(token, limits))
    return read.every((token) => token !== null) ? { css: read.join(' ') } : `must be ${describeLimits(limits)}`
  }
}

/** One of `words`, else what `grammar` reads, as `line-height: normal` or `line-height: 1.4`. */
function wordOr(words: readonly string[], grammar: Grammar): Grammar {
  return (value, variables) => {
    const lower = value.toLowerCase()
    return words.includes(lower) ? { css: lower } : grammar(value, variables)
  }
}

/** Up to `count` colors, as `border-color` takes one per side. */
function colors(rules: ColorRules, count = 4): Grammar {
  return (value, variables) => {
    const tokens = split(value, ' ')
    if (!tokens || !tokens.length || tokens.length > count) return `must be ${count === 1 ? 'one color' : `one to ${count} colors`}`
    const read: string[] = []
    for (const token of tokens) {
      const color = partColor(token, variables, rules)
      if (typeof color === 'string') return color
      read.push(color.css)
    }
    return { css: read.join(' ') }
  }
}

/** `<width> || <style> || <color>`, as `border` and `outline` take them, each at most once and in any order. */
function line(styles: readonly string[]): Grammar {
  return (value, variables) => {
    const tokens = split(value, ' ')
    if (!tokens || !tokens.length || tokens.length > 3) return 'must be a width, a style and a color'
    let width: string | undefined
    let style: string | undefined
    let paint: string | undefined

    for (const token of tokens) {
      const lower = token.toLowerCase()
      const size = length(lower, LINE_WIDTH)
      if (size !== null && width === undefined) {
        width = size
      } else if (styles.includes(lower) && style === undefined) {
        style = lower
      } else if (paint === undefined) {
        const color = partColor(token, variables, LINE_COLOR)
        if (typeof color === 'string') return color
        paint = color.css
      } else {
        return 'must be a width, a style and a color, each once'
      }
    }
    return { css: [width, style, paint].filter(Boolean).join(' ') }
  }
}

/** Up to four shadows: x and y offsets, then blur, then (for a box shadow) spread; a color; a box shadow may be inset. */
function shadows(kind: 'box' | 'text'): Grammar {
  const offset: Limits = { px: kind === 'box' ? [-40, 40] : [-20, 20] }
  const blur: Limits = { px: kind === 'box' ? [0, 80] : [0, 40] }
  const spread: Limits = { px: [-20, 20] }
  // The limits of each size in the order a shadow gives them.
  const sizeLimits = kind === 'box' ? [offset, offset, blur, spread] : [offset, offset, blur]

  return (value, variables) => {
    if (value.toLowerCase() === 'none') return { css: 'none' }
    const list = split(value, ',')
    if (!list || !list.length || list.length > 4) return 'must be none or one to four shadows'

    const written: string[] = []
    for (const shadow of list) {
      const tokens = split(shadow, ' ') ?? []
      let inset = false
      let paint: string | undefined
      const sizes: string[] = []

      for (const token of tokens) {
        if (kind === 'box' && token.toLowerCase() === 'inset' && !inset) {
          inset = true
        } else if (LENGTH.test(token)) {
          const limits = sizeLimits[sizes.length]
          const size = limits && length(token, limits)
          if (!size) return `"${shadow}" has a size out of range: offsets ${describeLimits(offset)}, blur ${describeLimits(blur)}`
          sizes.push(size)
        } else if (paint === undefined) {
          const color = partColor(token, variables, LINE_COLOR)
          if (typeof color === 'string') return color
          paint = color.css
        } else {
          return `"${shadow}" is not a shadow`
        }
      }

      if (sizes.length < 2) return `"${shadow}" needs an x and a y offset`
      written.push([inset && 'inset', ...sizes, paint].filter(Boolean).join(' '))
    }
    return { css: written.join(', ') }
  }
}

/** What each property a part may set accepts. Anything not here is refused. */
const PROPERTIES: Readonly<Record<string, Grammar>> = {
  color: (value, variables) => {
    const color = partColor(value, variables, { known: true })
    return typeof color === 'string' ? color : { css: color.css, text: color.value }
  },
  'background-color': (value, variables) => {
    const color = partColor(value, variables, { known: true, transparent: true })
    return typeof color === 'string' ? color : { css: color.css, back: color.value }
  },
  'background-image': (value) => {
    if (value.toLowerCase() === 'none') return { css: 'none' }
    const stops = gradientStops(value)
    return typeof stops === 'string' ? stops : { css: value.trim().toLowerCase(), stops }
  },
  border: line(BORDER_STYLES),
  'border-top': line(BORDER_STYLES),
  'border-right': line(BORDER_STYLES),
  'border-bottom': line(BORDER_STYLES),
  'border-left': line(BORDER_STYLES),
  'border-width': lengths(LINE_WIDTH),
  'border-top-width': lengths(LINE_WIDTH, 1),
  'border-right-width': lengths(LINE_WIDTH, 1),
  'border-bottom-width': lengths(LINE_WIDTH, 1),
  'border-left-width': lengths(LINE_WIDTH, 1),
  'border-style': keywords(BORDER_STYLES, 4),
  'border-top-style': keyword(BORDER_STYLES),
  'border-right-style': keyword(BORDER_STYLES),
  'border-bottom-style': keyword(BORDER_STYLES),
  'border-left-style': keyword(BORDER_STYLES),
  'border-color': colors(LINE_COLOR),
  'border-top-color': colors(LINE_COLOR, 1),
  'border-right-color': colors(LINE_COLOR, 1),
  'border-bottom-color': colors(LINE_COLOR, 1),
  'border-left-color': colors(LINE_COLOR, 1),
  'border-radius': lengths(RADIUS),
  'border-top-left-radius': lengths(RADIUS, 1),
  'border-top-right-radius': lengths(RADIUS, 1),
  'border-bottom-right-radius': lengths(RADIUS, 1),
  'border-bottom-left-radius': lengths(RADIUS, 1),
  outline: line(OUTLINE_STYLES),
  'outline-width': lengths(LINE_WIDTH, 1),
  'outline-style': keyword(OUTLINE_STYLES),
  'outline-color': colors(LINE_COLOR, 1),
  'outline-offset': lengths({ px: [-8, 8] }, 1),
  'box-shadow': shadows('box'),
  'text-shadow': shadows('text'),
  'font-family': (value) => {
    const stack = fontStack(value)
    return stack ? { css: stack } : FONT_PROBLEM
  },
  'font-size': lengths({ px: [9, 48], em: [0.6, 3], percent: [60, 300] }, 1),
  'font-weight': (value) => {
    const lower = value.toLowerCase()
    if (lower === 'normal' || lower === 'bold') return { css: lower }
    const weight = Number(lower)
    return /^\d{3}$/.test(lower) && weight >= 100 && weight <= 900 ? { css: lower } : 'must be normal, bold or 100 to 900'
  },
  'font-style': keyword(['normal', 'italic']),
  'font-variant-caps': keyword(['normal', 'small-caps', 'all-small-caps']),
  'letter-spacing': wordOr(['normal'], lengths({ em: [-0.05, 0.5], px: [-1, 8] }, 1)),
  'line-height': wordOr(['normal'], lengths({ number: [0.9, 3], em: [0.9, 3], px: [10, 80] }, 1)),
  'text-transform': keyword(['none', 'uppercase', 'lowercase', 'capitalize']),
  'text-decoration-line': (value) => {
    const tokens = (split(value, ' ') ?? []).map((token) => token.toLowerCase())
    if (tokens.length === 1 && tokens[0] === 'none') return { css: 'none' }
    const lines = ['underline', 'overline', 'line-through']
    const fits = tokens.length >= 1 && new Set(tokens).size === tokens.length && tokens.every((token) => lines.includes(token))
    return fits ? { css: tokens.join(' ') } : 'must be none, or underline, overline and line-through'
  },
  'text-decoration-style': keyword(['solid', 'double', 'dotted', 'dashed', 'wavy']),
  'text-decoration-color': colors(LINE_COLOR, 1),
  'text-decoration-thickness': wordOr(['auto', 'from-font'], lengths({ px: [0, 6] }, 1)),
  'text-underline-offset': wordOr(['auto'], lengths({ px: [0, 8], em: [0, 0.5] }, 1)),
  padding: lengths(PADDING),
  'padding-top': lengths(PADDING, 1),
  'padding-right': lengths(PADDING, 1),
  'padding-bottom': lengths(PADDING, 1),
  'padding-left': lengths(PADDING, 1),
  'min-height': lengths({ px: [0, 80], em: [0, 5] }, 1),
  gap: lengths({ px: [0, 32], em: [0, 2] }, 2),
  'caret-color': wordOr(['auto'], colors(LINE_COLOR, 1)),
  'accent-color': wordOr(['auto'], colors({}, 1)),
  'backdrop-filter': (value) => {
    const lower = value.toLowerCase().replace(/\s+/g, '')
    if (lower === 'none') return { css: 'none' }
    const radius = /^blur\(([^)]*)\)$/.exec(lower)?.[1]
    const size = radius === undefined ? null : length(radius, { px: [0, 24] })
    return size === null ? 'must be none or blur(0px to 24px)' : { css: `blur(${size})` }
  },
}

/** The properties a part may set, for the guide. */
export const THEME_PART_PROPERTIES: readonly string[] = Object.keys(PROPERTIES)

// ————— Rules

/** Characters a theme's CSS never needs, each with why. */
const FORBIDDEN: readonly [RegExp, Problem][] = [
  [/\\/, 'Escapes (\\) are not allowed.'],
  [/@/, 'At-rules such as @import, @media or @font-face are not allowed.'],
  [/!/, '!important is not allowed: a more specific rule wins instead.'],
  [/[<>`]/, 'The characters <, > and ` are not allowed: parts cannot be combined with other selectors.'],
  [/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/, 'Control characters are not allowed.'],
  [/\burl\s*\(/i, 'url() is not allowed: an image goes in backdrop.image, kept with appearance.image.'],
]

export interface PartCss {
  /** The rules as the page gets them, written out again from what was understood. Empty when there are problems. */
  rules: string[]
  problems: Problem[]
}

/**
 * A theme's part CSS, checked and written out again. Every selector becomes a part as the page has it, every value is
 * read by its property's grammar, and a rule that puts something behind text must set a text color that reads on it.
 * Any problem leaves out every rule, so a theme never shows half of what it asked for.
 */
export function partCss(css: string, palette: Palette, colors: ThemeColors = {}): PartCss {
  // Comments go, keeping their place so lines still count right.
  const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
  if (uncommented.includes('/*')) return { rules: [], problems: ['A comment is not closed with */.'] }
  const forbidden = FORBIDDEN.filter(([pattern]) => pattern.test(uncommented)).map(([, why]) => why)
  if (forbidden.length) return { rules: [], problems: forbidden }

  const text = uncommented.replace(/\r\n?/g, '\n')
  const variables = themeVariables(palette, colors)
  const rules: string[] = []
  const problems: Problem[] = []

  let at = 0
  let lineCursor = 0
  let lineNumber = 1
  const lineAtOffset = (offset: number): number => {
    while (lineCursor < offset) {
      if (text.charCodeAt(lineCursor) === 10) lineNumber += 1
      lineCursor += 1
    }
    return lineNumber
  }
  while (at < text.length) {
    const open = text.indexOf('{', at)
    if (open < 0) {
      const stray = text.slice(at).trim()
      if (stray) problems.push(`Line ${lineAtOffset(at)}: "${stray.slice(0, 40)}" is not inside a rule.`)
      break
    }

    const head = text.slice(at, open)
    const where = `Line ${lineAtOffset(at + head.length - head.trimStart().length)}`
    const close = text.indexOf('}', open)
    if (close < 0) {
      problems.push(`${where}: a rule is not closed with }.`)
      break
    }
    const body = text.slice(open + 1, close)
    if (head.includes('}') || body.includes('{')) {
      problems.push(`${where}: rules cannot be nested or stray braces left.`)
      break
    }
    if (rules.length >= MOST_RULES) {
      problems.push(`A theme holds at most ${MOST_RULES} rules.`)
      break
    }

    const rule = partRule(head, body, { where, palette, variables })
    if (typeof rule === 'string') rules.push(rule)
    else problems.push(...rule)
    at = close + 1
  }

  return { rules: problems.length ? [] : rules, problems }
}

interface RuleContext {
  /** Where the rule starts, as problems name it: "Line 3". */
  where: string
  palette: Palette
  variables: Map<string, string | null>
}

/** One rule written out again, or its problems. A rule with nothing in it writes nothing. */
function partRule(head: string, body: string, context: RuleContext): string | Problem[] {
  const names = head.split(',').map((name) => name.trim().toLowerCase())
  const label = names.join(', ')
  const selectors = ruleSelectors(names, context)
  const declarations = ruleDeclarations(body, label, context)
  const problems = [...selectors.problems, ...declarations.problems, ...textProblems(declarations, label, context)]

  if (problems.length) return problems
  if (!declarations.written.length) return []
  return `${selectors.written.join(',\n')} {\n  ${declarations.written.join(';\n  ')};\n}`
}

function ruleSelectors(names: readonly string[], { where }: RuleContext): { written: string[]; problems: Problem[] } {
  const written: string[] = []
  const problems: Problem[] = []
  for (const name of names) {
    const selector = partSelector(name)
    if (typeof selector === 'string') written.push(selector)
    else problems.push(`${where}: ${selector.problem}`)
  }
  return { written, problems }
}

/** A rule's declarations, each read by its property's grammar, with the colors its text will sit on. */
interface Declarations {
  written: string[]
  problems: Problem[]
  text?: string
  back?: string
  stops: string[]
}

function ruleDeclarations(body: string, label: string, { where, variables }: RuleContext): Declarations {
  const read: Declarations = { written: [], problems: [], stops: [] }
  const declarations = body.split(';').map((declaration) => declaration.trim()).filter(Boolean)
  if (declarations.length > MOST_DECLARATIONS) read.problems.push(`${where}: ${label} has more than ${MOST_DECLARATIONS} declarations.`)

  for (const declaration of declarations.slice(0, MOST_DECLARATIONS)) {
    const colon = declaration.indexOf(':')
    const property = (colon < 0 ? declaration : declaration.slice(0, colon)).trim().toLowerCase()
    const value = colon < 0 ? '' : declaration.slice(colon + 1).trim()

    const grammar = own(PROPERTIES, property)
    if (!grammar) {
      read.problems.push(`${where}: ${label} cannot set "${property}". It can set ${THEME_PART_PROPERTIES.join(', ')}.`)
      continue
    }
    if (!value) {
      read.problems.push(`${where}: ${label} ${property} has no value.`)
      continue
    }
    const result = grammar(value, variables)
    if (typeof result === 'string') {
      read.problems.push(`${where}: ${label} ${property} ${result}.`)
      continue
    }

    if (result.text !== undefined) read.text = result.text
    if (result.back !== undefined) read.back = result.back
    if (result.stops) read.stops = result.stops
    read.written.push(`${property}: ${result.css}`)
    if (property === 'backdrop-filter') read.written.push(`-webkit-backdrop-filter: ${result.css}`)
  }
  return read
}

/**
 * Text must read on what its rule puts behind it: the background color, every color of a gradient over it, or, when
 * the rule puts nothing there, the window's background and its cards.
 */
function textProblems({ text, back, stops }: Declarations, label: string, { where, palette }: RuleContext): Problem[] {
  const solid = back !== undefined && back !== 'transparent' ? back : undefined
  const paintsBehind = solid !== undefined || stops.length > 0
  if (paintsBehind && text === undefined) return [`${where}: ${label} sets a background, so it must also set color to a text color that reads on it.`]
  if (text === undefined) return []

  const behind = paintsBehind
    ? [...(solid ? [solid] : []), ...stops.map((stop) => over(stop, solid ?? palette.background))]
    : [palette.background, palette.surface]
  return behind.flatMap((color) => unreadable(`${where}: ${label} color ${text} on ${color}`, text, color))
}
