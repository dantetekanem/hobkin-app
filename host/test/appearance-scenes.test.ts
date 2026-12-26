import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { NORTHERN_LIGHTS, NORTHERN_LIGHTS_SCENE } from '#shared/protocol/northern-lights.ts'
import { themeStyleProblems } from '#shared/protocol/theme-style.ts'
import { Appearance } from '../src/appearance.ts'
import { AppearanceFile, readThemeScene } from '../src/appearance-file.ts'
import { appearanceRequest } from '../src/appearance-host.ts'

const NIGHT = { background: '#11131b', surface: '#1a1d27', text: '#e9e6dd', muted: '#a3a6b0', accent: '#5fd9a6' }
const DRAWS = "const pen = canvas.getContext('2d')\nreturn ({ width, height }) => pen.clearRect(0, 0, width, height)\n"
const HOUR = 60 * 60 * 1000

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'theme-scenes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let now = Date.now()
  const appearance = new Appearance({ onChange: () => {}, file: new AppearanceFile(root), now: () => new Date(now) })
  const file = (name: string, content: string | Uint8Array) => {
    const path = join(root, name)
    writeFileSync(path, content)
    return path
  }
  return { root, appearance, file, later: (ms: number) => (now += ms) }
}

test("a theme's code is kept by what it says, used as its scene and read back for the window", async (t) => {
  const { appearance, file } = setup(t)

  const kept = appearance.keepScene(await readThemeScene(file('waves.js', DRAWS)))

  assert.deepEqual(kept, { id: createHash('sha256').update(DRAWS).digest('hex').slice(0, 16), bytes: DRAWS.length })
  assert.equal(appearance.keepScene(DRAWS).id, kept.id, 'the same code is the same scene')
  appearance.set(NIGHT, 'Waves', undefined, { scene: { code: kept.id, height: 200 } })
  assert.equal(appearanceRequest(appearance)?.style?.scene?.code, kept.id)
  assert.deepEqual(appearance.sceneCode(kept.id), { id: kept.id, code: DRAWS })
})

test('code that is not JavaScript, or too much of it, is refused with what is wrong', async (t) => {
  const { appearance, file } = setup(t)

  await assert.rejects(readThemeScene(file('broken.js', 'const a = 1\nconst b = \nreturn () => {}')), /line 3/)
  await assert.rejects(readThemeScene(file('long.js', `// ${'x'.repeat(65536)}\n`)), /at most 64 KB/)
  await assert.rejects(readThemeScene(file('binary.js', new Uint8Array([0, 1, 2, 3]))), /not a text file/)
  assert.throws(() => appearance.set(NIGHT, 'Nothing', undefined, { scene: { code: 'ffffffffffffffff' } }), /No theme scene has the id ffffffffffffffff\. Keep its code with appearance\.scene first/)
  assert.throws(() => appearance.sceneCode('ffffffffffffffff'), /No theme scene has the id/)
})

test('a scene no theme uses goes an hour after it was kept; one a kept theme uses stays', (t) => {
  const { root, appearance, later } = setup(t)
  const scenes = join(root, 'client/theme-scenes')
  const unused = appearance.keepScene(`${DRAWS}// a\n`)
  const used = appearance.keepScene(`${DRAWS}// b\n`)
  appearance.set(NIGHT, 'Kept', undefined, { scene: { code: used.id } })
  assert.equal(readdirSync(scenes).length, 2, 'within the hour both stay')

  later(HOUR + 1000)
  appearance.set(NIGHT, 'Plain')

  assert.equal(existsSync(join(scenes, `${unused.id}.js`)), false)
  assert.equal(existsSync(join(scenes, `${used.id}.js`)), true, 'the kept theme still uses it')
})

test('the northern lights are always there, for the app and for any theme', (t) => {
  const { appearance } = setup(t)
  const code = readFileSync(new URL('../src/theme-scene/northern-lights.js', import.meta.url), 'utf8')

  assert.equal(NORTHERN_LIGHTS_SCENE, createHash('sha256').update(code).digest('hex').slice(0, 16), 'the id in shared/protocol/northern-lights.ts is the code\'s own')
  assert.deepEqual(themeStyleProblems(NORTHERN_LIGHTS.style, NORTHERN_LIGHTS.palette), [])
  assert.equal(appearance.sceneCode(NORTHERN_LIGHTS_SCENE).code, code)
  assert.doesNotThrow(() => appearance.set(NIGHT, 'Mine', undefined, { scene: { code: NORTHERN_LIGHTS_SCENE } }))
})

test('what the window says of its scene is there to read, for the theme on now only', (t) => {
  const { appearance } = setup(t)
  const { id } = appearance.keepScene(DRAWS)
  assert.equal(appearance.sceneState(), null, 'no scene, nothing to say')

  appearance.set(NIGHT, 'Waves', undefined, { scene: { code: id } })
  assert.deepEqual(appearance.sceneState(), { id, state: 'waiting', words: 'The window has not said yet. Look again in a few seconds.' })

  appearance.sceneReport({ id, drawing: false, words: "Can't find variable: missing (line 5)" })
  assert.deepEqual(appearance.sceneState(), { id, state: 'stopped', words: "Can't find variable: missing (line 5)" })
  appearance.sceneReport({ id: NORTHERN_LIGHTS_SCENE, drawing: true })
  assert.equal(appearance.sceneState()?.state, 'stopped', 'a report about another scene changes nothing')

  appearance.use('northern-lights')
  assert.equal(appearance.sceneState()?.state, 'waiting')
  appearance.sceneReport({ id: NORTHERN_LIGHTS_SCENE, drawing: true })
  assert.deepEqual(appearance.sceneState(), { id: NORTHERN_LIGHTS_SCENE, state: 'drawing', words: null })
  appearance.use('dark')
  assert.equal(appearance.sceneState(), null)
})
