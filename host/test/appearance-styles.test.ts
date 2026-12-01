import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ThemeStyle } from '#shared/protocol/theme-style.ts'
import { Appearance } from '../src/appearance.ts'
import { AppearanceFile } from '../src/appearance-file.ts'
import { appearanceRequest, loadHostAppearance } from '../src/appearance-host.ts'
import { encodeAppearanceStyle } from '../src/appearance-style.ts'
import { createClientTool } from '../src/client-tool.ts'
import { runCommand } from '../src/commands.ts'

const GREEN = { background: '#050805', surface: '#0a110a', text: '#7dff9a', muted: '#4fbf6a', accent: '#33ff66' }
const DRACULA = { background: '#282a36', surface: '#343746', text: '#f8f8f2', muted: '#b5b9d6', accent: '#bd93f9' }
const TERMINAL: ThemeStyle = {
  colors: { border: '#1f5f2c', borderStrong: '#33ff66', glow: '#33ff66' },
  type: { font: 'JetBrains Mono, monospace', headingFont: 'JetBrains Mono', headingCase: 'uppercase' },
  shape: { radius: 0, round: 0, lineStyle: 'dashed' },
  buttons: { fill: 'outline', brackets: true },
  effects: { scanlines: 0.4 },
  css: 'button.primary:hover { background-color: #33ff66; color: #000000 }',
}
/** TERMINAL as the host keeps it: its line colors beside the five colors, the rest as its style. */
const KEPT_TERMINAL: ThemeStyle = { ...TERMINAL, colors: { glow: '#33ff66' } }

function home(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'theme-styles-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const logs: string[] = []
  const start = () => loadHostAppearance(root, () => {}, (line) => logs.push(line), async () => root)
  return { root, logs, start }
}

function toolFor(appearance: Appearance) {
  const handlers = {
    'appearance.set': ({ palette, name, asked, style }: { palette: typeof GREEN; name?: string; asked?: string; style?: ThemeStyle }) => appearance.set(palette, name, asked, style),
    'appearance.guide': () => appearance.guide(),
  }
  return createClientTool({ run: (name, args) => runCommand(handlers as never, name, args) })
}

test("a theme's style is kept, comes back on a restart, and comes back with its kept theme", async (t) => {
  const { root, start } = home(t)
  const colorsFile = join(root, 'client/custom.css')
  const styleFile = join(root, 'client/custom-style.json')
  const appearance = await start()

  appearance.set(GREEN, 'Green Screen', 'an old green terminal', TERMINAL)

  const request = appearanceRequest(appearance)
  assert.deepEqual([request?.style, request?.border, request?.borderStrong], [KEPT_TERMINAL, '#1f5f2c', '#33ff66'])
  assert.match(readFileSync(colorsFile, 'utf8'), /--hb-border: #1f5f2c;/)
  assert.deepEqual(JSON.parse(readFileSync(styleFile, 'utf8')), KEPT_TERMINAL)

  const restarted = await start()
  assert.deepEqual(appearanceRequest(restarted)?.style, KEPT_TERMINAL)
  assert.deepEqual(restarted.kept().themes[0]?.style, KEPT_TERMINAL)

  // Another theme without a style shows without one; picking the terminal brings its style back.
  restarted.set(DRACULA, 'Dracula')
  assert.equal(appearanceRequest(restarted)?.style, undefined)
  assert.equal(existsSync(styleFile), false)
  const terminal = restarted.kept().themes.find(({ name }) => name === 'Green Screen')
  restarted.pick(terminal!.id)
  assert.deepEqual(appearanceRequest(restarted)?.style, KEPT_TERMINAL)
  assert.deepEqual(appearanceRequest(await start())?.style, KEPT_TERMINAL)

  // A built-in theme takes the style away with the colors, and a restart keeps it away.
  restarted.use('dark')
  assert.equal(existsSync(styleFile), false)
  assert.equal((await start()).state, null)
})

test('the same colors with another style are another theme; the same style again is the same one', async (t) => {
  const { start } = home(t)
  const appearance = await start()

  appearance.set(GREEN, 'Square', undefined, { shape: { radius: 0 } })
  appearance.set(GREEN, 'Round', undefined, { shape: { radius: 12 } })
  appearance.set(GREEN, 'Square again', undefined, { shape: { radius: 0 } })
  appearance.set(GREEN, 'Plain')

  assert.deepEqual(appearance.kept().themes.map(({ name }) => name), ['Plain', 'Round', 'Square again'])
})

test('a style that would not do is refused with each problem, and nothing changes', async () => {
  const appearance = new Appearance({ onChange: () => {} })
  const tool = toolFor(appearance)
  const setTheme = (style: unknown) => tool.execute('1', { action: 'run', name: 'appearance.set', args: { palette: GREEN, style } })

  await assert.rejects(setTheme({ shape: { radius: 99 } }), /style\.shape\.radius must be <= 32/)
  await assert.rejects(
    setTheme({ css: 'card { display: none }', colors: { link: '#050805' } }),
    (error: Error) => /Links on the background is 1 to 1/.test(error.message) && /cannot set "display"/.test(error.message),
  )
  assert.throws(() => appearance.set(GREEN, undefined, undefined, { backdrop: { image: '0123456789abcdef' } }), /No theme image has the id 0123456789abcdef/)

  assert.equal(appearance.state, null)
})

test('hobkin reads the guide through the client tool, and its worked example is a theme that passes', async () => {
  const appearance = new Appearance({ onChange: () => {} })
  const tool = toolFor(appearance)

  const { guide } = (await tool.execute('1', { action: 'run', name: 'appearance.guide' })).details as { guide: string }

  assert.match(tool.description, /appearance\.guide/)
  assert.match(guide, /`button` \(variants: primary, outline, secondary, ghost, danger, link, icon\)/)
  assert.match(guide, /`box-shadow`/)
  assert.doesNotMatch(guide, /\{\{/, 'every placeholder is filled in')

  const example = /```json\n([\s\S]*?)\n```/.exec(guide)?.[1]
  assert.ok(example, 'the guide has a worked example')
  await tool.execute('2', { action: 'run', name: 'appearance.set', args: JSON.parse(example) })
  assert.equal(appearance.state?.name, 'Green Screen')
  assert.equal(appearance.state?.style?.shape?.lineStyle, 'dashed')
})

test("a style that no longer fits its colors is left off on load, with a word, and the theme still shows", async (t) => {
  const { root, logs, start } = home(t)
  mkdirSync(join(root, 'client'))
  writeFileSync(join(root, 'client/custom.css'), encodeAppearanceStyle({ palette: GREEN }))
  writeFileSync(join(root, 'client/custom-style.json'), JSON.stringify({ colors: { link: '#050805' } }))

  const appearance = await start()

  assert.deepEqual([appearanceRequest(appearance)?.palette, appearanceRequest(appearance)?.style], [GREEN, undefined])
  assert.match(logs.join('\n'), /style no longer fits it/)
})

test('the theme child writes colors alone, so the theme it makes has no style', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'theme-child-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const appearance = new Appearance({ onChange: () => {}, file: new AppearanceFile(root) })
  appearance.set(GREEN, 'Green Screen', undefined, TERMINAL)

  appearance.replaceStyle({ content: encodeAppearanceStyle({ palette: DRACULA }) })

  assert.equal(appearanceRequest(appearance)?.style, undefined)
  assert.equal(existsSync(join(root, 'client/custom-style.json')), false)
})
