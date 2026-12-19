import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followAfter, goesToEnd, SLACK, START, type Follow, type FollowEvent } from '../src/features/chat/follow.ts'

/** The conversation's box is 600 high. */
const CLIENT = 600

/** A scroll to `top` in content `height` high: whatever moved it, the user or the layout. `keyboard`: focus moved onto a control in it. */
const scrolled = (top: number, height: number, keyboard = false): FollowEvent => ({ type: 'scroll', top, scrollHeight: height, clientHeight: CLIENT, keyboard })

/** The conversation's box, or the content, changed size: the view is at `top` in content `height` high, in a box `client` high. */
const resized = (top: number, height: number, { client = CLIENT } = {}): FollowEvent => ({ type: 'resize', top, scrollHeight: height, clientHeight: client })

const run = (events: FollowEvent[], from: Follow = START) => events.reduce(followAfter, from)

/** Following, resting at the end of content 2000 high. */
const restingAtEnd = run([scrolled(2000 - CLIENT, 2000)])
/** Nudged up by less than a line: no longer following, still within reach of the end. */
const nudged = run([{ type: 'wheel', deltaY: -10, top: 1400 }, scrolled(1390, 2000)], restingAtEnd)
/** Read up past reach of the end. */
const readUp = run([{ type: 'wheel', deltaY: -100, top: 1400 }, scrolled(1200, 2000)], restingAtEnd)

test('the view starts following', () => {
  assert.equal(START.following, true)
  assert.equal(restingAtEnd.following, true)
})

test('content that shrinks, or a glide that settles, never stops the following', () => {
  // A reply replaced by its stored copy, a waiting line gone: the browser pulls the view up to the new end.
  assert.equal(run([scrolled(1340, 1940)], restingAtEnd).following, true)
  // While a glide draws the list below its place, the content looks longer than it is, far past the slack.
  assert.equal(run([scrolled(1399, 2000 + SLACK + 100)], restingAtEnd).following, true)
})

test('a wheel or trackpad moving up stops the following', () => {
  const read = run([{ type: 'wheel', deltaY: -4, top: 1400 }, scrolled(1396, 2000)], restingAtEnd)
  assert.equal(read.following, false)
  // Still close to the end, but moving up: the user is reading, not back at the end.
  assert.equal(run([scrolled(1390, 2000)], read).following, false)
})

test('a wheel moving down, or moving up with nothing above, leaves the view following', () => {
  assert.equal(run([{ type: 'wheel', deltaY: 12, top: 1400 }], restingAtEnd).following, true)
  assert.equal(run([{ type: 'wheel', deltaY: -12, top: 0 }]).following, true)
})

test('keys that read up stop the following, and other keys do not', () => {
  for (const key of ['ArrowUp', 'PageUp', 'Home']) assert.equal(run([{ type: 'key', key }], restingAtEnd).following, false, key)
  assert.equal(run([{ type: 'key', key: ' ', shiftKey: true }], restingAtEnd).following, false)
  for (const key of ['ArrowDown', 'PageDown', 'End', ' ', 'a']) assert.equal(run([{ type: 'key', key }], restingAtEnd).following, true, key)
})

test('a drag up on the conversation or its scroll bar stops the following, and only while pressed', () => {
  assert.equal(run([{ type: 'press' }, scrolled(1200, 2000)], restingAtEnd).following, false)
  assert.equal(run([{ type: 'press' }, { type: 'release' }, scrolled(1200, 2000)], restingAtEnd).following, true)
})

test('scrolling back down to the end follows again', () => {
  const read = run([{ type: 'wheel', deltaY: -100, top: 1400 }, scrolled(900, 2000)], restingAtEnd)
  assert.equal(run([scrolled(1200, 2000)], read).following, false)
  assert.equal(run([scrolled(1200, 2000), scrolled(2000 - CLIENT - SLACK, 2000)], read).following, true)
})

test('asking for the newest message follows again and ends any drag', () => {
  const read = run([{ type: 'press' }, scrolled(900, 2000)], restingAtEnd)
  const back = run([{ type: 'jump' }], read)
  assert.deepEqual([back.following, back.pressed], [true, false])
  // The jump's own scroll down to the end keeps it, and layout after it does not stop it.
  assert.equal(run([scrolled(1400, 2000), scrolled(1380, 1980)], back).following, true)
})

