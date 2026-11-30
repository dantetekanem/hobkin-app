import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Grade } from '#shared/protocol/work.ts'
import type { AssessmentSummary } from '#shared/review/assessment.ts'
import type { ReviewListItem } from '#shared/review/status.ts'
import { rowsOf, type ReviewRow } from '../src/features/work/ai-reviews.ts'
import { advanceStory, offersStory, sortStory, startStory, storyPlace, waitingRows } from '../src/features/work/review-story.ts'

const HEAD = 'f3a9c1e7'.padEnd(40, '0')
const summary = (over: Partial<AssessmentSummary> = {}): AssessmentSummary => ({ level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '2026-11-24T12:00:00Z', ...over })
const ready = (id: string, over: Partial<ReviewListItem> = {}, sum: Partial<AssessmentSummary> = {}): ReviewListItem => ({
  id: `change:shop:${id}`,
  kind: 'change',
  title: id,
  project: 'shop',
  head: HEAD,
  state: 'ready',
  phase: null,
  error: null,
  updatedAt: '2026-11-24T12:00:00Z',
  assessment: { state: 'ready', head: HEAD, summary: summary(sum) },
  ...over,
})
const ids = (rows: ReviewRow[]) => rows.map((row) => row.item.id.replace('change:shop:', ''))
const rowsFor = (items: ReviewListItem[], grades: Record<string, Grade> = {}) => rowsOf({ reviews: items }, (item) => grades[item.id.replace('change:shop:', '')] ?? null)

test('highest priority first, then safest, then smallest, and ties keep the list order', () => {
  const rows = rowsFor(
    [
      ready('big-safe', { lines: 400 }),
      ready('small-safe', { lines: 20 }),
      ready('risky', { lines: 5 }, { level: 'high', deploy: 'risky' }),
      ready('p0-risky', { lines: 5 }, { level: 'high', deploy: 'risky' }),
      ready('critical', { lines: 5 }, { level: 'high', deploy: 'risky', critical: true }),
      ready('tie-a', { lines: 20 }),
      ready('tie-b', { lines: 20 }),
    ],
    { 'p0-risky': 'P0', 'big-safe': 'P2', 'small-safe': 'P2', risky: 'P2', critical: 'P2', 'tie-a': 'P2', 'tie-b': 'P2' },
  )
  assert.deepEqual(ids(sortStory(rows)), ['p0-risky', 'small-safe', 'tie-a', 'tie-b', 'big-safe', 'risky', 'critical'])
})

test('pair ordering matches the bounded precedence cases and rejects reversing the order', () => {
  const cases = [
    rowsFor([ready('first', { assessment: undefined }), ready('second')]),
    rowsFor([ready('first'), ready('second')], { second: 'P0' }),
    rowsFor([ready('first', {}, { level: 'high', deploy: 'risky' }), ready('second')]),
    rowsFor([ready('first', { lines: 100 }), ready('second', { lines: 10 })]),
    rowsFor([ready('first'), ready('second')]),
  ]

  const expected = ['second', 'second', 'second', 'second', 'first']
  const matches = (sort: typeof sortStory) => cases.every((rows, index) => ids(sort(rows))[0] === expected[index])

  assert.equal(matches(sortStory), true)
  assert.equal(matches((rows) => sortStory(rows).reverse()), false)
})

test('combined ranking respects priority before risk before size for rated rows', () => {
  const ranks = Array.from({ length: 8 }, (_, rank) => ({
    priority: (rank & 4) === 0 ? 'P0' as const : 'P3' as const,
    risky: (rank & 2) !== 0,
    lines: (rank & 1) === 0 ? 10 : 100,
  }))
  const matches = (sort: typeof sortStory) => ranks.every((left, a) => ranks.every((right, b) => {
    const items = [
      ready('first', { lines: left.lines }, { deploy: left.risky ? 'risky' : 'safe' }),
      ready('second', { lines: right.lines }, { deploy: right.risky ? 'risky' : 'safe' }),
    ]
    const rows = rowsFor(items, { first: left.priority, second: right.priority })
    return ids(sort(rows))[0] === (a <= b ? 'first' : 'second')
  }))

  assert.equal(matches(sortStory), true)
  assert.equal(matches((rows) => [...rows].sort((a, b) => a.item.lines! - b.item.lines!)), false)
})

