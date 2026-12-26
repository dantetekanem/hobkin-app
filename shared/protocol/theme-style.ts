import { Type, type Static, type TProperties } from 'typebox'
import { Compile } from 'typebox/compile'
import { contrast, luminance, paletteProblems, type Palette } from './appearance.ts'
import { partCss } from './theme-parts.ts'
import { shiftSteps, shiftUnset, type ShiftStep } from './theme-shift.ts'
import { FONT_PROBLEM, fontStack, gradientStops, over, roundedDown, unreadable, type Problem } from './theme-values.ts'

/**
 * A custom theme's look beyond its five colors (084-theme-styles): fonts and sizes, corners and lines, buttons, depth,
 * screen effects, a backdrop and CSS for named parts of the app. This is its shape and its checks, shared, so the host
 * refuses with the words the window would use and the window draws only what passed.
 *
 * Nothing in a style reaches the page as the agent wrote it. Each value is checked against a range or a list, and
 * `themeStylesheet` (theme-sheet.ts) writes the stylesheet out again from what was understood. A theme can change how
 * things look; it cannot hide, cover, move or relabel them, or load anything from the network.
 */

/** What a focus ring needs against what is around it (WCAG non-text contrast). */
const VISIBLE = 3

/** A kept theme image: the first 16 hex digits of a hash of its bytes (`appearance.image`). */
export const THEME_IMAGE_ID = '^[0-9a-f]{16}$'
/** The most a style's part CSS may hold. */
export const THEME_CSS_MAX = 16384

const HEX6 = '^#[0-9a-fA-F]{6}$'
const color = (description: string) => Type.Optional(Type.String({ pattern: HEX6, description }))
const range = (minimum: number, maximum: number, description: string) => Type.Optional(Type.Number({ minimum, maximum, description }))
const oneOf = <const Word extends string>(choices: readonly Word[], description: string) =>
  Type.Optional(Type.Unsafe<Word>(Type.Union(choices.map((choice) => Type.Literal(choice)), { description })))
const fontList = (description: string) => Type.Optional(Type.String({ minLength: 1, maxLength: 200, description }))
const section = <Properties extends TProperties>(properties: Properties, description: string) =>
  Type.Optional(Type.Object(properties, { additionalProperties: false, description }))

export const TEXT_CASES = ['none', 'uppercase', 'lowercase', 'capitalize'] as const
export const LINE_STYLES = ['solid', 'dashed', 'dotted', 'double'] as const
export const BUTTON_FILLS = ['solid', 'outline', 'soft', 'ghost'] as const
export const BUTTON_SHADOWS = ['none', 'soft', 'hard', 'glow'] as const
export const DEPTHS = ['none', 'soft', 'deep', 'hard', 'glow'] as const
export const PATTERNS = ['none', 'grid', 'dots', 'lines', 'diagonal'] as const
export const FITS = ['cover', 'contain', 'tile'] as const
export const EDGES = ['top', 'bottom'] as const
export const POSITIONS = ['center', 'top', 'bottom', 'left', 'right', 'top left', 'top right', 'bottom left', 'bottom right'] as const

const FONT_HINT = 'Up to four font names, comma separated, generic family last, such as "JetBrains Mono, monospace". Bundled: Space Grotesk, Inter, Geist, DM Sans, Figtree, JetBrains Mono. Any installed font by name works too.'

/** The colors a moment of a shift may change, each beside what it is. */
const MOMENT = Type.Object(
  {
    background: color('The background.'),
    surface: color('Cards.'),
    text: color('Text.'),
    muted: color('Muted text.'),
    accent: color('The accent.'),
    ...Object.fromEntries((['border', 'borderStrong', 'raised', 'link', 'focus', 'selection', 'ok', 'warn', 'bad', 'codeBackground', 'codeText', 'shadow', 'glow'] as const).map((key) => [key, color(`style.colors.${key}.`)])) as Record<
      'border' | 'borderStrong' | 'raised' | 'link' | 'focus' | 'selection' | 'ok' | 'warn' | 'bad' | 'codeBackground' | 'codeText' | 'shadow' | 'glow',
      ReturnType<typeof color>
    >,
  },
  { additionalProperties: false, minProperties: 1 },
)

