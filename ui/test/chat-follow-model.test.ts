import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followAfter, START, type FollowEvent } from '../src/features/chat/follow.ts'

const trace: { event: FollowEvent; action: 'Hold' | 'Resume' | 'Layout' | 'Settle'; atEnd?: boolean }[] = [
  { event: { type: 'unfold' }, action: 'Hold' },
  { event: { type: 'settle', top: 100, scrollHeight: 800, clientHeight: 600 }, action: 'Settle', atEnd: false },
  { event: { type: 'scroll', top: 90, scrollHeight: 790, clientHeight: 600 }, action: 'Layout' },
  { event: { type: 'jump' }, action: 'Resume' },
  { event: { type: 'key', key: 'PageUp' }, action: 'Hold' },
  { event: { type: 'settle', top: 100, scrollHeight: 700, clientHeight: 600 }, action: 'Settle', atEnd: true },
]

function compare(incompatible = false) {
  let actual = START
  let expected = true
  for (const [index, step] of trace.entries()) {
    actual = followAfter(actual, step.event)
    if (step.action === 'Hold') expected = false
    if (step.action === 'Resume') expected = true
    if (step.action === 'Settle') expected = step.atEnd!
    assert.equal(actual.following, incompatible && index === 0 ? !expected : expected, step.action)
  }
}

test('classified chat follow trace agrees with ChatFollow', () => compare())
test('chat follow trace rejects an incompatible hold transition', () => {
  assert.throws(() => compare(true), { name: 'AssertionError' })
})