test('a stack stays together, bottom layer first, at the place of its best layer', () => {
  const rows = rowsFor([ready('top', { lines: 10 }), ready('lone', { lines: 50 }), ready('bottom', { lines: 900 }), ready('mid', { lines: 300 })])
  const layers: Record<string, { id: string; layer: number }> = { bottom: { id: 's', layer: 1 }, mid: { id: 's', layer: 2 }, top: { id: 's', layer: 3 } }
  const stackOf = (row: ReviewRow) => layers[row.item.id.replace('change:shop:', '')] ?? null
  // The stack's best layer is the 10-line top; the stack goes first, and its layers go bottom first.
  assert.deepEqual(ids(sortStory(rows, stackOf)), ['bottom', 'mid', 'top', 'lone'])
})

test('stack display matches all distinct size ranks and rejects interleaving layers', () => {
  const stackOf = (row: ReviewRow) => {
    const id = ids([row])[0]
    if (id === 'bottom') return { id: 's', layer: 1 }
    if (id === 'top') return { id: 's', layer: 2 }
    return null
  }
  const ranks = [1, 2, 3]
  const cases = ranks.flatMap((bottom) => ranks.flatMap((top) => ranks.filter((lone) => new Set([bottom, top, lone]).size === 3)
    .map((lone) => ({ bottom, top, lone }))))
  const matches = (sort: typeof sortStory) => cases.every(({ bottom, top, lone }) => {
    const rows = rowsFor([ready('top', { lines: top }), ready('lone', { lines: lone }), ready('bottom', { lines: bottom })])
    const expected = Math.min(bottom, top) < lone ? ['bottom', 'top', 'lone'] : ['lone', 'bottom', 'top']
    return ids(sort(rows, stackOf)).join(',') === expected.join(',')
  })

  assert.equal(matches(sortStory), true)
  assert.equal(matches((rows) => sortStory(rows)), false)
})

test('reviews still being prepared or not reviewed yet come after the rated ones, even when they press more', () => {
  const rows = rowsFor(
    [
      ready('later', { state: 'preparing', phase: 'reading', assessment: undefined, lines: 1 }),
      ready('rated', { lines: 900 }),
      ready('unrated', { assessment: undefined, lines: 1 }),
    ],
    { later: 'P0' },
  )
  assert.deepEqual(ids(sortStory(rows)), ['rated', 'later', 'unrated'])
})

test('the offer counts every review waiting on the user: ready, running and waiting its turn', () => {
  const items = [...Array.from({ length: 7 }, (_, n) => ready(`r${n}`)), ...Array.from({ length: 3 }, (_, n) => ready(`p${n}`, { state: 'preparing', phase: 'reading', assessment: undefined }))]
  const waiting = waitingRows(rowsOf({ reviews: items }))
  assert.equal(waiting.length, 10)
  assert.equal(offersStory(waiting), true)
  assert.equal(offersStory(waiting.slice(1)), false)
})

test('the offer crosses ten only when the additional classified row is eligible', () => {
  const base = Array.from({ length: 9 }, (_, index) => ready(`base${index}`))
  const cases: { item: ReviewListItem; eligible: boolean }[] = [
    { item: ready('extra'), eligible: true },
    { item: ready('extra', { state: 'preparing', phase: 'reading', assessment: undefined }), eligible: true },
    { item: ready('extra', { state: 'idle', waiting: true, assessment: undefined }), eligible: true },
    { item: ready('extra', { state: 'failed', assessment: undefined }), eligible: false },
    { item: ready('extra', { mergeAsked: { state: 'failed', at: '2026-11-24T12:00:00Z' } }), eligible: false },
    { item: ready('extra', { mergeAsked: { state: 'waiting', at: '2026-11-24T12:00:00Z' } }), eligible: false },
  ]
  const matches = (select: typeof waitingRows) => cases.every(({ item, eligible }) => {
    const rows = rowsFor([...base, item])
    return offersStory(select(rows)) === eligible
  })

  assert.equal(matches(waitingRows), true)
  assert.equal(matches((rows) => [...rows]), false)
})