/** Everything a theme can set beyond its five colors. Each section, and each key in it, is optional. */
export const THEME_STYLE = Type.Object(
  {
    colors: section(
      {
        border: color('Quiet lines: card edges and dividers.'),
        borderStrong: color('Strong lines: inputs, outline buttons, chosen things.'),
        raised: color('Raised surfaces: chips, secondary buttons and hovers. Text and muted text must read on it.'),
        link: color('Links in messages. Must read on the background and cards.'),
        focus: color('The keyboard focus ring. Needs 3 to 1 on the background and cards.'),
        selection: color('Behind selected text. Text must read on it.'),
        onAccent: color('Text on the accent, such as on the main button. Must read on the accent. Black or white by default.'),
        ok: color('Success.'),
        warn: color('Warnings.'),
        bad: color('Errors. Status text is mixed readable from these three.'),
        codeBackground: color('Code panels. Give codeText with it.'),
        codeText: color('Text in code panels. Must read on codeBackground.'),
        shadow: color('Hard shadows. The text color by default.'),
        glow: color('Glows: glowing text, glow shadows. The accent by default.'),
      },
      'Colors beyond the five.',
    ),
    type: section(
      {
        font: fontList(`The reading face. ${FONT_HINT}`),
        headingFont: fontList('Headings, labels, buttons and the wordmark. Same form as font.'),
        codeFont: fontList('Code, commands and diffs. Same form as font.'),
        size: range(0.8, 1.5, "Text size, as a scale over the user's own Text size setting. 1 keeps it."),
        weight: range(300, 700, 'Weight of reading text. About 420 by default.'),
        headingWeight: range(300, 900, 'Weight of headings.'),
        leading: range(1.1, 2, 'Line height of reading text. 1.5 by default.'),
        tracking: range(-0.05, 0.2, 'Letter spacing of reading text, in em.'),
        headingTracking: range(-0.08, 0.3, 'Letter spacing of headings, in em.'),
        headingCase: oneOf(TEXT_CASES, 'Case of headings.'),
        labelCase: oneOf(TEXT_CASES, 'Case of small labels above groups.'),
      },
      'Fonts, sizes and spacing of text.',
    ),
    shape: section(
      {
        radius: range(0, 32, 'Corner radius of cards and panels in px. 14 by default; every corner in the app scales with it. 0 is square.'),
        round: range(0, 999, 'What fully round things become (pills, chips, dots, round buttons), in px. 999 keeps them round; 0 squares them.'),
        line: range(0, 4, 'Width of lines and borders in px. 1 by default; 0 has none.'),
        lineStyle: oneOf(LINE_STYLES, 'Style of lines and borders. Double needs a line of 3 or more.'),
        density: range(0.75, 1.25, 'Spacing: padding, gaps and control heights. Under 1 is tighter.'),
      },
      'Corners, lines and spacing.',
    ),
    buttons: section(
      {
        fill: oneOf(BUTTON_FILLS, 'The main button: solid in the accent, outline in it, a soft tint of it, or ghost (text only). Outline and ghost fill on hover.'),
        round: range(0, 999, 'Button corners in px. Round (999) by default.'),
        line: range(0, 4, 'Button border width in px.'),
        case: oneOf(TEXT_CASES, 'Case of button text.'),
        weight: range(300, 900, 'Weight of button text.'),
        tracking: range(-0.05, 0.3, 'Letter spacing of button text, in em.'),
        font: fontList('Button face. Same form as type.font.'),
        shadow: oneOf(BUTTON_SHADOWS, 'Button shadow: none, soft, hard (offset, in colors.shadow) or glow (in colors.glow).'),
        brackets: Type.Optional(Type.Boolean({ description: 'Frame text buttons as [ Send ], like a terminal.' })),
      },
      'How buttons look.',
    ),
    depth: section(
      {
        shadow: oneOf(DEPTHS, 'Shadow of cards, popovers and menus: none, soft (default), deep, hard (offset) or glow.'),
        glow: range(0, 1, 'Glow around text, like a phosphor screen. 0 is none.'),
      },
      'Shadows and glow.',
    ),
    effects: section(
      {
        scanlines: range(0, 1, 'Horizontal scanlines over the window.'),
        vignette: range(0, 1, 'Darkened edges.'),
        noise: range(0, 1, 'Film grain.'),
      },
      'Screen effects over the whole window. They never take clicks.',
    ),
    backdrop: section(
      {
        gradient: Type.Optional(Type.String({ maxLength: 2000, description: 'One CSS gradient of #rrggbb colors, such as linear-gradient(160deg, #0b0f0c, #0f1f14). Text and muted text must read on every color in it.' })),
        image: Type.Optional(Type.String({ pattern: THEME_IMAGE_ID, description: 'An image kept with appearance.image, by its id. It is veiled in the background color until text reads over every part of it.' })),
        fit: oneOf(FITS, 'How the image fills the window: cover (default), contain or tile.'),
        position: oneOf(POSITIONS, 'Where the image sits.'),
        size: range(5, 100, 'For contain and tile: the image height as a percent of the window.'),
        dim: range(0, 0.95, 'More veil over the image than it needs to keep text readable. Never less.'),
        blur: range(0, 40, 'Blur of the image in px.'),
        pattern: oneOf(PATTERNS, 'A pattern of thin lines over the backdrop.'),
        patternColor: Type.Optional(Type.String({ pattern: '^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$', description: 'Pattern color, #rrggbb or #rrggbbaa. The quiet line color by default.' })),
        patternSize: range(2, 64, 'Pattern spacing in px. 24 by default.'),
      },
      'Behind the window: a gradient, a pattern, an image, or a mix of them.',
    ),
    shift: Type.Optional(
      Type.Object(
        {
          seconds: Type.Number({ minimum: 30, maximum: 3600, description: "How long a round takes: from the theme's own colors through every moment and back." }),
          moments: Type.Array(MOMENT, { minItems: 1, maxItems: 12, description: 'The colors on the way, in order. A color a moment leaves out is the theme\'s own then.' }),
        },
        { additionalProperties: false, description: 'Colors that move. The window goes from the theme\'s own colors through each moment and back, in steps too small to see.' },
      ),
    ),
    scene: Type.Optional(
      Type.Object(
        {
          code: Type.String({ pattern: THEME_IMAGE_ID, description: "The theme's own JavaScript, kept with appearance.scene, by its id." }),
          width: range(24, 8000, 'How much of the window it covers, in px from the left. All of it by default. Give it when the art ends sooner: what it covers costs work with every picture.'),
          height: range(24, 4000, 'How much of the window it covers, in px from its edge. All of it by default.'),
          edge: oneOf(EDGES, 'The edge a scene with a height sits at: top (default) or bottom.'),
          pace: range(1, 60, 'Pictures a second. 24 by default. Each costs the same work, so fewer is lighter.'),
          sharpness: range(0.1, 2, 'Pixels it draws for each px of the window. 1 by default; soft light needs less, thin lines 2.'),
        },
        { additionalProperties: false, description: "Moving art behind the window, drawn by the theme's own code in a page with no network and no way to the app. What it draws is what shows, held back only as far as text over it needs." },
      ),
    ),
    css: Type.Optional(Type.String({ maxLength: THEME_CSS_MAX, description: 'CSS for named parts of the app, such as `button.primary:hover { ... }`. Only parts, states and properties appearance.guide lists. Checked, then written out again.' })),
  },
  { additionalProperties: false },
)

