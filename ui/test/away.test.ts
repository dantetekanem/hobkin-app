import assert from 'node:assert/strict'
import { after, mock, test } from 'node:test'

mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
const { AWAY_AFTER_MS, LATE_LOOP_MS, REST_AFTER_MS, holdLoops, startAway, watchAway } = await import('../src/app/away.ts')
const { useSettings } = await import('../src/features/settings/store.ts')
const { canvasGrowth, covered, CONVERSATION_WIDTH } = await import('../src/app/view-store.ts')
after(() => mock.timers.reset())

test('the chat is covered once the canvas has grown over all of it, and not while any of it shows or has the keyboard', () => {
  const conversationWidth = CONVERSATION_WIDTH.initial
  const split = canvasGrowth({ screen: 'agent', canvasEngaged: false, conversationWidth, split: true })
  const review = canvasGrowth({ screen: 'review', canvasEngaged: true, conversationWidth })
  const settled = { conversationWidth, settled: true, chatFocused: false }

  assert.equal(covered({ ...settled, growth: split }), true, "a durable hobkin's split covers the whole chat")
  assert.equal(covered({ ...settled, growth: split, settled: false }), false, 'not while the canvas is still growing')
  assert.equal(covered({ ...settled, growth: split, chatFocused: true }), false, 'not while the keyboard is in the chat')
  assert.equal(covered({ ...settled, growth: review }), false, 'a review leaves a strip of the chat in view')
  assert.equal(covered({ ...settled, growth: 0 }), false)
})

/** A running animation, as `getAnimations()` gives it: a loop runs forever, a one-shot (an entrance, a fade) once. */
function fakeAnimation(iterations: number) {
  return { playbackRate: 1, playState: 'running', effect: { getTiming: () => ({ iterations }) } }
}
const loop = () => fakeAnimation(Infinity)
const oneShot = () => fakeAnimation(1)
type FakeAnimation = ReturnType<typeof fakeAnimation>

const moving = (animation: FakeAnimation) => animation.playbackRate !== 0

/** A page with a window that can go to the background and come back, and its running animations. */
function fakePage({ focused = true } = {}) {
  const window = new EventTarget()
  let hasFocus = focused
  const root = new Set<string>()
  let writes = 0
  const animations: FakeAnimation[] = []
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible' as DocumentVisibilityState,
    hasFocus: () => hasFocus,
    getAnimations: () => animations,
    documentElement: {
      toggleAttribute(name: string, force: boolean) {
        if (force && !root.has(name) && name === 'data-away') writes += 1
        if (force) root.add(name)
        else root.delete(name)
        return force
      },
    },
  })
  return {
    page: { document, window },
    get away() {
      return root.has('data-away')
    },
    get resting() {
      return root.has('data-resting')
    },
    /** How many times the page was marked away. */
    get writes() {
      return writes
    },
    /** An animation that starts on the page now, as a new face, a log line or a tooltip starts one. */
    start(animation: FakeAnimation) {
      animations.push(animation)
      document.dispatchEvent(new Event('animationstart'))
      return animation
    },
    blur() {
      hasFocus = false
      window.dispatchEvent(new Event('blur'))
    },
    focus() {
      hasFocus = true
      window.dispatchEvent(new Event('focus'))
    },
    hide() {
      document.visibilityState = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    },
    show() {
      document.visibilityState = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
    },
    /** The user moves the pointer over the window, clicks, scrolls it or presses a key in it. */
    use(type: 'pointermove' | 'pointerdown' | 'wheel' | 'keydown') {
      if (type === 'pointermove') pointerX += 1
      window.dispatchEvent(Object.assign(new Event(type), { screenX: pointerX, screenY: 40 }))
    },
    /** WebKit's own pointer move where the pointer already is, as it sends one after a scroll under a still pointer. */
    nudge() {
      window.dispatchEvent(Object.assign(new Event('pointermove'), { screenX: pointerX, screenY: 40 }))
    },
  }
}
let pointerX = 0

