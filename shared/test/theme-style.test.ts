import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contrast, mix } from '#shared/protocol/appearance.ts'
import { THEME_ROOT, partCss } from '#shared/protocol/theme-parts.ts'
import { imageVeil, themeStylesheet } from '#shared/protocol/theme-sheet.ts'
import { asThemeStyle, sameThemeStyle, splitLineColors, themeStyleImages, themeStyleProblems, type ThemeStyle } from '#shared/protocol/theme-style.ts'

const GREEN = { background: '#050805', surface: '#0a110a', text: '#7dff9a', muted: '#4fbf6a', accent: '#33ff66' }

const TERMINAL: ThemeStyle = {
  colors: { border: '#1f5f2c', borderStrong: '#33ff66', selection: '#1f5f2c', glow: '#33ff66' },
  type: { font: 'JetBrains Mono, monospace', headingFont: 'JetBrains Mono', codeFont: 'JetBrains Mono', headingCase: 'uppercase', labelCase: 'uppercase', tracking: 0.02 },
  shape: { radius: 0, round: 0, line: 1, lineStyle: 'dashed' },
  buttons: { fill: 'outline', case: 'uppercase', brackets: true, round: 0 },
  depth: { shadow: 'none', glow: 0.6 },
  effects: { scanlines: 0.5, vignette: 0.4 },
  backdrop: { pattern: 'lines', patternColor: '#33ff6614', patternSize: 3 },
  css: 'button.primary:hover { background-color: #33ff66; color: #000000 }\ninput { border-style: dashed }',
}

const BLOB = 'blob:http://127.0.0.1:5187/1b4e28ba-2fa1-11d2-883f-0016d3cca427'