export type ThemeStyle = Static<typeof THEME_STYLE>
type ThemeColors = NonNullable<ThemeStyle['colors']>

let compiledThemeStyle: ReturnType<typeof Compile<typeof THEME_STYLE>> | undefined
const themeStyleValidator = () => (compiledThemeStyle ??= Compile(THEME_STYLE))

// ————— Checks

/** The schema's complaints in words, at most six. */
function schemaProblems(value: unknown): Problem[] {
  return [...themeStyleValidator().Errors(value)].slice(0, 6).map((error) => {
    const path = error.instancePath ? `.${error.instancePath.slice(1).replaceAll('/', '.')}` : ''
    const where = `style${path}`
    const extra = (error.params as { additionalProperties?: string[] } | undefined)?.additionalProperties
    return extra?.length ? `${where} has no setting "${extra.join('", "')}".` : `${where} ${error.message}.`
  })
}

/** Why a focus ring would not show against `back`, or nothing when it does. */
function invisible(label: string, ring: string, back: string): Problem[] {
  const ratio = contrast(ring, back)
  return ratio >= VISIBLE ? [] : [`${label} is ${roundedDown(ratio)} to 1. A focus ring needs ${VISIBLE}.`]
}

/** The colors that carry text must read where they show; the focus ring must show. */
function colorProblems(colors: ThemeColors, palette: Palette): Problem[] {
  const problems: Problem[] = []
  if (colors.raised) {
    problems.push(...unreadable('Text on raised', palette.text, colors.raised))
    problems.push(...unreadable('Muted text on raised', palette.muted, colors.raised))
  }
  if (colors.link) {
    problems.push(...unreadable('Links on the background', colors.link, palette.background))
    problems.push(...unreadable('Links on cards', colors.link, palette.surface))
  }
  if (colors.focus) {
    problems.push(...invisible('The focus ring on the background', colors.focus, palette.background))
    problems.push(...invisible('The focus ring on cards', colors.focus, palette.surface))
  }
  if (colors.selection) problems.push(...unreadable('Text on the selection', palette.text, colors.selection))
  if (colors.onAccent) problems.push(...unreadable('Text on the accent', colors.onAccent, palette.accent))

  const codeGivenAlone = (colors.codeBackground === undefined) !== (colors.codeText === undefined)
  if (codeGivenAlone) problems.push('style.colors.codeBackground and codeText go together: give both.')
  else if (colors.codeBackground && colors.codeText) problems.push(...unreadable('Code text on its background', colors.codeText, colors.codeBackground))
  return problems
}

