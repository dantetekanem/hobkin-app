import assert from 'node:assert/strict'
import { after, mock, test } from 'node:test'
import { createElement } from 'react'
import { mountCounting } from './render-count.ts'

// The page's visibility and the window's focus, which the clocks follow.
let visibility: 'visible' | 'hidden' = 'visible'
const changed: (() => void)[] = []
const focusing: Record<string, (() => void)[]> = { focus: [], blur: [] }
const marks = new Set<string>()
const attrObservers: (() => void)[] = []
Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: class {
  constructor(cb: () => void) { attrObservers.push(cb) }
  observe() {}
} })
const setResting = (on: boolean) => {
  if (on) marks.add('data-resting')
  else marks.delete('data-resting')
  for (const cb of attrObservers) cb()
}
Object.defineProperty(globalThis, 'document', { configurable: true, value: {
  get visibilityState() { return visibility },
  getElementById: () => null,
  addEventListener: (type: string, listener: () => void) => type === 'visibilitychange' && changed.push(listener),
  documentElement: {
    hasAttribute: (name: string) => marks.has(name),
    toggleAttribute: (name: string, on: boolean) => (on ? marks.add(name) : marks.delete(name)),
  },
} })
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  addEventListener: (type: string, listener: () => void) => focusing[type]?.push(listener),
} })
/** What the Mac window says when the page loses the keyboard: false when another app is in front. */
let inFront = false
const focus = async (type: 'focus' | 'blur') => {
  for (const listener of focusing[type]!) listener()
  await Promise.resolve()
  await Promise.resolve()
}
const show = (now: 'visible' | 'hidden') => {
  visibility = now
  for (const listener of changed) listener()
}
mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
const { RESTING_MIN_PACE_MS, readClock, setWindowCheck, subscribeClock } = await import('../src/lib/clock.ts')
setWindowCheck(async () => inFront)
const { useNow, useToday } = await import('../src/features/chat/use-now.ts')
after(() => {
  mock.timers.reset()
  Reflect.deleteProperty(globalThis, 'document')
  Reflect.deleteProperty(globalThis, 'window')
  Reflect.deleteProperty(globalThis, 'MutationObserver')
})

test('everything shown at one pace reads one time and moves on one tick', () => {
  const heard: number[] = []
  const stops = [subscribeClock(1000, () => heard.push(readClock(1000))), subscribeClock(1000, () => heard.push(readClock(1000)))]
  mock.timers.tick(1000)
  assert.deepEqual(heard, [Date.now(), Date.now()])
  mock.timers.tick(1000)
  assert.equal(heard.length, 4)
  stops.forEach((stop) => stop())
  mock.timers.tick(5000)
  assert.equal(heard.length, 4, 'a pace nobody shows does not tick')
})

test('nothing ticks while the window is hidden, and the time is read again as it comes back', () => {
  const heard: number[] = []
  const stop = subscribeClock(30_000, () => heard.push(readClock(30_000)))
  show('hidden')
  mock.timers.tick(90_000)
  assert.deepEqual(heard, [])
  show('visible')
  assert.deepEqual(heard, [Date.now()], 'back in sight, it reads the time at once')
  mock.timers.tick(30_000)
  assert.equal(heard.length, 2)
  stop()
})

test('nothing ticks and no animation runs while the window is behind another app, and it comes back at once', async () => {
  const heard: number[] = []
  const stop = subscribeClock(1000, () => heard.push(readClock(1000)))
  inFront = false
  await focus('blur')
  assert.ok(marks.has('data-away'), 'the page is marked, so its CSS animations rest')
  mock.timers.tick(5000)
  assert.deepEqual(heard, [], 'the working line and every clock rest')
  await focus('focus')
  assert.ok(!marks.has('data-away'))
  assert.deepEqual(heard, [Date.now()], 'back in focus, it reads the time at once')
  // The keyboard moving into the canvas, with the window still in front, keeps everything moving.
  inFront = true
  await focus('blur')
  assert.ok(!marks.has('data-away'))
  mock.timers.tick(1000)
  assert.equal(heard.length, 2)
  stop()
})

test('a screen whose clock is in the leaf that shows the time does not draw for its ticks', async () => {
  const draws = { screen: 0, time: 0, resting: 0 }
  const Time = () => {
    draws.time += 1
    useNow(true, 1000)
    return null
  }
  const Resting = () => {
    draws.resting += 1
    useNow(false, 1000)
    return null
  }
  const Screen = () => {
    draws.screen += 1
    return [createElement(Time, { key: 'time' }), createElement(Resting, { key: 'resting' })]
  }
  const mounted = await mountCounting(() => createElement(Screen))
  for (let second = 0; second < 3; second++) await mounted.change(() => mock.timers.tick(1000))
  assert.deepEqual(draws, { screen: 1, time: 4, resting: 1 })
  await mounted.unmount()
})

