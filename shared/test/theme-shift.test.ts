import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contrast } from '#shared/protocol/appearance.ts'
import { partCss } from '#shared/protocol/theme-parts.ts'
import { themeStylesheet } from '#shared/protocol/theme-sheet.ts'
import { JUST_SEEN, colorDistance, shiftSteps, stepAt, stepLasts } from '#shared/protocol/theme-shift.ts'
import { asThemeStyle, themeStyleProblems, type ThemeStyle } from '#shared/protocol/theme-style.ts'

const NIGHT = { background: '#11131b', surface: '#1a1d27', text: '#e9e6dd', muted: '#a3a6b0', accent: '#5fd9a6' }
const GLOW = '#4cc38a'
/** Green, then blue, then violet, and back. */
const LIGHTS: ThemeStyle = {
  colors: { glow: GLOW, link: '#7cc4ff' },
  shift: { seconds: 90, moments: [{ accent: '#7db4ff', glow: '#5a9cf0' }, { accent: '#b29bff', glow: '#9a7ff0', link: '#c4b0ff' }] },
}

test('a shift goes from the theme’s own colors through each moment and back, in steps too small to see', () => {
  const steps = shiftSteps(NIGHT, LIGHTS)
  const at = (share: number) => steps.find((step) => Math.abs(step.at - share) < 1e-9)!

  assert.deepEqual(themeStyleProblems(LIGHTS, NIGHT), [])
  assert.deepEqual([steps[0]!.at, steps[0]!.palette, steps[0]!.colors.glow], [0, NIGHT, GLOW], 'it starts as the theme is')
  assert.deepEqual([at(1 / 3).palette.accent, at(1 / 3).colors.glow, at(1 / 3).colors.link], ['#7db4ff', '#5a9cf0', '#7cc4ff'], 'a color a moment leaves out is the theme’s own')
  assert.deepEqual([at(2 / 3).palette.accent, at(2 / 3).colors.link], ['#b29bff', '#c4b0ff'])
  const round = [...steps, steps[0]!]
  for (let index = 1; index < round.length; index++) {
    const [before, after] = [round[index - 1]!, round[index]!]
    for (const [a, b] of [[before.palette.accent, after.palette.accent], [before.colors.glow!, after.colors.glow!], [before.colors.link!, after.colors.link!]] as const) {
      assert.ok(colorDistance(a, b) <= JUST_SEEN + 0.004, `${a} to ${b} is a step nobody sees`)
    }
    assert.equal(after.palette.text, NIGHT.text, 'what no moment names stays')
  }
})

test('a shift takes at most one step a second, and a moment that changes nothing takes none', () => {
  const fast: ThemeStyle = { shift: { seconds: 30, moments: [{ accent: '#ff7a6e' }, { accent: '#7db4ff' }, { accent: '#ffc940' }] } }
  const waits: ThemeStyle = { shift: { seconds: 90, moments: [{ accent: NIGHT.accent }, { accent: '#7db4ff' }] } }

  assert.ok(shiftSteps(NIGHT, fast).length <= 30)
  assert.equal(shiftSteps(NIGHT, waits).filter(({ at }) => at > 0 && at <= 1 / 3).length, 0, 'the green holds for a third of the round')
  assert.deepEqual(shiftSteps(NIGHT, {}), [])
})

test('the clock says where a round is, and each step lasts until the next one begins', () => {
  const steps = shiftSteps(NIGHT, LIGHTS)
  const round = 90_000
  const second = steps[1]!.at * round

  assert.equal(stepAt(steps, LIGHTS.shift!, 0), 0)
  assert.equal(stepAt(steps, LIGHTS.shift!, second - 1), 0)
  assert.equal(stepAt(steps, LIGHTS.shift!, second + 1), 1)
  assert.equal(stepAt(steps, LIGHTS.shift!, 7 * round + second + 1), 1, 'round after round')
  const lasts = steps.map((_, index) => stepLasts(steps, LIGHTS.shift!, index))
  assert.ok(Math.abs(lasts.reduce((sum, each) => sum + each, 0) - round) < 1, 'together they are the round')
  assert.ok(lasts.every((each) => each >= 1000))
})

test('every color a shift shows is checked, at each moment and on the way there', () => {
  const dark: ThemeStyle = { colors: { link: '#7cc4ff' }, shift: { seconds: 60, moments: [{ link: '#2a4a6a' }] } }
  // Both read on cards, by a hair. The gray between them does not.
  const onTheWay: ThemeStyle = { colors: { link: '#fd2569' }, shift: { seconds: 200, moments: [{ link: '#4e9505' }] } }

  assert.match(themeStyleProblems(dark, NIGHT).join(' '), /In moment 1, Links on the background is [\d.]+ to 1\. Reading needs 4\.5\./)
  assert.equal(themeStyleProblems(dark, NIGHT).length, 2, 'the background and cards, each said once')
  assert.match(themeStyleProblems(onTheWay, NIGHT)[0]!, /^Between the start and moment 1, Links on cards is 4\.4 to 1\./)
  assert.equal(asThemeStyle(dark, NIGHT), null, 'the window refuses it too')
})