function fontProblems(style: ThemeStyle): Problem[] {
  const lists = [
    ['style.type.font', style.type?.font],
    ['style.type.headingFont', style.type?.headingFont],
    ['style.type.codeFont', style.type?.codeFont],
    ['style.buttons.font', style.buttons?.font],
  ] as const
  return lists.filter(([, list]) => list !== undefined && !fontStack(list)).map(([where]) => `${where} ${FONT_PROBLEM}.`)
}

/** Text sits on the backdrop, so text and muted text must read on every color it paints. */
function backdropProblems(backdrop: NonNullable<ThemeStyle['backdrop']>, palette: Palette): Problem[] {
  const problems: Problem[] = []
  const readsOver = (what: string, color: string) => {
    const shown = over(color, palette.background)
    problems.push(...unreadable(`Text over ${what}`, palette.text, shown))
    problems.push(...unreadable(`Muted text over ${what}`, palette.muted, shown))
  }

  // A pattern's lines are thin, but a fine one in a strong color can cover most of what text sits on.
  if (backdrop.pattern && backdrop.pattern !== 'none' && backdrop.patternColor) {
    readsOver(`the backdrop pattern's ${backdrop.patternColor}`, backdrop.patternColor.toLowerCase())
  }

  if (backdrop.gradient !== undefined) {
    const stops = gradientStops(backdrop.gradient)
    if (typeof stops === 'string') problems.push(`style.backdrop.gradient ${stops}.`)
    else for (const stop of new Set(stops)) readsOver(`the backdrop's ${stop}`, stop)
  }
  return problems
}

/** At most this many of a shift's problems are said at once: one color out of place can fail at every step. */
const MOST_SHIFT_PROBLEMS = 8

/**
 * Why a shift would not do. Every step of its round is a whole theme, so each is checked as one: first the moments, as
 * they were written, and once those pass, the colors on the way between them.
 */
