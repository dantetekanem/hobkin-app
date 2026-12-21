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

test('Change Review keeps its controls and last rows during reads, errors and retries, but not across hosts', async (t) => {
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

  const menu = await mountView(() => {
    const { list } = useReviewList(true, { fast: false })
    return createElement('p', null, list?.reviews.length)
  })
  await menu.change(() => resolve(list))
  const beforeEntry = reads
  const back = await mount()
  try {
    assert.equal(reads, beforeEntry + 1, 'one catch-up despite the mounted badge')
    assert.match(back.container.textContent, /Updating reviews/)
    assert.ok(back.container.textContent.includes(title))
    await back.change(() => reject(new Error('Offline')))
    assert.match(back.container.textContent, /Offline/)
    assert.ok(back.container.textContent.includes(title))
    await back.change(refresh)
    assert.equal(reads, beforeEntry + 2, 'one read for explicit retry')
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
    await menu.unmount()
  }
})

test('Change Review and its badge share one read across projects with no Work snapshot', async (t) => {
  const { ChangeReviewScreen, useReviewCount } = await import('../src/features/work/ChangeReviewScreen.tsx')
  const { useProjectChoice } = await import('../src/features/work/project-choice.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const saved = hostStore.getState(), view = useView.getState(), project = useProjectChoice.getState().slug
  const frame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 0 })
  t.after(() => {
    if (frame) Object.defineProperty(globalThis, 'requestAnimationFrame', frame)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    useView.setState(view, true)
    useProjectChoice.getState().choose(project)
    hostStore.setState(saved, true)
  })
  const ids = ['pr:acme/api/1', 'pr:forge:acme/api/1']
  const reviews = [...list.reviews, ...ids.map(id => ({ ...list.reviews[0]!, id, kind: 'pull' as const, title: id, project: 'acme/api' }))]
  const requested = [1, 2].map(number => ({ repo: 'acme/api', number, title: `Request ${number}`, url: `https://github.com/acme/api/pull/${number}`, labels: [], updatedAt: '2026-12-18T00:00:00Z', draft: false, author: 'other', review: 'waiting', checks: 'none' }))
  const started: unknown[] = []
  let reads = 0
  t.mock.method(HostConnection.prototype, 'command', async (name: string, args: unknown) => {
    if (name === 'review.prepare') { started.push(args); return {} }
    if (name === 'review.people') return null
    assert.equal(name, 'review.list')
    reads++
    return { reviews, requested }
  })
  hostStore.setState({ home: '/test/no-work', link: 'open', snapshotReady: true, work: null, owner: { state: 'live', limits: { images: 4, imageBytes: 1 } } })
  useView.getState().openMenuScreen('reviews')
  useProjectChoice.getState().choose('other')
  const mounted = await mountView(() => createElement('section', null, createElement('output', null, useReviewCount()), createElement(ChangeReviewScreen)), true)
  try {
    const page = mounted.container
    assert.equal(page.querySelector('h1')?.textContent, 'Change Review')
    assert.equal(page.querySelector('output')?.textContent, '4')
    assert.equal(page.querySelectorAll('[data-review-id]').length, 4)
    assert.equal(reads, 1)
    assert.doesNotMatch(page.textContent, /Request 1/)
    assert.match(page.textContent, /Request 2/)
    assert.match(page.textContent, /Your review was requested/)
    assert.match(page.textContent, /forge · acme\/api #1/)
    assert.deepEqual(started, [])
    const start = page.querySelectorAll('button').find(button => button.textContent.includes('Start review'))
    assert.ok(start)
    await mounted.change(() => start.click())
    assert.deepEqual(started, [{ id: 'pr:acme/api/2' }])
    assert.equal(reads, 2, 'one shared re-read after Start review')
    await mounted.change(() => page.querySelector('[data-review-id="pr:forge:acme/api/1"]')!.click())
    assert.equal(useView.getState().openReview, ids[1])
    await mounted.change(() => useView.getState().closeReview(false))
    assert.equal(useView.getState().screen, 'reviews')
    assert.equal(useProjectChoice.getState().slug, 'other')
  } finally {
    await mounted.unmount()
  }
})
