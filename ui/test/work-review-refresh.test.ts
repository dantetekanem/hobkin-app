import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import type { ReviewList } from '#shared/review/status.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useReviewOrder } from '../src/features/work/review-order.ts'
import { useReviewList } from '../src/features/work/use-review-list.ts'
import { mountView, readViews } from './view-draws.ts'

// Only the pop-up menu needs a browser document. Mount the actual toolbar, projects and cards.
readViews({ 'features/work/ReviewRowMenu.tsx': { ReviewRowMenu: () => null } })
const { AiReviews } = await import('../src/features/work/AiReviews.tsx')

const title = 'Keep the review card on screen'
const list: ReviewList = { reviews: [{ id: 'change:shop:test', project: 'shop', kind: 'change', title, head: 'abc123', state: 'ready', phase: null, error: null, updatedAt: '2026-11-12T12:00:00Z' }] }

test('Ready for Review keeps its controls and last rows during reads, errors and retries, but not across hosts', async (t) => {
  let resolve!: (list: ReviewList) => void
  let reject!: (error: Error) => void
  let reads = 0
  t.mock.method(HostConnection.prototype, 'command', (name: string) => {
    assert.equal(name, 'review.list')
    reads++
    return new Promise<ReviewList>((yes, no) => { resolve = yes; reject = no })
  })
  const previousOrder = useReviewOrder.getState().order
  const { home, link, snapshotReady, owner, epoch } = hostStore.getState()
  t.after(() => {
    useReviewOrder.getState().choose(previousOrder)
    hostStore.setState({ home, link, snapshotReady, owner, epoch })
  })
  hostStore.setState({ home: '/test/work', link: 'open', snapshotReady: true, owner: { state: 'live', limits: { images: 4, imageBytes: 1 } } })
  let refresh = () => {}
  const mount = () => mountView(() => {
    const reviews = useReviewList(true, { keepLast: true })
    refresh = reviews.refresh
    return createElement(AiReviews, { live: true, reviews, priorityOf: () => null })
  })

  const first = await mount()
  try {
    assert.match(first.container.textContent, /Oldest.*Reading reviews/)
    const controls = first.container.firstChild!.firstChild!.firstChild!
    const oldest = controls.childNodes.find((node) => node.attributes['data-order'] === 'oldest')!
    await first.change(() => oldest.click())
    assert.equal(useReviewOrder.getState().order, 'oldest')
    await first.change(() => resolve(list))
    assert.ok(first.container.textContent.includes(title))
  } finally {
    await first.unmount()
  }

  const back = await mount()
  try {
    assert.match(back.container.textContent, /Updating reviews/)
    assert.ok(back.container.textContent.includes(title))
    await back.change(() => reject(new Error('Offline')))
    assert.match(back.container.textContent, /Offline/)
    assert.ok(back.container.textContent.includes(title))
    await back.change(refresh)
    assert.match(back.container.textContent, /Updating reviews/)
    assert.ok(back.container.textContent.includes(title))
    await back.change(() => resolve({ reviews: [] }))
    assert.match(back.container.textContent, /No review yet/)
    assert.ok(!back.container.textContent.includes(title))
    await back.change(refresh)
    const beforeDisconnect = reads
    const late = resolve
    await back.change(() => hostStore.setState({ link: 'lost' }))
    assert.match(back.container.textContent, /Disconnected from hobkin/)
    await back.change(refresh)
    assert.equal(reads, beforeDisconnect, 'a toolbar refresh does not send to a lost connection')
    await back.change(() => hostStore.setState({ link: 'open', snapshotReady: false }))
    assert.equal(reads, beforeDisconnect, 'hello alone is not a ready snapshot')
    await back.change(() => hostStore.setState({ snapshotReady: true, epoch: epoch + 1 }))
    assert.equal(reads, beforeDisconnect + 1, 'the replacement epoch starts a read without waiting for the old one')
    assert.match(back.container.textContent, /Reading reviews/)
    assert.doesNotMatch(back.container.textContent, /No review yet/)
    await back.change(() => late(list))
    assert.doesNotMatch(back.container.textContent, new RegExp(title))
    await back.change(() => resolve(list))
    assert.ok(back.container.textContent.includes(title))
    await back.change(() => hostStore.setState({ home: '/test/other' }))
    assert.match(back.container.textContent, /Reading reviews/)
    assert.ok(!back.container.textContent.includes(title))
    await back.change(() => resolve({ reviews: [] }))
  } finally {
    await back.unmount()
  }
})