test('the page is away when hidden or a minute in the background, and back at once', () => {
  assert.equal(AWAY_AFTER_MS, 60_000)
  const fake = fakePage()
  const stop = watchAway(fake.page)
  assert.equal(fake.away, false, 'a page in front is here')

  fake.blur()
  mock.timers.tick(59_999)
  assert.equal(fake.away, false, 'in the background for less than a minute')
  mock.timers.tick(1)
  assert.equal(fake.away, true, 'a minute in the background')
  fake.focus()
  assert.equal(fake.away, false, 'focus brings it back at once')

  fake.hide()
  assert.equal(fake.away, true, 'hidden is away at once')
  fake.show()
  assert.equal(fake.away, false, 'showing again brings it back at once')

  fake.blur()
  mock.timers.tick(60_000)
  fake.hide()
  assert.equal(fake.away, true)
  fake.show()
  assert.equal(fake.away, false, 'shown again while still in the background, it is back at once')
  mock.timers.tick(59_999)
  assert.equal(fake.away, false, 'and its minute starts over')
  mock.timers.tick(1)
  assert.equal(fake.away, true)

  for (const type of ['pointermove', 'wheel', 'keydown'] as const) {
    fake.use(type)
    assert.equal(fake.away, false, `a ${type} over the background window brings it back at once`)
    mock.timers.tick(60_000)
    assert.equal(fake.away, true, 'and a quiet minute sends it away again')
  }

  fake.use('pointermove')
  mock.timers.tick(30_000)
  fake.use('wheel')
  mock.timers.tick(59_999)
  assert.equal(fake.away, false, 'the minute counts from the last movement')
  mock.timers.tick(1)
  assert.equal(fake.away, true)

  stop()
  assert.equal(fake.away, false, 'a stopped watcher takes its mark away')
})

test('a page that starts in the background is away a minute later, unless the user moves over it', () => {
  const fake = fakePage({ focused: false })
  const stop = watchAway(fake.page)
  mock.timers.tick(59_999)
  fake.use('pointermove')
  mock.timers.tick(59_999)
  assert.equal(fake.away, false)
  mock.timers.tick(1)
  assert.equal(fake.away, true)
  stop()
})

test('while away only endless loops hold still, one-shot animations run, and the held loops play again on return', () => {
  const fake = fakePage()
  const spinner = fake.start(loop())
  const fadeIn = fake.start(oneShot())
  const stop = watchAway(fake.page)

  fake.blur()
  mock.timers.tick(60_000)
  assert.equal(moving(spinner), false, 'a loop holds still')
  assert.equal(moving(fadeIn), true, 'a one-shot runs to its end')

  const newLoop = fake.start(loop())
  const newEntrance = fake.start(oneShot())
  assert.equal(moving(newLoop), false, 'a loop that starts while away holds still too')
  assert.equal(moving(newEntrance), true, 'an entrance that starts while away runs, so nothing stays blank')

  fake.focus()
  assert.deepEqual([spinner, fadeIn, newLoop, newEntrance].map(moving), [true, true, true, true], 'back, every held loop plays again')
  const later = fake.start(loop())
  assert.equal(moving(later), true, 'and a loop that starts once back is left alone')
  stop()
})

test('starting again, as a hot update does, stops the watcher before it and leaves nothing held', () => {
  const fake = fakePage()
  const spinner = fake.start(loop())
  startAway(fake.page)
  startAway(fake.page)
  fake.blur()
  mock.timers.tick(60_000)
  fake.focus()
  fake.blur()
  mock.timers.tick(60_000)
  assert.equal(fake.writes, 2, 'one watcher marks the page each time it goes away')
  assert.equal(moving(spinner), false)

  startAway(fake.page)
  assert.equal(moving(spinner), true, 'the copy a hot update replaces plays what it held')
  fake.focus()
})

test('a loop held by both the away page and the covered chat plays again only when both let go', () => {
  const spinner = loop()
  const scope = new EventTarget()
  const releaseAway = holdLoops(scope, () => [spinner])
  const releaseCovered = holdLoops(scope, () => [spinner])
  assert.equal(moving(spinner), false)

  releaseAway()
  assert.equal(moving(spinner), false, 'the chat is still covered')
  releaseCovered()
  assert.equal(moving(spinner), true)
  assert.equal(spinner.playbackRate, 1, 'at the speed it had')
})

test('a window in front that nobody touches rests its loops after thirty seconds, and any input brings them back at once', () => {
  assert.equal(REST_AFTER_MS, 30_000)
  const fake = fakePage()
  const spinner = fake.start(loop())
  const stop = watchAway(fake.page)

  mock.timers.tick(29_999)
  assert.equal(moving(spinner), true, 'touched under thirty seconds ago, it moves')
  assert.equal(fake.resting, false)
  mock.timers.tick(1)
  assert.equal(moving(spinner), false, 'thirty untouched seconds in front, its loops rest')
  assert.equal(fake.resting, true)
  assert.equal(fake.away, false, 'resting is not away, which would pause what runs once too')

  const fadeIn = fake.start(oneShot())
  assert.equal(moving(fadeIn), true, 'an entrance that starts while resting runs, so nothing stays blank')

  for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const) {
    fake.use(type)
    assert.equal(moving(spinner), true, `a ${type} brings its loops back at once`)
    assert.equal(fake.resting, false)
    mock.timers.tick(30_000)
    assert.equal(moving(spinner), false, 'and thirty quiet seconds rest them again')
  }

  fake.use('pointermove')
  mock.timers.tick(6_000)
  fake.use('keydown')
  mock.timers.tick(29_999)
  assert.equal(moving(spinner), true, 'the thirty seconds count from the last input')
  mock.timers.tick(1)
  assert.equal(moving(spinner), false)

  stop()
  assert.equal(moving(spinner), true, 'a stopped watcher lets its loops go')
  assert.equal(fake.resting, false, 'and takes its mark away')
})

