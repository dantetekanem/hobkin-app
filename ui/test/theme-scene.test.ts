import assert from 'node:assert/strict'
import { after, mock, test } from 'node:test'
import type { SceneReport, ToScene } from '#shared/protocol/theme-scene.ts'
import type { SceneWindow } from '../src/app/theme-scene.ts'

mock.timers.enable({ apis: ['setInterval'] })
const { sceneKeeper } = await import('../src/app/theme-scene.ts')
const { TICK_MS } = await import('../src/app/theme-scene-life.ts')
after(() => mock.timers.reset())

/** A page element with what the keeper sets on it, and what it was told. */
class FakeFrame {
  attributes = new Map<string, string>()
  style: Record<string, string> = {}
  inert = false
  told: ToScene[] = []
  contentWindow = { postMessage: (message: ToScene) => void this.told.push(message) }
  gone = false
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  remove() {
    this.gone = true
  }
}

const NIGHT = { background: '#11131b', surface: '#1a1d27', text: '#e9e6dd', muted: '#a3a6b0', accent: '#5fd9a6' }
const LIGHTS = { code: '0123456789abcdef', height: 170, palettes: [NIGHT] }
const COLORS = { glow: '#4cc38a' }
/** The small copy of a picture in one color. */
const picture = (r: number, g: number, b: number, alpha: number) => ({ scene: 'seen', pixels: new Uint8ClampedArray(64 * 64 * 4).map((_, at) => [r, g, b, alpha][at % 4]!) })

function fakeWindow({ codes = { [LIGHTS.code]: 'return () => {}' } as Record<string, string> } = {}) {
  const frames: FakeFrame[] = []
  const reports: SceneReport[] = []
  const reads: string[] = []
  const state = { still: false, hidden: false, resting: false, address: 'http://127.0.0.1:5188' as string | null }
  const watching = new Set<() => void>()
  const linked = new Set<() => void>()
  const window = new EventTarget()
  const keeper = sceneKeeper({
    window,
    document: { createElement: () => new FakeFrame(), body: { append: (frame: unknown) => void frames.push(frame as FakeFrame) } } as unknown as SceneWindow['document'],
    stage: {
      still: () => state.still,
      hidden: () => state.hidden,
      resting: () => state.resting,
      watch: (changed) => (watching.add(changed), () => void watching.delete(changed)),
    },
    host: {
      address: () => state.address,
      code: async (id) => {
        reads.push(id)
        if (!codes[id]) throw Error('The host has no such command.')
        return codes[id]
      },
      report: (report) => void reports.push(report),
      onOpen: (opened) => (linked.add(opened), () => void linked.delete(opened)),
    },
  })
  const say = (data: unknown, source: unknown = frames.at(-1)!.contentWindow) => window.dispatchEvent(Object.assign(new Event('message'), { data, source }))
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  return {
    keeper,
    frames,
    reports,
    reads,
    codes,
    say,
    change(to: Partial<typeof state>) {
      Object.assign(state, to)
      for (const listener of watching) listener()
    },
    openLink: () => linked.forEach((opened) => opened()),
    settle,
    draws: async () => {
      await settle()
      say({ scene: 'ready' })
      say({ scene: 'picture' })
      return frames.at(-1)!
    },
  }
}

test('a scene is a page of the host that can only run scripts, behind everything and out of reach', async () => {
  const { keeper, frames, settle } = fakeWindow()
  keeper.show(LIGHTS, COLORS)
  await settle()
  const [frame] = frames
  assert.equal(frame!.attributes.get('src'), 'http://127.0.0.1:5188/theme-scene')
  assert.equal(frame!.attributes.get('sandbox'), 'allow-scripts')
  assert.equal(frame!.attributes.get('aria-hidden'), 'true')
  assert.equal(frame!.inert, true)
  assert.deepEqual([frame!.style.zIndex, frame!.style.pointerEvents, frame!.style.height, frame!.style.top], ['-1', 'none', '170px', '0'])
  assert.equal(frame!.style.opacity, '0', 'nothing shows before the first picture')
  keeper.show(null)
})

test('the page is given the code once it asks, shows with its first picture, and follows the colors after that', async () => {
  const { keeper, frames, reports, reads, say, settle } = fakeWindow()
  keeper.show({ ...LIGHTS, pace: 30, sharpness: 0.5 }, COLORS)
  await settle()
  const frame = frames[0]!
  assert.deepEqual(frame.told, [])
  say({ scene: 'ready' })
  assert.deepEqual(frame.told, [{ start: { code: 'return () => {}', colors: COLORS, sharpness: 0.5, pace: 30, moving: true } }])
  say({ scene: 'picture' })
  assert.equal(frame.style.opacity, 'calc(var(--hb-opacity, 1) * 1)', "as it draws, and as see-through as the user's Background opacity")
  assert.deepEqual(reports, [{ id: LIGHTS.code, drawing: true }])

  keeper.color({ glow: '#b29bff' })
  assert.deepEqual(frame.told.at(-1), { colors: { glow: '#b29bff' } })
  keeper.show({ ...LIGHTS, pace: 30, sharpness: 0.5 }, COLORS)
  assert.equal(frames.length, 1, 'the same scene again goes on')
  assert.deepEqual(reads, [LIGHTS.code])
  keeper.show(null)
  assert.equal(frame.gone, true)
})