test('day labels draw again when the day turns, not each minute', async () => {
  mock.timers.setTime(new Date(2026, 10, 21, 23, 57, 30).getTime())
  let draws = 0
  let today = 0
  const Column = () => {
    draws += 1
    today = useToday()
    return null
  }
  const mounted = await mountCounting(() => createElement(Column))
  assert.equal(today, new Date(2026, 10, 21).getTime())
  for (let minute = 0; minute < 2; minute++) await mounted.change(() => mock.timers.tick(60_000))
  assert.equal(draws, 1, 'the minutes before midnight draw nothing')
  await mounted.change(() => mock.timers.tick(60_000))
  assert.equal(draws, 2)
  assert.equal(today, new Date(2026, 10, 22).getTime())
  await mounted.unmount()
})

test('fast clocks slow to RESTING_MIN_PACE_MS while data-resting and snap back immediately on wake', () => {
  const fast: number[] = []
  const slow: number[] = []
  const stopFast = subscribeClock(1000, () => fast.push(readClock(1000)))
  const stopSlow = subscribeClock(30_000, () => slow.push(readClock(30_000)))

  setResting(true)
  mock.timers.tick(4000)
  assert.equal(fast.length, 0, 'fast 1s clock does not tick every second while resting')
  mock.timers.tick(RESTING_MIN_PACE_MS - 4000)
  assert.equal(fast.length, 1, 'fast clock ticks once every RESTING_MIN_PACE_MS while resting')
  assert.equal(slow.length, 0, 'slower 30s clock keeps its own cadence')

  mock.timers.tick(1000)
  setResting(false)
  assert.equal(fast.length, 2, 'waking from resting immediately reads the current time')
  mock.timers.tick(1000)
  assert.equal(fast.length, 3, 'and restores the 1s cadence immediately')
  stopFast()
  stopSlow()
})

test('a stale async blur check resolving after focus never marks the window away', async () => {
  let resolveFront!: (front: boolean) => void
  setWindowCheck(() => new Promise<boolean>((resolve) => { resolveFront = resolve }))
  const heard: number[] = []
  const stop = subscribeClock(1000, () => heard.push(readClock(1000)))

  for (const listener of focusing.blur!) listener()
  await focus('focus')
  resolveFront(false)
  await Promise.resolve()
  await Promise.resolve()

  assert.equal(marks.has('data-away'), false, 'stale blur result must not override newer focus')
  mock.timers.tick(1000)
  assert.ok(heard.length >= 1, 'clocks continue running while focused')
  setWindowCheck(async () => inFront)
  stop()
})

// Import after installing the fake DOM and timers above, just like useNow.
test('the quota strip follows the shared clock without announcing each tick', async t => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { QuotaWaitStrip } = await import('../src/features/chat/QuotaWaitStrip.tsx')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { screenStore } = await import('../src/lib/host/screen.ts')
  const { applyLink } = await import('../src/lib/host/state.ts')
  const previous = hostStore.getState()
  t.mock.method(screenStore, 'getInitialState', hostStore.getState)
  const render = (conversation: string) => renderToStaticMarkup(createElement(QuotaWaitStrip, { conversation }))
  try {
    const future = Date.now() + 431_000
    const main = { id: 'quota-1', conversation: 'main', run: 'turn-1', resetAt: future, status: 'waiting' } as const
    const agent = { ...main, id: 'quota-2', conversation: '1234abcd', run: 'turn-2', status: 'blocked' } as const
    hostStore.setState({ ...previous, snapshotReady: true, link: 'open', epoch: 1, home: '/fake/home',
      owner: { state: 'live', limits: { images: 4, imageBytes: 1 } }, snapshot: { connection: 'connected', quotaWaits: [main, agent] } }, true)
    const waiting = render('main')
    assert.match(waiting, /role="status"/)
    assert.match(waiting, /role="timer" aria-live="off"/)
    assert.ok(waiting.includes(`dateTime="${new Date(future).toISOString()}"`))
    assert.ok(waiting.includes(new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(future)))
    assert.match(waiting, /automatic resume/i)
    assert.match(waiting, /Cancel wait/)
    assert.doesNotMatch(waiting, /availability or approval/)
    assert.match(waiting, /7 min 11 sec/)
    mock.timers.tick(1000)
    assert.match(render('main'), /7 min 10 sec/)
    assert.match(render(agent.conversation), /availability or approval/)
    assert.doesNotMatch(render(agent.conversation), /role="timer"/)
    hostStore.setState(applyLink(hostStore.getState(), 'lost'), true)
    assert.doesNotMatch(render('main'), /Cancel wait|role="timer"|Quota limit/)
  } finally {
    hostStore.setState(previous, true)
  }
})
