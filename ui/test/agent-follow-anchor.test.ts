import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followEnd, UNFOLD, type FollowControl, type FollowStart } from '../src/features/agent-activity/follow.ts'
import { tellUnfold } from '../src/features/agent-activity/unfold.ts'

/** A ResizeObserver that calls back only for what it watches, when the test says a box changed size. */
class Sizes {
  static all: Sizes[] = []
  watched = new Set<object>()
  callback: () => void
  constructor(callback: () => void) {
    this.callback = callback
    Sizes.all.push(this)
  }
  observe(target: object) {
    this.watched.add(target)
  }
  disconnect() {
    this.watched.clear()
  }
}
const resized = (target: object) => Sizes.all.forEach((sizes) => sizes.watched.has(target) && sizes.callback())

type Row = { dataset: Record<string, string>; offsetTop: number }

/** A transcript: the element that scrolls, the list of steps inside it, and how far down it is. Its scrolls are recorded with how they were asked for. */
function transcript(height: number, client: number, start?: FollowStart, lastElementChild: Row | null = null) {
  const asked: string[] = []
  const box = Object.assign(new EventTarget(), {
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: height,
    clientHeight: client,
    scrollTo({ top = 0, behavior = 'auto' }: ScrollToOptions) {
      asked.push(behavior)
      box.scrollTop = Math.max(0, Math.min(top, box.scrollHeight - box.clientHeight))
    },
    scrollBy({ top = 0 }: ScrollToOptions) {
      box.scrollTo({ top: box.scrollTop + top })
    },
    getBoundingClientRect: () => ({ top: 0 }),
    closest: () => null,
  })
  const list = Object.assign(new EventTarget(), { lastElementChild, getBoundingClientRect: () => ({ top: 0 }) })
  const pins: boolean[] = []
  const follow: FollowControl = followEnd(box as unknown as HTMLElement, list as unknown as HTMLElement, {
    page: new EventTarget(),
    Observer: Sizes,
    onPinned: (pinned) => pins.push(pinned),
    ...(start ? { start } : {}),
  })
  const end = () => box.scrollHeight - box.clientHeight
  return { box, list, follow, pins, end, asked }
}

test('it opens at the newest step and follows the steps as they arrive', () => {
  const { box, list, follow, end } = transcript(2000, 600)
  assert.equal(box.scrollTop, end(), 'opened at the newest step')
  box.scrollHeight = 2300
  resized(list)
  assert.equal(box.scrollTop, end())
  assert.equal(follow.following, true)
  follow.dispose()
})

const writing = () => ({ dataset: { step: 'says', stepRun: 'run1', stepKey: 'message' }, offsetTop: 2000 })
const answer = (run = 'run1') => ({ dataset: { step: 'says', agentAnswerRun: run }, offsetTop: 2000 })

test('a long answer delivered at once follows the bottom just like a short one', () => {
  const { box, list, follow, end, asked } = transcript(2000, 600)
  list.lastElementChild = answer()
  box.scrollHeight = 3400
  asked.length = 0
  resized(list)
  assert.equal(box.scrollTop, end())
  assert.deepEqual(asked, ['auto'])
  assert.equal(follow.following, true)
  follow.dispose()
})

test('streaming past a screenful and swapping in the saved answer keep following the bottom', () => {
  const { box, list, follow, end } = transcript(2000, 600)
  list.lastElementChild = writing()
  box.scrollHeight = 2300
  resized(list)
  assert.equal(box.scrollTop, end())
  assert.equal(follow.following, true)
  box.scrollHeight = 2600
  resized(list)
  follow.onScroll()
  assert.equal(box.scrollTop, end())
  assert.equal(follow.following, true)
  box.scrollHeight = 3500
  resized(list)
  assert.equal(box.scrollTop, end())
  list.lastElementChild = { ...answer(), offsetTop: 2100 }
  box.scrollHeight += 100
  resized(list)
  assert.equal(box.scrollTop, end(), 'earlier steps changed height at completion')
  assert.equal(follow.following, true)
  follow.dispose()
})

