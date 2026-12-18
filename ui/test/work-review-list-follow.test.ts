import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewList } from '#shared/review/status.ts'
import { createReviewListSource } from '../src/features/work/review-list-follow.ts'
import { reviewStarted } from '../src/features/work/review-started.ts'

const EMPTY: ReviewList = { reviews: [] }
const ACTIVE: ReviewList = { reviews: [{ id: 'change:shop:test', kind: 'change', project: 'shop', title: 'Test', head: 'abc', state: 'preparing', phase: 'reading', error: null, updatedAt: '2026-11-12T12:00:00Z' }] }
const answered = () => new Promise((resolve) => setImmediate(resolve))

function host(startOwner: string | null = 'a', random = 0) {
  let owner = startOwner
  let changed: (() => void) | undefined
  const calls: { resolve: (list: ReviewList) => void; reject: (error: Error) => void }[] = []
  const follow = createReviewListSource({
    run: () => new Promise<ReviewList>((resolve, reject) => { calls.push({ resolve, reject }) }),
    readableOwner: () => owner,
    watch: (update) => {
      changed = update
      return () => { changed = undefined }
    },
    random: () => random,
  })
  return {
    calls,
    show: (value: string | null) => { owner = value; changed?.() },
    watch: (key = 'a', fast = true) => {
      const shown: (ReviewList | string)[] = []
      return { shown, ...follow({ owner: key, fast, onList: (list) => shown.push(list), onError: (error) => shown.push(error) }) }
    },
  }
}

test('two followers share the first ask and a burst of invalidations becomes exactly one trailing ask', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const source = host()
  const first = source.watch()
  const second = source.watch()
  t.after(() => { first.stop(); second.stop() })
  assert.equal(source.calls.length, 1)
  reviewStarted('change:shop:test')
  first.askNow()
  second.askNow()
  assert.equal(source.calls.length, 1, 'invalidations never overlap a flight')
  source.calls[0]!.reject(new Error('obsolete answer'))
  await answered()
  assert.equal(source.calls.length, 2)
  assert.deepEqual(first.shown, [])
  assert.deepEqual(second.shown, [])
  source.calls[1]!.resolve(ACTIVE)
  await answered()
  assert.deepEqual(first.shown, [ACTIVE])
  assert.deepEqual(second.shown, [ACTIVE])
  first.stop()
  t.mock.timers.tick(1_000)
  assert.equal(source.calls.length, 3, 'only the remaining follower needs another ask')
  source.calls[2]!.resolve(EMPTY)
  await answered()
  assert.deepEqual(first.shown, [ACTIVE])
  assert.deepEqual(second.shown, [ACTIVE, EMPTY])
})

test('a hidden or disconnected owner consumes no timers, invalidations, or stale answers and catches up when readable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const source = host(null)
  const view = source.watch()
  t.after(view.stop)
  reviewStarted('change:shop:test')
  assert.equal(source.calls.length, 0)
  source.show('a')
  assert.equal(source.calls.length, 1)
  source.show(null)
  source.calls[0]!.resolve(ACTIVE)
  await answered()
  t.mock.timers.tick(30_000)
  assert.equal(source.calls.length, 1)
  assert.deepEqual(view.shown, [])
  source.show('a')
  assert.equal(source.calls.length, 2)
  source.calls[1]!.resolve(ACTIVE)
  await answered()
  source.show(null)
  t.mock.timers.tick(30_000)
  assert.equal(source.calls.length, 2, 'hiding cancels a scheduled progress read')
})

test('a quick remount waits for the abandoned flight; a new owner does not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const source = host()
  const gone = source.watch()
  gone.stop()
  const back = source.watch()
  t.after(back.stop)
  assert.equal(source.calls.length, 1)
  source.calls[0]!.resolve(ACTIVE)
  await answered()
  assert.deepEqual(back.shown, [])
  assert.equal(source.calls.length, 2)
  source.show('b')
  const other = source.watch('b')
  t.after(other.stop)
  assert.equal(source.calls.length, 3)
  source.calls[1]!.resolve(ACTIVE)
  source.calls[2]!.resolve(EMPTY)
  await answered()
  assert.deepEqual(gone.shown, [])
  assert.deepEqual(back.shown, [])
  assert.deepEqual(other.shown, [EMPTY])
})

test('idle safety asks have varied bounded delays and only visible progress followers need the fast pace', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const early = host('a', 0)
  const late = host('a', 0.9999)
  const first = early.watch('a', false)
  const second = late.watch()
  t.after(() => { first.stop(); second.stop() })
  early.calls[0]!.resolve(ACTIVE)
  late.calls[0]!.resolve(EMPTY)
  await answered()
  t.mock.timers.tick(9_999)
  assert.equal(early.calls.length, 1, 'badges on another Work tab do not need one-second progress')
  assert.equal(late.calls.length, 1)
  t.mock.timers.tick(1)
  assert.equal(early.calls.length, 2, 'minimum idle delay is ten seconds')
  assert.equal(late.calls.length, 1, 'idle checks are not synchronized')
  t.mock.timers.tick(5_000)
  assert.equal(late.calls.length, 2, 'an idle check is due within fifteen seconds')
  early.calls[1]!.resolve(ACTIVE)
  await answered()
  first.setFast(true)
  assert.equal(early.calls.length, 3, 'switching to progress catches up immediately')
  early.calls[2]!.resolve(ACTIVE)
  await answered()
  t.mock.timers.tick(1_000)
  assert.equal(early.calls.length, 4, 'visible active reviews keep one-second progress')
})