test('it is held back only when a picture of it is too bright for words over it, and never comes back stronger', async () => {
  const { keeper, frames, say, settle } = fakeWindow()
  const strength = () => Number(/\* ([\d.]+)\)/.exec(frames[0]!.style.opacity!)?.[1])
  keeper.show(LIGHTS, COLORS)
  await settle()
  say({ scene: 'ready' })
  say(picture(40, 160, 120, 40))
  assert.equal(frames[0]!.style.opacity, '0')
  say({ scene: 'picture' })
  assert.equal(strength(), 1)
  say(picture(255, 255, 255, 255))
  const bright = strength()
  assert.ok(bright > 0.1 && bright < 0.3, `${bright}`)
  say(picture(0, 0, 0, 0))
  assert.equal(strength(), bright)
  say({ scene: 'seen', pixels: [255, 255, 255, 255] })
  assert.equal(strength(), bright, 'anything else is no picture')
  keeper.show(null)
})

test('it moves at its pace, at half the work while the window rests, and holds while nobody sees it or nothing moves', async () => {
  const { keeper, change, draws } = fakeWindow()
  keeper.show(LIGHTS, COLORS)
  const frame = await draws()
  change({ resting: true })
  assert.deepEqual(frame.told.at(-1), { move: 12 })
  change({ resting: false })
  assert.deepEqual(frame.told.at(-1), { move: 24 })
  const said = frame.told.length
  change({})
  assert.equal(frame.told.length, said, 'nothing changed, nothing said')
  change({ hidden: true })
  assert.deepEqual(frame.told.at(-1), { hold: true })
  change({ hidden: false, still: true })
  assert.deepEqual(frame.told.at(-1), { hold: true })
  change({ still: false })
  assert.deepEqual(frame.told.at(-1), { move: 24 })
  keeper.show(null)
})

test('only its own page is listened to, and code that fails or hangs is taken away and said', async () => {
  const { keeper, reports, say, draws } = fakeWindow()
  keeper.show(LIGHTS, COLORS)
  const frame = await draws()
  say({ scene: 'failed', words: 'from somewhere else' }, {})
  assert.equal(frame.gone, false)
  say({ scene: 'failed', words: "Can't find variable: missing (line 5)" })
  assert.equal(frame.gone, true)
  assert.deepEqual(reports.at(-1), { id: LIGHTS.code, drawing: false, words: "Can't find variable: missing (line 5)" })

  const hangs = fakeWindow()
  hangs.keeper.show(LIGHTS, COLORS)
  const hung = await hangs.draws()
  for (let look = 0; look < 3; look++) mock.timers.tick(TICK_MS)
  assert.equal(hung.gone, true)
  assert.match(hangs.reports.at(-1)!.words!, /stopped answering/)
})

test('a host that is not there yet, or an older one, is asked again once it opens', async () => {
  const none = fakeWindow({ codes: {} })
  none.keeper.show(LIGHTS, COLORS)
  await none.settle()
  assert.equal(none.frames.length, 0, 'no code, no page')
  none.codes[LIGHTS.code] = 'return () => {}'
  none.openLink()
  const frame = await none.draws()
  assert.equal(frame.gone, false)
  none.openLink()
  await none.settle()
  assert.equal(none.frames.length, 1, 'one that draws goes on')
  assert.deepEqual(none.reports.at(-1), { id: LIGHTS.code, drawing: true }, 'and a new host hears of it')
  none.keeper.show(null)

  const slow = fakeWindow()
  slow.keeper.show(LIGHTS, COLORS)
  await slow.settle()
  for (let look = 0; look < 4; look++) mock.timers.tick(TICK_MS)
  assert.equal(slow.frames[0]!.gone, true, 'its page never opened')
  slow.openLink()
  assert.equal(slow.frames.length, 2)
  slow.keeper.show(null)
})

test('a theme put on while the code of another is still read shows only its own', async () => {
  const other = 'fedcba9876543210'
  const { keeper, frames, settle, say } = fakeWindow({ codes: { [LIGHTS.code]: 'lights', [other]: 'other' } })
  keeper.show(LIGHTS, COLORS)
  keeper.show({ ...LIGHTS, code: other }, COLORS)
  await settle()
  assert.equal(frames.length, 1)
  say({ scene: 'ready' })
  assert.deepEqual((frames[0]!.told[0] as { start: { code: string } }).start.code, 'other')
  keeper.show(null)
})