test('a row opened in place holds the view where the user reads it, and follows again only once the end is back in view', () => {
  const held = run([{ type: 'unfold' }], restingAtEnd)
  assert.equal(held.following, false)
  // Opened at the end: what it opened to runs past the view, so the view stays on the row.
  assert.equal(run([{ type: 'settle', top: 1400, scrollHeight: 2300, clientHeight: CLIENT }], held).following, false)
  // Closed again, or opened higher up with the end still in view: it follows again.
  assert.equal(run([{ type: 'settle', top: 1400, scrollHeight: 2000, clientHeight: CLIENT }], held).following, true)
})

test('a settling row never takes over from a reader', () => {
  const settle: FollowEvent = { type: 'settle', top: 1390, scrollHeight: 2000, clientHeight: CLIENT }
  assert.equal(run([{ type: 'unfold' }, settle], nudged).following, false)
  assert.equal(run([{ type: 'unfold' }, { type: 'wheel', deltaY: -10, top: 1400 }, settle], restingAtEnd).following, false)
})

test('a nudge up stays unpinned through layout changes and new messages', () => {
  assert.equal(nudged.following, false)
  // The input grows by a line, or the line over it comes: the conversation's box is 40 px shorter.
  assert.equal(run([resized(1390, 2000, { client: 560 })], nudged).following, false)
  // Content above it shrank, as a reply replaced by its stored copy.
  assert.equal(run([resized(1340, 1950)], nudged).following, false)
  // A new message below it leaves it where it is.
  assert.equal(run([resized(1390, 2100)], nudged).following, false)
  // Read up past reach of the end, the box changing leaves it where it is.
  assert.equal(run([resized(1200, 2000, { client: 560 })], readUp).following, false)
  // A row the user opened holds it, and so does a press.
  assert.equal(run([{ type: 'unfold' }, resized(1400, 2000, { client: 560 })], restingAtEnd).following, false)
  assert.equal(run([{ type: 'press' }, resized(1390, 2000, { client: 560 })], nudged).following, false)
})

test('a key that reads down at the end follows again, and away from it reads down', () => {
  for (const key of ['ArrowDown', 'PageDown', 'End', ' ']) assert.equal(run([{ type: 'key', key }], nudged).following, true, key)
  assert.equal(run([{ type: 'key', key: ' ', shiftKey: true }], nudged).following, false, 'Shift+Space reads up')
  assert.equal(run([{ type: 'key', key: 'PageDown' }], readUp).following, false)
})

test('a following view left above its end by anything but the user goes back to it, and only then', () => {
  const end = 2000 - CLIENT
  // Layout, or the browser itself, moved it up a line: it still follows, and goes back to the end.
  const moved = run([scrolled(end - 24, 2000)], restingAtEnd)
  assert.equal(moved.following, true)
  assert.equal(goesToEnd(moved, { top: end - 24, end }), true)
  assert.equal(goesToEnd(restingAtEnd, { top: end, end }), false, 'at the end already')
  // A message rising into place is drawn below its place, and the view may rest past the end a moment: it is not pulled up.
  assert.equal(goesToEnd(restingAtEnd, { top: end + 26, end }), false)
  // While a press is down the scroll is the user's drag, and a view read up stays where the user put it.
  assert.equal(goesToEnd(run([{ type: 'press' }], restingAtEnd), { top: end - 24, end }), false)
  assert.equal(goesToEnd(readUp, { top: 1200, end }), false)
  // A row that settles within reach of the end follows again from the end, not a line short of it.
  const settled = run([{ type: 'unfold' }, { type: 'settle', top: end - 20, scrollHeight: 2000, clientHeight: CLIENT }], restingAtEnd)
  assert.equal(settled.following, true)
  assert.equal(goesToEnd(settled, { top: end - 20, end }), true)
})

test('the keyboard moving onto a message above reads up, so the view stays on it', () => {
  const tabbed = run([scrolled(1100, 2000, true)], restingAtEnd)
  assert.equal(tabbed.following, false)
  assert.equal(goesToEnd(tabbed, { top: 1100, end: 2000 - CLIENT }), false)
})