test('a terminal style draws square, mono, dashed and bracketed', () => {
  const sheet = themeStylesheet(GREEN, TERMINAL)

  assert.deepEqual(themeStyleProblems(TERMINAL, GREEN), [])
  for (const wanted of [
    '--radius: 0px',
    '--hb-radius-scale: 0',
    '--hb-round: 0px',
    '--hb-line: 1px',
    '--tw-border-style: dashed',
    '--font-text: "JetBrains Mono Variable", monospace',
    '--font-heading: "JetBrains Mono Variable", system-ui, sans-serif',
    '--font-mono: "JetBrains Mono Variable", ui-monospace, monospace',
    '--tracking-text: 0.02em',
    '--hb-shadow: 0 0 #0000',
    'content: "["',
    'content: "]" / ""',
    'border-color: var(--hb-accent)',
    'text-shadow: 0 0 3.4px rgb(51 255 102 / 0.39)',
    'repeating-linear-gradient(to bottom, rgb(0 0 0 / 0.105) 0 1px, transparent 1px 3px)',
    'linear-gradient(to bottom, #33ff6614 1px, transparent 1px)',
    `${THEME_ROOT} [data-slot="button"][data-variant="default"]:hover {\n  background-color: #33ff66;\n  color: #000000;\n}`,
  ]) {
    assert.ok(sheet.includes(wanted), `the sheet has ${wanted}`)
  }
  assert.match(sheet, /:where\(h1, h2, h3, h4\) \{\n {2}text-transform: uppercase;/)
})

test('every rule a style draws is the custom theme’s own, so none of it shows on Light, Dark or Follow the Mac', () => {
  const sheet = themeStylesheet(GREEN, TERMINAL, { image: { url: BLOB, veil: 0.5 } })
  const selectors = (sheet.match(/^[^\s{}][^{}]*(?=\{)/gm) ?? []).flatMap((selector) => selector.split(/,\n/))

  assert.ok(selectors.length > 10)
  for (const selector of selectors) assert.ok(selector.trim().startsWith(THEME_ROOT), `${selector} is scoped to the custom theme`)
})

test('no style draws nothing, and a style without part css draws no part rules', () => {
  assert.equal(themeStylesheet(GREEN, {}), '')
  assert.equal(asThemeStyle({}, GREEN), null)
  assert.doesNotMatch(themeStylesheet(GREEN, { shape: { radius: 4 } }), /data-variant/)
  assert.match(themeStylesheet(GREEN, { shape: { radius: 7 } }), /--hb-radius-scale: 0\.5/)
})

test('type knobs become the variables the app reads', () => {
  const style: ThemeStyle = { type: { size: 1.15, weight: 500, leading: 1.7, headingWeight: 800, headingTracking: 0.1 }, shape: { density: 0.85 } }

  const sheet = themeStylesheet(GREEN, style)

  for (const wanted of ['--hb-theme-scale: 1.15', '--weight-base: 500', 'line-height: 1.7', 'font-weight: 800', 'letter-spacing: 0.1em', '--spacing: calc(0.25rem * 0.85)']) {
    assert.ok(sheet.includes(wanted), `the sheet has ${wanted}`)
  }
})

test('a style the schema does not take is refused in words', () => {
  assert.deepEqual(themeStyleProblems({ shape: { radius: 40 } }, GREEN), ['style.shape.radius must be <= 32.'])
  assert.match(themeStyleProblems({ shape: { corners: 2 } }, GREEN).join(' '), /style\.shape has no setting "corners"/)
})

test('a style is refused with every problem at once, so Hobkin can fix them all', () => {
  const style = {
    colors: { link: '#0a1a0d', focus: '#0b120b', codeBackground: '#000000' },
    type: { font: 'url(https://example.com/a.woff)' },
    backdrop: { gradient: 'linear-gradient(red, #000000)' },
  }

  const problems = themeStyleProblems(style, GREEN).join('\n')

  assert.match(problems, /Links on the background is 1(\.\d)? to 1\. Reading needs 4\.5\./)
  assert.match(problems, /The focus ring on cards is 1(\.\d)? to 1\. A focus ring needs 3\./)
  assert.match(problems, /codeBackground and codeText go together/)
  assert.match(problems, /style\.type\.font must be up to four font names/)
  assert.match(problems, /style\.backdrop\.gradient uses "red"; write its colors as #rrggbb/)
})

test('a style that would leave nothing to read is refused', () => {
  const pictureFont = themeStyleProblems({ type: { font: 'Webdings' } }, GREEN)
  // A fine pattern in a strong color covers most of what text sits on.
  const strongPattern = themeStyleProblems({ backdrop: { pattern: 'grid', patternColor: '#7dff9a', patternSize: 2 } }, GREEN)
  const faintPattern = themeStyleProblems({ backdrop: { pattern: 'grid', patternColor: '#33ff6614' } }, GREEN)
  const brightGradient = themeStyleProblems({ backdrop: { gradient: 'linear-gradient(#000000, #7dff9a)' } }, GREEN)

  assert.match(pictureFont.join(' '), /none that draws letters as pictures/)
  assert.match(strongPattern.join(' '), /Text over the backdrop pattern's #7dff9a is 1 to 1/)
  assert.deepEqual(faintPattern, [])
  assert.match(brightGradient.join(' '), /Text over the backdrop's #7dff9a is 1 to 1/)
})

test('part css is rewritten from what was understood', () => {
  const css = `/* the main button */
     BUTTON.Primary , message.user {
       Background-Color: #000 ; COLOR: var(--hb-accent);
       border: #33FF66 2px dashed;
       font-family: 'JetBrains Mono', monospace;
       box-shadow: 0 0 12px #33ff6680, inset 0 0 0 1px var(--hb-border);
       letter-spacing: .08em
     }
     menu-item:hover { background-color: transparent }
     composer:focus { backdrop-filter: blur( 8px ) }`

  const { rules, problems } = partCss(css, GREEN)

  assert.deepEqual(problems, [])
  assert.deepEqual(rules, [
    `${THEME_ROOT} [data-slot="button"][data-variant="default"],\n${THEME_ROOT} [data-part="message"][data-role="user"] {\n` +
      '  background-color: #000000;\n' +
      '  color: var(--hb-accent);\n' +
      '  border: 2px dashed #33ff66;\n' +
      '  font-family: "JetBrains Mono Variable", monospace;\n' +
      '  box-shadow: 0 0 12px #33ff6680, inset 0 0 0 1px var(--hb-border);\n' +
      '  letter-spacing: 0.08em;\n}',
    `${THEME_ROOT} :is([data-slot="dropdown-menu-item"], [data-slot="dropdown-menu-checkbox-item"], [data-slot="dropdown-menu-radio-item"], [data-slot="dropdown-menu-sub-trigger"], [data-slot="select-item"]):is(:hover, [data-highlighted]) {\n` +
      '  background-color: transparent;\n}',
    `${THEME_ROOT} [data-part="composer"]:focus-within {\n  backdrop-filter: blur(8px);\n  -webkit-backdrop-filter: blur(8px);\n}`,
  ])
})

test('a part names the boxes of what an agent did, and leaves the ones inside them alone', () => {
  const { rules, problems } = partCss('step { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--hb-glow) 50%, transparent) }', GREEN)

  assert.deepEqual(problems, [])
  assert.deepEqual(rules, [
    `${THEME_ROOT} .aa-card:not(.aa-card *) {\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--hb-glow) 50%, transparent);\n}`,
  ])
})

test('part css refuses what could hide, cover, move or relabel, saying why', () => {
  const cases: [css: string, why: RegExp][] = [
    // What could reach outside the part, or outside the app.
    ['card { background-image: url(https://example.com/a.png) }', /url\(\) is not allowed/],
    ['@import "x.css";', /At-rules/],
    ['button { color: #7dff9a !important }', /!important is not allowed/],
    ['button > span { color: #7dff9a }', /parts cannot be combined/],
    ['button { color: \\23 fff }', /Escapes/],
    // What could hide, move or relabel a control.
    ['button { content: "Cancel" }', /cannot set "content"/],
    ['button { display: none }', /cannot set "display"/],
    ['button { position: absolute }', /cannot set "position"/],
    ['button { opacity: 0 }', /cannot set "opacity"/],
    ['button { visibility: hidden }', /cannot set "visibility"/],
    ['button { transform: scale(0) }', /cannot set "transform"/],
    ['button { filter: blur(9px) }', /cannot set "filter"/],
    ['button { clip-path: inset(50%) }', /cannot set "clip-path"/],
    ['button { font-size: 0 }', /font-size must be 9px to 48px/],
    ['button { border-width: 20px }', /must be 0px to 8px/],
    // Selectors that are not parts, variants or states, prototype names among them.
    ['.secret { color: #7dff9a }', /is not a part/],
    ['h1 { color: #7dff9a }', /"h1" is not a part/],
    ['constructor { color: #7dff9a }', /"constructor" is not a part/],
    ['button.huge { color: #7dff9a }', /button has the variants primary/],
    ['button.constructor { color: #7dff9a }', /button has the variants/],
    ['button:visited { color: #7dff9a }', /"visited" is not a state/],
    ['button:tostring { color: #7dff9a }', /"tostring" is not a state/],
    // Text that would not read on what is behind it.
    ['card { background-color: #000000 }', /sets a background, so it must also set color/],
    ['card { background-image: linear-gradient(#000000, #0a110a) }', /must also set color/],
    ['button.primary { color: #050805 }', /color #050805 on #050805 is 1 to 1/],
    ['button { background-color: #33ff66; color: #33ff66 }', /is 1 to 1/],
    ['card { color: #7dff9a; background-image: linear-gradient(#000000, #7dff9a) }', /color #7dff9a on #7dff9a is 1 to 1/],
    ['button { color: var(--hb-surface-2) }', /not set by this theme/],
    // CSS that is not whole.
    ['card { color: #7dff9a', /not closed/],
    ['card { color: #7dff9a } stray', /"stray" is not inside a rule/],
  ]

  for (const [css, why] of cases) {
    const { rules, problems } = partCss(css, GREEN)
    assert.match(problems.join('\n'), why, css)
    assert.deepEqual(rules, [], `${css} draws nothing`)
  }
})

test('a font may be named like a key every object has, and it is still only a name', () => {
  const { rules, problems } = partCss('card { font-family: constructor }', GREEN)

  assert.deepEqual(problems, [])
  assert.match(rules.join(''), /font-family: "constructor"/)
})

test('a style keeps its part css whole or not at all', () => {
  const sheet = themeStylesheet(GREEN, { css: 'button { color: #7dff9a }\ncard { display: none }' })

  assert.doesNotMatch(sheet, /data-slot="button"\] \{/)
  assert.equal(asThemeStyle({ css: 'card { display: none }' }, GREEN), null)
})

test('the veil over an image is just enough for text to read', () => {
  const veiledWhite = (share: number) => mix('#ffffff', GREEN.background, share)

  const veil = imageVeil([[255, 255, 255]], GREEN)

  assert.ok(contrast(GREEN.muted, veiledWhite(veil)) >= 4.5, 'muted text reads over the veiled white')
  const lessVeil = veiledWhite(veil - 0.01)
  assert.ok(contrast(GREEN.muted, lessVeil) < 4.5 || contrast(GREEN.text, lessVeil) < 4.5, 'and a hundredth less would not')
  assert.equal(imageVeil([[5, 8, 5]], GREEN), 0, 'an image as dark as the background needs no veil')
  assert.equal(imageVeil([[5, 8, 5]], GREEN, 0.4), 0.4, 'more veil may be asked for, never less')
})

test('an image backdrop draws only from a url the window made, and veiled', () => {
  const style: ThemeStyle = { backdrop: { image: '0123456789abcdef', fit: 'contain', position: 'bottom right', size: 40, blur: 6 } }

  const sheet = themeStylesheet(GREEN, style, { image: { url: BLOB, veil: 0.62 } })

  assert.deepEqual(themeStyleImages(style), ['0123456789abcdef'])
  assert.ok(sheet.includes(`--hb-bg-image: linear-gradient(rgb(5 8 5 / 0.62), rgb(5 8 5 / 0.62)), url("${BLOB}")`))
  assert.ok(sheet.includes('background-size: 100% 100%, auto 40%'))
  assert.ok(sheet.includes('background-position: 0 0, bottom right'))
  assert.ok(sheet.includes('filter: blur(6px)'))
})

test('how see-through the window is stays the user\'s choice, whatever is behind it', () => {
  const backdrops: NonNullable<ThemeStyle['backdrop']>[] = [
    { image: '0123456789abcdef' },
    { gradient: 'linear-gradient(160deg, #050805, #0a110a)' },
    { pattern: 'grid', patternColor: '#0a110a' },
  ]

  for (const backdrop of backdrops) {
    const sheet = themeStylesheet(GREEN, { backdrop }, { image: { url: BLOB, veil: 0.62 } })
    assert.match(sheet, /--hb-bg-image/, 'the backdrop draws')
    assert.doesNotMatch(sheet, /--hb-see|--hb-opacity|\bopacity:/, `${Object.keys(backdrop)[0]} leaves Background opacity alone`)
  }
})

test('an image backdrop draws nothing from a url the window did not make, and gives way to the bundled photo', () => {
  const style: ThemeStyle = { backdrop: { image: '0123456789abcdef' } }

  assert.doesNotMatch(themeStylesheet(GREEN, style), /url\(/, 'nothing until the window has read the image')
  assert.doesNotMatch(themeStylesheet(GREEN, style, { image: { url: 'https://example.com/a.png', veil: 0.5 } }), /url\(/)
  assert.doesNotMatch(themeStylesheet(GREEN, style, { image: { url: BLOB, veil: 0.6 }, photo: true }), /--hb-bg-image/)
})

test('styles compare by what they say, and their line colors split off', () => {
  assert.ok(sameThemeStyle({ shape: { radius: 0, line: 2 } }, { shape: { line: 2, radius: 0 } }))
  assert.ok(sameThemeStyle(null, {}))
  assert.ok(!sameThemeStyle({ shape: { radius: 0 } }, null))

  assert.deepEqual(splitLineColors({ colors: { border: '#1F5F2C', glow: '#33ff66' }, shape: { radius: 0 } }), {
    style: { shape: { radius: 0 }, colors: { glow: '#33ff66' } },
    border: '#1f5f2c',
  })
  assert.deepEqual(splitLineColors({ colors: { border: '#1f5f2c', borderStrong: '#33ff66' } }), {
    style: null,
    border: '#1f5f2c',
    borderStrong: '#33ff66',
  })
})