test('reading up leaves live and saved text free to grow; Newest resumes for subsequent replies', () => {
  const { box, list, follow, end, asked, pins } = transcript(2000, 600)
  list.lastElementChild = writing()
  box.scrollHeight = 2300
  resized(list)
  box.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -120 }))
  box.scrollTop -= 120
  follow.onScroll()
  const reading = box.scrollTop
  asked.length = 0
  box.scrollHeight = 3100
  resized(list)
  list.lastElementChild = answer()
  box.scrollHeight += 100
  resized(list)
  assert.equal(box.scrollTop, reading)
  assert.deepEqual(asked, [])
  assert.equal(pins.at(-1), false)
  follow.jumpToLatest()
  assert.equal(box.scrollTop, end())
  assert.equal(pins.at(-1), true)
  list.lastElementChild = { ...answer('run2'), offsetTop: 3200 }
  box.scrollHeight = 4700
  resized(list)
  assert.equal(box.scrollTop, end())
  assert.equal(follow.following, true)
  follow.dispose()
})

test('a growing reply does not undo a drag before its scroll event arrives', () => {
  const { box, list, follow, asked } = transcript(2000, 600)
  box.dispatchEvent(new Event('pointerdown'))
  box.scrollTop = 1100
  asked.length = 0
  list.lastElementChild = writing()
  box.scrollHeight += 200
  resized(list)
  follow.onScroll()
  assert.equal(box.scrollTop, 1100)
  assert.deepEqual(asked, [])
  assert.equal(follow.following, false)
  follow.dispose()
})

test('history and tall tool output respect the current reading position', () => {
  const { box, list, follow, end } = transcript(3500, 600, undefined, answer())
  resized(list)
  assert.equal(box.scrollTop, end())
  list.lastElementChild = { dataset: { step: 'shell' }, offsetTop: 3500 }
  box.scrollHeight += 1400
  resized(list)
  assert.equal(box.scrollTop, end())
  follow.holdReading()
  box.scrollTop = 900
  follow.onScroll()
  list.lastElementChild = { ...answer('run2'), offsetTop: 4900 }
  box.scrollHeight += 1500
  resized(list)
  assert.equal(box.scrollTop, 900)
  follow.dispose()
})

test('when the transcript itself gets shorter, as the input below it grows, the newest step stays at the bottom', () => {
  const { box, follow, end } = transcript(2000, 600)
  box.clientHeight = 480
  resized(box)
  assert.equal(box.scrollTop, end(), 'still anchored at the newest step')
  follow.dispose()
})

test('reading up holds the view as steps arrive, and scrolling back down to the end follows again', () => {
  const { box, list, follow, pins, end } = transcript(2000, 600)
  box.scrollTop = end() - 300
  box.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -120 }))
  follow.onScroll()
  assert.equal(follow.following, false)
  assert.equal(pins.at(-1), false, 'the way back down is offered')
  const reading = box.scrollTop
  box.scrollHeight = 2400
  resized(list)
  assert.equal(box.scrollTop, reading, 'what the user reads does not move')
  box.scrollTop = end()
  follow.onScroll()
  assert.equal(follow.following, true)
  assert.equal(pins.at(-1), true)
  follow.dispose()
})

test('the newest button goes back to the end and follows from there', () => {
  const { box, list, follow, pins, end } = transcript(2000, 600)
  box.dispatchEvent(Object.assign(new Event('keydown'), { key: 'PageUp' }))
  box.scrollTop = 200
  follow.onScroll()
  assert.equal(follow.following, false)
  follow.jumpToLatest()
  assert.equal(box.scrollTop, end())
  assert.equal(pins.at(-1), true)
  box.scrollHeight = 2600
  resized(list)
  assert.equal(box.scrollTop, end())
  follow.dispose()
})

test('a box the user opens holds the view, which follows again only if the end is still in view', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { box, list, follow, end } = transcript(2000, 600)
  list.dispatchEvent(new CustomEvent(UNFOLD, { detail: { closing: false } }))
  box.scrollHeight = 2400
  resized(list)
  assert.notEqual(box.scrollTop, end(), 'the box opens where it is read')
  t.mock.timers.tick(400)
  assert.equal(follow.following, false, 'the end went out of view')
  follow.jumpToLatest()
  list.dispatchEvent(new CustomEvent(UNFOLD, { detail: { closing: false } }))
  t.mock.timers.tick(400)
  assert.equal(follow.following, true, 'a box that did not push the end away leaves the view following')
  follow.dispose()
})