test('part css that follows a moving color is checked against every color it takes', () => {
  const css = 'card { background-color: var(--hb-accent); color: #16181f }'
  const reads: ThemeStyle = { css, shift: { seconds: 60, moments: [{ accent: '#7db4ff' }] } }
  const vanishes: ThemeStyle = { css, shift: { seconds: 60, moments: [{ accent: '#3a3f9a' }] } }

  assert.deepEqual(themeStyleProblems(reads, NIGHT), [])
  assert.match(themeStyleProblems(vanishes, NIGHT).join(' '), /In moment 1, .*card color #16181f on #3a3f9a is/)
})

test('a moment changes only a color the theme sets, and never turns a dark theme light', () => {
  const unset: ThemeStyle = { shift: { seconds: 60, moments: [{ link: '#7cc4ff' }] } }
  const dawn: ThemeStyle = { shift: { seconds: 60, moments: [{ background: '#f4f1e8', surface: '#ffffff', text: '#11131b', muted: '#4a4d57' }] } }

  assert.deepEqual(themeStyleProblems(unset, NIGHT), ['style.shift changes link, which the theme does not set. Set style.colors.link too, so it has a color to start from.'])
  assert.match(themeStyleProblems(dawn, NIGHT).join(' '), /style\.shift turns the theme from dark to light in moment 1\. A theme stays dark or light\./)
  assert.match(themeStyleProblems({ shift: { seconds: 5, moments: [{ accent: '#7db4ff' }] } }, NIGHT).join(' '), /style\.shift\.seconds must be >= 30/)
})

test('one ink stays on the accent for the whole round, and accents no ink reads on are refused', () => {
  const steps = shiftSteps(NIGHT, LIGHTS)
  const inks = new Set(steps.map(({ colors }) => colors.onAccent))
  const bothWays: ThemeStyle = { shift: { seconds: 60, moments: [{ accent: '#1c2f8a' }] } }

  assert.deepEqual([...inks], ['#000000'])
  for (const { palette } of steps) assert.ok(contrast('#000000', palette.accent) >= 4.5)
  assert.match(themeStyleProblems(bothWays, NIGHT).join(' '), /Text on the accent is [\d.]+ to 1/)
})

test('in a theme whose colors move, what is drawn in them follows the variable that moves', () => {
  const style: ThemeStyle = {
    ...LIGHTS,
    colors: { ...LIGHTS.colors, selection: '#1d4a4c' },
    buttons: { fill: 'soft', shadow: 'glow' },
    depth: { shadow: 'glow', glow: 0.5 },
    shift: { seconds: 90, moments: [{ accent: '#7db4ff', glow: '#5a9cf0', selection: '#2a3f6a' }] },
  }

  const moving = themeStylesheet(NIGHT, style)
  const { shift: _shift, ...still } = style
  const fixed = themeStylesheet(NIGHT, still)

  assert.match(moving, /::selection \{\n {2}background: var\(--hb-selection\)/)
  assert.match(moving, /text-shadow: 0 0 3px color-mix\(in srgb, var\(--hb-glow\) 35%, transparent\)/)
  assert.match(moving, /--hb-shadow: 0 0 0 1px color-mix\(in srgb, var\(--hb-glow\) 35%, transparent\)/)
  assert.match(moving, /background-color: var\(--hb-accent-soft\)/)
  assert.doesNotMatch(moving, /76 195 138/, 'no glow is left in the color the theme starts with')
  assert.doesNotMatch(fixed, /--hb-accent-soft|color-mix/, 'a theme whose colors stay is drawn as it was')
})

test('part css may use the glow, and any color faded', () => {
  const { rules, problems } = partCss('composer { border-top-color: var(--hb-glow); box-shadow: 0 -10px 24px -16px color-mix(in srgb, var(--hb-glow) 60%, transparent) }', NIGHT, { glow: GLOW })

  assert.deepEqual(problems, [])
  assert.match(rules[0]!, /border-top-color: var\(--hb-glow\);\n {2}box-shadow: 0 -10px 24px -16px color-mix\(in srgb, var\(--hb-glow\) 60%, transparent\);/)
  assert.match(partCss('card { color: color-mix(in srgb, #ffffff 20%, transparent) }', NIGHT).problems.join(' '), /transparency; use a solid #rrggbb color here/)
  assert.match(partCss('card { border-color: color-mix(in srgb, url(x) 20%, transparent) }', NIGHT).problems.join(' '), /url\(\) is not allowed/)
})