function shiftProblems(style: ThemeStyle, palette: Palette): Problem[] {
  const { shift, ...still } = style
  if (!shift) return []
  const unset = shiftUnset(palette, style)
  if (unset.length) return unset.map((key) => `style.shift changes ${key}, which the theme does not set. Set style.colors.${key} too, so it has a color to start from.`)

  const steps = shiftSteps(palette, style)
  const isDark = (colors: Palette) => luminance(colors.text) > luminance(colors.background)
  const turns = steps.find((step) => step.onTheWay === 0 && isDark(step.palette) !== isDark(palette))
  if (turns) {
    const [from, to] = isDark(palette) ? ['dark', 'light'] : ['light', 'dark']
    return [`style.shift turns the theme from ${from} to ${to} in moment ${turns.moment}. A theme stays dark or light.`]
  }

  const problemsOf = (step: ShiftStep, where: string) =>
    [...paletteProblems(step.palette), ...themeStyleSemanticProblems({ ...still, colors: step.colors }, step.palette)].map((problem) => `${where}, ${problem}`)
  // The first step is the theme as it is. Only the ink on the accent, one for the whole round, can still fail on it.
  const moments = steps.filter((step) => step.onTheWay === 0).flatMap((step) => problemsOf(step, step.moment ? `In moment ${step.moment}` : 'At the start'))
  if (moments.length) return moments.slice(0, MOST_SHIFT_PROBLEMS)

  const said = new Set<string>()
  const onTheWay = steps.filter((step) => step.onTheWay > 0).flatMap((step) => {
    const next = step.moment === shift.moments.length ? 'the start' : `moment ${step.moment + 1}`
    const where = `Between ${step.moment ? `moment ${step.moment}` : 'the start'} and ${next}`
    return problemsOf(step, where).filter((problem) => {
      // The same thing on the same way, a little better or worse, is said once.
      const what = problem.replace(/[\d.]+ to 1|#[0-9a-f]{6}/g, '')
      return !said.has(what) && Boolean(said.add(what))
    })
  })
  return onTheWay.slice(0, MOST_SHIFT_PROBLEMS)
}

/** Semantic problems for a value that already passed `THEME_STYLE` schema validation. */
export function themeStyleSemanticProblems(style: ThemeStyle, palette: Palette): Problem[] {
  const css = style.css === undefined ? [] : partCss(style.css, palette, style.colors).problems
  return [
    ...colorProblems(style.colors ?? {}, palette),
    ...fontProblems(style),
    ...backdropProblems(style.backdrop ?? {}, palette),
    ...css.map((problem) => `style.css ${problem}`),
    ...shiftProblems(style, palette),
  ]
}

/**
 * Why a style would not do, in words: each problem, so hobkin can fix them all and run it again. Empty when it is
 * fine for this palette. Text-carrying colors must read where they show, as the five colors must.
 */
export function themeStyleProblems(value: unknown, palette: Palette): Problem[] {
  if (!themeStyleValidator().Check(value)) return schemaProblems(value)
  return themeStyleSemanticProblems(value as ThemeStyle, palette)
}

/** The style when it is one and fine for this palette, otherwise null. An empty style is no style. */
export function asThemeStyle(value: unknown, palette: Palette | null): ThemeStyle | null {
  if (!palette || typeof value !== 'object' || value === null || !Object.keys(value).length) return null
  if (themeStyleProblems(value, palette).length) return null
  return structuredClone(value) as ThemeStyle
}

/** The theme images a style uses, by id. */
export function themeStyleImages(style: ThemeStyle | null | undefined): string[] {
  return style?.backdrop?.image ? [style.backdrop.image] : []
}

/** A value with its object keys in order, so two styles that say the same thing compare equal as text. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  const keys = Object.keys(value).sort()
  return Object.fromEntries(keys.map((key) => [key, canonical((value as Record<string, unknown>)[key])]))
}

/** Whether two styles say the same thing. No style and an empty one are the same. */
export function sameThemeStyle(a: ThemeStyle | null | undefined, b: ThemeStyle | null | undefined): boolean {
  if (a === b) return true
  const empty = (style: ThemeStyle | null | undefined) => !style || !Object.keys(style).length
  if (empty(a) || empty(b)) return empty(a) && empty(b)
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}

/**
 * The style's line colors apart from the rest. The custom theme's own file holds its lines beside its five colors
 * (`client/custom.css`), so a theme keeps one place for them. The style is null when nothing else is left.
 */
export function splitLineColors(style: ThemeStyle | null | undefined): { style: ThemeStyle | null; border?: string; borderStrong?: string } {
  if (!style) return { style: null }
  const { border, borderStrong, ...otherColors } = style.colors ?? {}
  const { colors: _allColors, ...otherSections } = style
  const rest: ThemeStyle = Object.keys(otherColors).length ? { ...otherSections, colors: otherColors } : otherSections
  return {
    style: Object.keys(rest).length ? rest : null,
    ...(border ? { border: border.toLowerCase() } : {}),
    ...(borderStrong ? { borderStrong: borderStrong.toLowerCase() } : {}),
  }
}