test('the newest button lands on the end at once, and holds it there while what it lands on takes its size', () => {
  const { box, list, follow, asked, end } = transcript(9000, 600)
  box.dispatchEvent(Object.assign(new Event('keydown'), { key: 'PageUp' }))
  box.scrollTop = 300
  follow.onScroll()
  asked.length = 0

  follow.jumpToLatest()
  assert.equal(box.scrollTop, end(), 'it is at the end when the click returns, not somewhere on the way')
  // The steps it lands on are drawn only now, and are taller than they were guessed to be.
  box.scrollHeight = 9800
  resized(list)
  assert.equal(box.scrollTop, end(), 'still at the end')
  assert.equal(follow.following, true)

  // A step that arrives after is followed the same way: at once.
  box.scrollHeight = 9900
  resized(list)
  assert.equal(box.scrollTop, end())
  assert.deepEqual(asked, ['auto', 'auto', 'auto'])
  follow.dispose()
})

test('a press that was never let go does not make the newest button give up following', () => {
  const { box, follow, end } = transcript(4000, 600)
  box.dispatchEvent(Object.assign(new Event('keydown'), { key: 'PageUp' }))
  box.scrollTop = 300
  follow.onScroll()
  // The press on the button is inside the transcript, and its release never reached the page.
  box.dispatchEvent(new Event('pointerdown'))
  follow.jumpToLatest()
  // The end comes up as a row below folds away: no hand moved it.
  box.scrollHeight = 3900
  box.scrollTop = end()
  follow.onScroll()
  assert.equal(follow.following, true)
  follow.dispose()
})

test('a row the user opens tells the transcript as a box does, so the view holds where the row is read', () => {
  const { box, list, follow, end } = transcript(2000, 600)
  tellUnfold(list as unknown as HTMLElement, false)
  box.scrollHeight = 2400
  resized(list)
  assert.notEqual(box.scrollTop, end(), 'the row opens below itself, and the view stays on it')
  assert.equal(follow.following, false)
  follow.dispose()
})

test('a transcript left read up opens where it was, not following, and what grows below it does not move it', () => {
  const { box, list, follow, pins, end } = transcript(3000, 600, { following: false, top: 700 })
  assert.equal(box.scrollTop, 700, 'it opens where it was read')
  assert.equal(follow.following, false)
  assert.deepEqual(pins, [false], 'the way back down is offered at once')
  box.scrollHeight = 3400
  resized(list)
  resized(box)
  assert.equal(box.scrollTop, 700, 'a step that arrives does not take it to the end')
  // Scrolling down to the end follows again, as from any place the user reads.
  box.scrollTop = end()
  follow.onScroll()
  assert.equal(follow.following, true)
  follow.dispose()
})

test('a start that follows opens at the newest step, as a transcript with no start does', () => {
  const { box, list, follow, end } = transcript(3000, 600, { following: true, top: 120 })
  assert.equal(box.scrollTop, end())
  assert.equal(follow.following, true)
  box.scrollHeight = 3200
  resized(list)
  assert.equal(box.scrollTop, end())
  follow.dispose()
})

test('a transcript that follows goes back to the end at once when anything but the user moves it off, by a page or by a line', () => {
  const { box, follow, end } = transcript(3000, 600)
  // WebKit leaves the view here as rows are drawn in and out around it, and nothing changes size to tell of it.
  box.scrollTop = 900
  follow.onScroll()
  assert.equal(box.scrollTop, end())
  assert.equal(follow.following, true)
  // A line short of the end, within reach of it: the newest line would stay cut off above the input while the agent
  // thinks and nothing grows to bring it back.
  box.scrollTop = end() - 24
  follow.onScroll()
  assert.equal(box.scrollTop, end())
  assert.equal(follow.following, true)

  // The user's own scroll up still reads up.
  box.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -120 }))
  box.scrollTop = 900
  follow.onScroll()
  assert.equal(box.scrollTop, 900)
  assert.equal(follow.following, false)
  follow.dispose()
})

