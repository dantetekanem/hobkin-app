import type { Palette } from './appearance.ts'
import type { ThemeStyle } from './theme-style.ts'

/**
 * Northern lights, a theme of the app's own (084-theme-styles): the light waves along the top of the window, and what
 * glows in the app goes with it, from green over teal, blue and violet to pink and back. It is made of what any custom
 * theme can use, so it is also the worked example of a shift and a scene.
 */

/** The id of its scene: `host/src/theme-scene/northern-lights.js`, by what it says, as `appearance.scene` would give it. */
export const NORTHERN_LIGHTS_SCENE = '202bc8a9c888c2d9'

type Moment = NonNullable<ThemeStyle['shift']>['moments'][number]
const moment = (accent: string, focus: string, selection: string): Moment => ({ accent, glow: accent, focus, selection })
const TEAL = moment('#4fd0c7', '#72d9d2', '#22484b')
const BLUE = moment('#7db4ff', '#97c3ff', '#2f405b')
const VIOLET = moment('#b29bff', '#c1afff', '#3e395b')
const PINK = moment('#e093d8', '#e6a9e0', '#4b3750')

/**
 * The light on what stands under it: the message box and cards glow along their top edge, and the line around each thing
 * an agent did is in its color. The main button stays gold.
 */
const CSS = `
button.primary { background-color: #ffc940; color: #16181f }
button.primary:hover { background-color: #ffd56a; color: #16181f }
composer { border-top-color: color-mix(in srgb, var(--hb-glow) 70%, transparent); box-shadow: 0 -10px 24px -16px color-mix(in srgb, var(--hb-glow) 60%, transparent) }
composer:focus { border-color: color-mix(in srgb, var(--hb-glow) 70%, transparent); box-shadow: 0 -10px 28px -14px color-mix(in srgb, var(--hb-glow) 70%, transparent) }
card { border-top-color: color-mix(in srgb, var(--hb-glow) 55%, transparent); box-shadow: 0 -12px 26px -20px color-mix(in srgb, var(--hb-glow) 50%, transparent) }
step { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--hb-glow) 50%, transparent) }
`.trim()

export const NORTHERN_LIGHTS: { palette: Palette; style: ThemeStyle } = {
  palette: { background: '#11131b', surface: '#1a1d27', text: '#e9e6dd', muted: '#a3a6b0', accent: '#5fd9a6' },
  style: {
    colors: {
      border: '#2a2e3a',
      borderStrong: '#6b6f7a',
      raised: '#252936',
      link: '#7cc4ff',
      focus: '#7fe0bd',
      selection: '#1d4a4c',
      ok: '#4cc38a',
      warn: '#ff8a3d',
      bad: '#ff7a6e',
      codeBackground: '#0c0e15',
      codeText: '#e9e6dd',
      glow: '#4cc38a',
    },
    shift: { seconds: 90, moments: [TEAL, BLUE, VIOLET, PINK, VIOLET, BLUE, TEAL] },
    scene: { code: NORTHERN_LIGHTS_SCENE, width: 880, height: 150, pace: 15 },
    css: CSS,
  },
}