test('offer projection matches the bounded model and rejects an off-by-one threshold', () => {
  const matches = (offer: typeof offersStory) => [9, 10, 11].every((count) => {
    const rows = waitingRows(rowsFor(Array.from({ length: count }, (_, n) => ready(`r${n}`))))
    return offer(rows) === (count !== 9)
  })
  assert.equal(matches(offersStory), true)
  assert.equal(matches((rows) => rows.length > 10), false)
})

test('waiting membership matches the bounded row projection and rejects failed rows', () => {
  const sample = rowsFor([ready('sample')])[0]!
  const states: ReviewRow['state'][] = [
    { kind: 'ready' }, { kind: 'reviewing', percent: null },
    { kind: 'waits', ahead: null }, { kind: 'failed' },
  ]
  const cases = states.flatMap((state) => [null, { why: 'failed', at: null }].map((merge) => ({ ...sample, state, merge })))
  const matches = (select: typeof waitingRows) => cases.every((row) => {
    const expected = row.merge === null && row.state.kind !== 'failed'
    return select([row]).includes(row) === expected
  })
  assert.equal(matches(waitingRows), true)
  assert.equal(matches((rows) => rows.filter((row) => !row.merge)), false)
})

test('navigation matches every bounded availability mask and rejects skipping an available row', () => {
  const queue = ['a', 'b', 'c']
  const matches = (advance: typeof advanceStory) => queue.every((_, at) => {
    return Array.from({ length: 8 }, (_, mask) => mask).every((mask) => {
      const gone = (id: string) => (mask & (1 << queue.indexOf(id))) !== 0
      const expected = queue.findIndex((id, index) => index > at && !gone(id))
      const next = advance({ ids: queue, at }, gone)
      if (expected === -1) return next === null
      return next?.at === expected && next.ids === queue
    })
  })

  assert.equal(matches(advanceStory), true)
  assert.equal(matches(() => null), false)
})

test('next-position display agrees with navigation for every bounded availability mask', () => {
  const queue = ['a', 'b', 'c']
  const matches = (place: typeof storyPlace) => queue.every((_, at) => {
    return Array.from({ length: 8 }, (_, mask) => mask).every((mask) => {
      const gone = (id: string) => (mask & (1 << queue.indexOf(id))) !== 0
      const next = advanceStory({ ids: queue, at }, gone)
      const expected = queue.findIndex((id, index) => index > at && !gone(id))
      return expected === -1 ? next === null : next !== null && place(next) === `${expected + 1} of 3`
    })
  })

  assert.equal(matches(storyPlace), true)
  assert.equal(matches(() => '1 of 3'), false)
})

test('story position reflects every bounded queue length and cursor', () => {
  const matches = (place: typeof storyPlace) => [1, 2, 3].every((length) => {
    const ids = Array.from({ length }, (_, index) => `r${index}`)
    return ids.every((_, at) => place({ ids, at }) === `${at + 1} of ${length}`)
  })

  assert.equal(matches(storyPlace), true)
  assert.equal(matches(({ ids, at }) => `${at} of ${ids.length}`), false)
})

test('the story walks the queue, skips a review that is gone, and ends after the last', () => {
  const story = startStory(['a', 'b', 'c', 'd'])!
  assert.equal(storyPlace(story), '1 of 4')
  const second = advanceStory(story, () => false)!
  assert.deepEqual([second.at, storyPlace(second)], [1, '2 of 4'])
  const fourth = advanceStory(second, (id) => id === 'c')!
  assert.equal(storyPlace(fourth), '4 of 4')
  assert.equal(advanceStory(fourth, () => false), null)
  assert.equal(advanceStory(second, () => true), null)
  assert.equal(startStory([]), null)
})