test('a step the keyboard moved onto stays in view while the transcript follows', () => {
  const { box, list, follow } = transcript(3000, 600)
  const step = { closest: (selector: string) => (selector === '[data-step]' ? step : null) }
  Object.assign(list, { ownerDocument: { activeElement: step }, contains: (node: unknown) => node === step })
  // The newest step, taken from the talk box, is brought into view.
  box.scrollTop = 2100
  follow.onScroll()
  assert.equal(box.scrollTop, 2100)
  assert.equal(follow.following, true)
  follow.dispose()
})

test('even just above the end, Newest stays visible and the reader stays put through resize and new messages', () => {
  const { box, list, follow, pins, end, asked } = transcript(3000, 600)
  // A nudge up, less than a line: the following stops, and the newest line is still in view.
  box.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -10 }))
  box.scrollTop = end() - 10
  follow.onScroll()
  assert.equal(follow.following, false)
  // The thinking line comes over the input and the agents under it gain a row: the transcript's box is 80 px shorter.
  const reading = box.scrollTop
  asked.length = 0
  box.clientHeight = 520
  resized(box)
  box.scrollHeight = 3200
  resized(list)
  assert.equal(follow.following, false)
  assert.equal(pins.at(-1), false)
  assert.equal(box.scrollTop, reading)
  assert.deepEqual(asked, [])
  follow.dispose()
})

test('settling a row cannot override a manual scroll before or after it was opened', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { box, list, follow } = transcript(2000, 600)
  const toggle = () => list.dispatchEvent(new CustomEvent(UNFOLD, { detail: { closing: false } }))
  toggle()
  box.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -10 }))
  box.scrollTop = 1390
  follow.onScroll()
  t.mock.timers.tick(400)
  assert.equal(follow.following, false)
  toggle()
  t.mock.timers.tick(400)
  assert.equal(follow.following, false)
  assert.equal(box.scrollTop, 1390)
  follow.dispose()
})

test('a box the user opens holds the view while what is around the input changes height', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { box, list, follow, end } = transcript(2000, 600)
  list.dispatchEvent(new CustomEvent(UNFOLD, { detail: { closing: false } }))
  box.scrollHeight = 2400
  resized(list)
  const reading = box.scrollTop
  box.clientHeight = 520
  resized(box)
  assert.equal(box.scrollTop, reading, 'the box stays where it was opened')
  t.mock.timers.tick(400)
  assert.equal(follow.following, false)
  assert.notEqual(box.scrollTop, end())
  follow.dispose()
})

test('back down from the steps to the input, with the view at the end, the transcript follows again', () => {
  const { box, list, follow, end } = transcript(3000, 600)
  // Up walks onto the step above, which was in view: nothing scrolls, and the view no longer follows.
  box.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowUp' }))
  assert.equal(follow.following, false)
  // Down walks back to the newest step and on into the input.
  box.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowDown' }))
  assert.equal(follow.following, true)
  box.scrollHeight = 3300
  resized(list)
  assert.equal(box.scrollTop, end(), 'the steps that come next are followed')

  // Far from the end, a key that reads down is reading, and follows only once the view gets there.
  box.dispatchEvent(Object.assign(new Event('keydown'), { key: 'PageUp' }))
  box.scrollTop = 1000
  follow.onScroll()
  box.dispatchEvent(Object.assign(new Event('keydown'), { key: 'PageDown' }))
  assert.equal(follow.following, false)
  follow.dispose()
})

test('a box that settles with the end still in reach follows again all the way to the end, not a line short of it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { box, list, follow, end } = transcript(2000, 600)
  // A box by the newest step opens by a line: the view holds on it, and the newest line goes under the input.
  list.dispatchEvent(new CustomEvent(UNFOLD, { detail: { closing: false } }))
  box.scrollHeight = 2030
  resized(list)
  assert.equal(box.scrollTop, 1400, 'it opens where it is read')
  // Once it settles, it follows again, and the newest line is back in view without waiting for the next step.
  t.mock.timers.tick(400)
  assert.equal(follow.following, true)
  assert.equal(box.scrollTop, end())
  follow.dispose()
})