test('a pointer move that goes nowhere, as WebKit sends after the content scrolls under a still pointer, does not wake a resting window', () => {
  const fake = fakePage()
  const spinner = fake.start(loop())
  const stop = watchAway(fake.page)
  fake.use('pointermove')
  mock.timers.tick(30_000)
  assert.equal(moving(spinner), false)

  fake.nudge()
  assert.equal(moving(spinner), false, 'the chat scrolling to a new line under the pointer is not the user')
  assert.equal(fake.resting, true)
  fake.use('pointermove')
  assert.equal(moving(spinner), true, 'the pointer moving is')

  mock.timers.tick(6_000)
  fake.nudge()
  mock.timers.tick(24_000)
  assert.equal(moving(spinner), false, 'and a move that goes nowhere does not keep it awake either')
  stop()
})

test('a loop that starts while the window rests plays briefly first, and one that starts away holds at once', () => {
  assert.equal(LATE_LOOP_MS, 400)
  const fake = fakePage()
  const stop = watchAway(fake.page)
  mock.timers.tick(30_000)

  const working = fake.start(loop())
  assert.equal(moving(working), true, 'an agent that starts working while nobody touches the window still shows it')
  mock.timers.tick(200)
  const asking = fake.start(loop())
  mock.timers.tick(199)
  assert.equal(moving(working), true)
  mock.timers.tick(1)
  assert.equal(moving(working), false, 'after LATE_LOOP_MS, it rests where it is')
  assert.equal(moving(asking), true, 'a loop that started later plays its own grace window')
  mock.timers.tick(200)
  assert.equal(moving(asking), false)

  const brief = fake.start(loop())
  fake.use('pointermove')
  assert.deepEqual([working, asking, brief].map(moving), [true, true, true], 'input brings every loop back')
  mock.timers.tick(LATE_LOOP_MS)
  assert.equal(moving(brief), true, 'and a loop woken before its grace window was up is not rested later')

  fake.blur()
  mock.timers.tick(60_000)
  assert.equal(fake.away, true)
  assert.deepEqual([working, asking, brief].map(moving), [false, false, false])
  const unseen = fake.start(loop())
  assert.equal(moving(unseen), false, 'away, nobody sees it, so it holds at once')

  fake.focus()
  assert.deepEqual([working, asking, brief, unseen].map(moving), [true, true, true, true])
  stop()
})

test('startAway ignores non-function values left in legacy globalThis.__hobkinAway', () => {
  const holder = globalThis as { __hobkinAway?: unknown; __hobkinAwayStop?: () => void }
  holder.__hobkinAway = true
  const fake = fakePage()
  assert.doesNotThrow(() => startAway(fake.page))
  holder.__hobkinAwayStop?.()
  holder.__hobkinAwayStop = undefined
  holder.__hobkinAway = undefined
})


test('editing the idle preference updates the live deadline without resetting quiet time or overriding away', () => {
  const fake = fakePage()
  const spinner = fake.start(loop())
  const stop = watchAway(fake.page)
  try {
    mock.timers.tick(15_000)
    useSettings.getState().setAnimationIdleSeconds(10)
    assert.equal(fake.resting, true, 'shortening past the elapsed quiet time rests immediately')
    assert.equal(moving(spinner), false)
    useSettings.getState().setAnimationIdleSeconds(40)
    assert.equal(fake.resting, false, 'extending past the elapsed quiet time resumes immediately')
    mock.timers.tick(24_999)
    assert.equal(fake.resting, false)
    mock.timers.tick(1)
    assert.equal(fake.resting, true, 'the new deadline still counts from the last input')

    useSettings.getState().setAnimationIdleSeconds(120)
    fake.blur()
    mock.timers.tick(59_999)
    assert.equal(fake.away, false)
    assert.equal(fake.resting, false)
    mock.timers.tick(1)
    assert.equal(fake.away, true, 'away takes precedence even when idle is longer than the background minute')
    useSettings.getState().setAnimationIdleSeconds(1)
    assert.equal(fake.away, true)
    fake.focus()
    fake.hide()
    assert.equal(fake.away, true, 'hiding still takes effect immediately')
  } finally {
    stop()
    useSettings.getState().setAnimationIdleSeconds(30)
  }
})
