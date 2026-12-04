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
  t.mock.method(HostConnection.prototype, 'command', (name: string) => {
    assert.equal(name, 'review.list')
    return new Promise<ReviewList>((yes, no) => { resolve = yes; reject = no })
  })
  const previousOrder = useReviewOrder.getState().order
  const previousHome = hostStore.getState().home
  t.after(() => {
    useReviewOrder.getState().choose(previousOrder)
    hostStore.setState({ home: previousHome })
  })
  hostStore.setState({ home: '/test/work' })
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
    await back.change(() => hostStore.setState({ home: '/test/other' }))
    assert.match(back.container.textContent, /Reading reviews/)
    assert.doesNotMatch(back.container.textContent, /No review yet/)
  } finally {
    await back.unmount()
  }
})
