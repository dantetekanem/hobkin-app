import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followAfter, goesToEnd, START, type FollowEvent } from '../src/features/chat/follow.ts'

/** The actions of _specs/tla/ChatFollow.tla. */
type Action = 'ReadUp' | 'ReadDown' | 'KeyDown' | 'Jump' | 'Unfold' | 'Settle' | 'Grow' | 'Resize' | 'Drift' | 'Press' | 'Release'

/** An event, the model action it is, and the choice the model leaves open: whether the end was reached, in reach, or rejoined. */
interface Step {
  event: FollowEvent
  action: Action
  reached?: boolean
  rejoins?: boolean
}

const scroll = (top: number, scrollHeight: number, clientHeight = 600): FollowEvent => ({ type: 'scroll', top, scrollHeight, clientHeight })
const resize = (top: number, scrollHeight: number, clientHeight: number, grew: boolean): FollowEvent => ({ type: 'resize', top, scrollHeight, clientHeight, grew })

// Where the window moves the view itself (a jump, a step that follows), the scroll it makes comes next, as it does live.
const trace: Step[] = [
  { event: { type: 'unfold' }, action: 'Unfold' },
  { event: resize(1400, 2000, 560, false), action: 'Resize', rejoins: false },
  { event: { type: 'settle', top: 100, scrollHeight: 800, clientHeight: 600 }, action: 'Settle', reached: false },
  { event: scroll(90, 790), action: 'Drift' },
  { event: { type: 'jump' }, action: 'Jump' },
  { event: scroll(1400, 2000), action: 'ReadDown', reached: true },
  { event: scroll(1376, 2000), action: 'Drift' },
  { event: scroll(1400, 2000), action: 'ReadDown', reached: true },
  { event: resize(1400, 2100, 600, true), action: 'Grow' },
  { event: scroll(1500, 2100), action: 'ReadDown', reached: true },
  { event: { type: 'wheel', deltaY: -10, top: 1500 }, action: 'ReadUp' },
  { event: scroll(1490, 2100), action: 'ReadUp' },
  { event: resize(1490, 2100, 560, false), action: 'Resize', rejoins: true },
  { event: scroll(1540, 2100, 560), action: 'ReadDown', reached: true },
  { event: { type: 'press' }, action: 'Press' },
  { event: scroll(1200, 2100, 560), action: 'ReadUp' },
  { event: { type: 'release' }, action: 'Release' },
  { event: resize(1200, 2100, 600, false), action: 'Resize', rejoins: false },
  { event: scroll(1452, 2100), action: 'ReadDown', reached: true },
  { event: { type: 'key', key: 'PageUp' }, action: 'ReadUp' },
  { event: { type: 'key', key: 'ArrowDown' }, action: 'KeyDown' },
  { event: { type: 'unfold' }, action: 'Unfold' },
  { event: { type: 'settle', top: 1470, scrollHeight: 2100, clientHeight: 600 }, action: 'Settle', reached: true },
]

/** What the model says `following` is after each step, from the action and the model's own `following` and `pressed`. */
function expectations(): boolean[] {
  let following = true
  let pressed = false
  return trace.map(({ action, reached, rejoins }) => {
    if (action === 'ReadUp' || action === 'Unfold') following = false
    else if (action === 'Jump' || action === 'KeyDown') following = true
    else if (action === 'ReadDown') following ||= reached!
    else if (action === 'Settle') following = reached!
    else if (action === 'Resize') following ||= rejoins!
    else if (action === 'Drift') following &&= !pressed
    if (action === 'Press') pressed = true
    if (action === 'Release' || action === 'Jump') pressed = false
    return following
  })
}

function compare(incompatible = false) {
  const expected = expectations()
  let actual = START
  for (const [index, step] of trace.entries()) {
    actual = followAfter(actual, step.event)
    assert.equal(actual.following, incompatible && index === 0 ? !expected[index] : expected[index], `${index}: ${step.action}`)
    // The model's Drift and Settle leave a view that follows at the end: the hook takes it there (goesToEnd).
    const { event } = step
    if ((step.action === 'Drift' || step.action === 'Settle') && actual.following && (event.type === 'scroll' || event.type === 'settle')) {
      const end = event.scrollHeight - event.clientHeight
      assert.equal(goesToEnd(actual, { top: event.top, end }), event.top < end - 1, `${index}: ${step.action} ends at the end`)
    }
  }
}

test('classified chat follow trace agrees with ChatFollow', () => compare())
test('chat follow trace rejects an incompatible hold transition', () => {
  assert.throws(() => compare(true), { name: 'AssertionError' })
})
