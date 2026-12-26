import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startPainted, type Slide } from '../src/app/painted-slides.ts'

/** A page whose pictures and clock move only when told to. */
function page() {
  let next = 0
  const waiting = new Map<number, () => void>()
  const ask = (run: () => void) => (waiting.set(++next, run), next)
  const timers = new Map<number, () => void>()
  return {
    request: ask,
    cancel: (id: number) => void waiting.delete(id),
    later: (run: () => void) => (timers.set(++next, run), next),
    never: (id: number) => void timers.delete(id),
    picture() {
      const now = [...waiting.values()]
      waiting.clear()
      for (const run of now) run()
    },
    tooLong() {
      const now = [...timers.values()]
      timers.clear()
      for (const run of now) run()
    },
    get asked() { return waiting.size + timers.size },
  }
}
const slide = (time = 0): Slide & { said: string[] } => {
  const said: string[] = []
  return { time, said, pause: () => void said.push('pause'), play: () => void said.push('play') }
}

test('both slides wait for the picture that draws the new screen, then leave together on the next', () => {
  const frames = page()
  const [leaving, coming] = [slide(), slide()]
  startPainted([leaving, coming], frames)
  assert.deepEqual([leaving.said, coming.said], [['pause'], ['pause']])
  frames.picture()
  assert.deepEqual([leaving.said, coming.said], [['pause'], ['pause']], 'this picture is the one that draws it')
  frames.picture()
  assert.deepEqual([leaving.said, coming.said], [['pause', 'play'], ['pause', 'play']])
  assert.equal(frames.asked, 0, 'nothing is left waiting')
})

test('a screen already on its way goes on, and with nothing to hold no picture is asked for', () => {
  const frames = page()
  const older = slide(0.12)
  startPainted([older], frames)
  assert.deepEqual(older.said, [])
  assert.equal(frames.asked, 0)
})

test('a second move before the first left lets go of what the first held', () => {
  const frames = page()
  const held = slide()
  const stop = startPainted([held], frames)
  stop()
  assert.deepEqual(held.said, ['pause', 'play'])
  frames.picture()
  frames.picture()
  frames.tooLong()
  assert.deepEqual(held.said, ['pause', 'play'], 'and only once')
})

test('a window nobody sees draws nothing, so the slides leave after a second at most', () => {
  const frames = page()
  const held = slide()
  startPainted([held], frames)
  frames.tooLong()
  assert.deepEqual(held.said, ['pause', 'play'])
  assert.equal(frames.asked, 0)
})
