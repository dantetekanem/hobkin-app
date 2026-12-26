import assert from 'node:assert/strict'
import { after, beforeEach, mock, test } from 'node:test'
import type { SheetStep } from '#shared/protocol/theme-sheet.ts'

mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
const { QUIET_MS, moveColors } = await import('../src/app/theme-shift.ts')
after(() => mock.timers.reset())

/** Four steps of ten seconds: two names, of which the second changes once in the round. */
const STEPS: SheetStep[] = ['a', 'b', 'c', 'd'].map((glow, index) => ({
  at: index / 4,
  variables: { '--glow': glow, '--ink': index < 2 ? 'dark' : 'light' },
  colors: { glow },
}))
const ROUND = { key: 'theme', seconds: 40, steps: STEPS }

function fakeWindow() {
  const variables = new Map<string, string>()
  const writes: string[] = []
  const state = { still: false, hidden: false, resting: false }
  const listeners = new Set<() => void>()
  const window = new EventTarget()
  return {
    variables,
    writes,
    page: {
      window,
      style: {
        setProperty: (name: string, value: string) => void (variables.set(name, value), writes.push(name)),
        removeProperty: (name: string) => void variables.delete(name),
      },
      stage: {
        still: () => state.still,
        hidden: () => state.hidden,
        resting: () => state.resting,
        watch: (changed: () => void) => (listeners.add(changed), () => void listeners.delete(changed)),
      },
    },
    change(to: Partial<typeof state>) {
      Object.assign(state, to)
      for (const listener of listeners) listener()
    },
    touch: (type: string, more: object = {}) => window.dispatchEvent(Object.assign(new Event(type), more)),
    glow: () => variables.get('--glow'),
  }
}

const SECOND = 1000
const wait = (ms: number) => mock.timers.tick(ms)
let round = 0
/** Each test is a theme of its own, so none goes on where the one before it stopped. */
beforeEach(() => void (round += 1))
const theme = () => ({ ...ROUND, key: `theme ${round}` })

test('the colors go round a step at a time, and only what changed is written', () => {
  mock.timers.setTime(0)
  const { page, glow, writes } = fakeWindow()
  const told: string[] = []
  const stop = moveColors(theme(), page, (colors) => told.push(colors.glow!))
  assert.equal(glow(), 'a')
  assert.deepEqual(writes.splice(0), ['--glow', '--ink'])

  wait(9 * SECOND)
  assert.equal(glow(), 'a')
  wait(1 * SECOND)
  assert.equal(glow(), 'b')
  assert.deepEqual(writes.splice(0), ['--glow'])

  for (const next of ['c', 'd', 'a']) {
    wait(10 * SECOND)
    assert.equal(glow(), next)
  }
  assert.deepEqual(told, ['a', 'b', 'c', 'd', 'a'])
  stop()
})

test('a window opened again starts about where the round was; the same theme put on again goes on from the color it shows', () => {
  mock.timers.setTime(25 * SECOND)
  const { page, glow } = fakeWindow()
  const same = theme()
  const stop = moveColors(same, page, () => {})
  assert.equal(glow(), 'c')

  mock.timers.setTime(39 * SECOND)
  stop()
  moveColors(same, page, () => {})()
  const again = fakeWindow()
  const stopAgain = moveColors(same, again.page, () => {})
  assert.equal(again.glow(), 'c', 'not d, as the clock says')
  stopAgain()
})

test('no color changes under a hand that types, clicks, scrolls or drags; the next step follows once it rests', () => {
  mock.timers.setTime(0)
  const { page, glow, touch } = fakeWindow()
  const stop = moveColors(theme(), page, () => {})
  for (const [type, more] of [['keydown'], ['wheel'], ['pointerdown'], ['pointermove', { buttons: 1 }]] as const) {
    const before = glow()
    wait(10 * SECOND - 100)
    touch(type, more)
    wait(QUIET_MS - 1)
    assert.equal(glow(), before, `${type} holds it`)
    wait(1)
    assert.notEqual(glow(), before)
  }

  const before = glow()
  wait(10 * SECOND - 100)
  touch('pointermove', { buttons: 0 })
  wait(100)
  assert.notEqual(glow(), before, 'a pointer that only passes over holds nothing')
  stop()
})

test('hidden, it waits and goes on from the color it shows; under Still it shows its own colors and stays', () => {
  mock.timers.setTime(0)
  const { page, glow, change } = fakeWindow()
  const stop = moveColors(theme(), page, () => {})
  wait(10 * SECOND)
  change({ hidden: true })
  wait(3600 * SECOND)
  assert.equal(glow(), 'b')
  change({ hidden: false })
  wait(10 * SECOND)
  assert.equal(glow(), 'c', 'one step on, never a jump to what the clock says')

  change({ still: true })
  assert.equal(glow(), 'a')
  wait(3600 * SECOND)
  assert.equal(glow(), 'a')
  change({ still: false })
  wait(10 * SECOND)
  assert.equal(glow(), 'b')
  stop()
})

test('stopping takes its colors away and leaves nothing running', () => {
  mock.timers.setTime(0)
  const { page, variables, change } = fakeWindow()
  const stop = moveColors(theme(), page, () => {})
  stop()
  assert.equal(variables.size, 0)
  change({ hidden: false })
  wait(100 * SECOND)
  assert.equal(variables.size, 0)
})
