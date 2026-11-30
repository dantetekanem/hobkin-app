import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followEnd } from '../src/features/agent-activity/follow.ts'

class ScrollBox extends EventTarget {
  scrollTop = 0
  scrollLeft = 0
  scrollHeight = 1000
  clientHeight = 100
  closest() { return null }
  scrollTo({ top = 0 }: ScrollToOptions) { this.scrollTop = top }
}

test('a passive transcript preserves reading position through layout and resumes on request', () => {
  const box = new ScrollBox()
  const list = new EventTarget()
  let layout = () => {}
  const follow = followEnd(box as unknown as HTMLElement, list as unknown as HTMLElement, {
    page: new EventTarget(), onPinned: () => {},
    Observer: class { constructor(cb: () => void) { layout = cb } observe() {} disconnect() {} },
  })
  try {
    assert.equal(follow.following, true)
    assert.equal(box.scrollTop, 900)
    const read = Object.assign(new Event('keydown'), { key: 'PageUp' })
    box.dispatchEvent(read)
    box.scrollTop = 400
    assert.equal(follow.following, false)
    box.scrollHeight = 1300
    layout()
    assert.equal(box.scrollTop, 400)
    assert.equal(follow.following, false)
    assert.throws(() => assert.equal(follow.following, true), assert.AssertionError)
    follow.jumpToLatest()
    assert.equal(follow.following, true)
    assert.equal(box.scrollTop, 1200)
  } finally { follow.dispose() }
})
