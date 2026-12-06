import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as hegel from '@hegeldev/hegel'
import * as gs from '@hegeldev/hegel/generators'
import { AHEAD, PAGE, arrivesQuietly, drawnCount, needsMore, nextLimit, showing } from '../src/features/reports/paging.ts'

test('the list draws a first page, never more than there is', () => {
  assert.equal(drawnCount(PAGE, 500), PAGE)
  assert.equal(drawnCount(PAGE, 12), 12, 'a short list is drawn whole')
  assert.equal(drawnCount(PAGE, 0), 0)
})

test('more is drawn as the end of what is drawn comes near, and not before', () => {
  const drawn = PAGE
  assert.equal(needsMore(drawn - AHEAD - 1, drawn, 500), false, 'still well above the end')
  assert.equal(needsMore(drawn - AHEAD, drawn, 500), true, 'close enough to the end')
  assert.equal(needsMore(drawn - 1, drawn, 500), true, 'on the last drawn row')
  assert.equal(needsMore(drawn - 1, drawn, drawn), false, 'everything is drawn already')
  assert.equal(needsMore(-1, drawn, 500), false, 'a row that is not in the list asks for nothing')
})

test('each time it grows by one page', () => {
  assert.equal(nextLimit(PAGE), PAGE * 2)
  assert.equal(nextLimit(PAGE * 3), PAGE * 4)
})

test('a report opened past what is drawn is drawn, in whole pages', () => {
  assert.equal(showing(5, PAGE), PAGE, 'already drawn')
  assert.equal(showing(PAGE, PAGE), PAGE * 2, 'the first row of the next page')
  assert.equal(showing(PAGE * 3 + 7, PAGE), PAGE * 4)
  assert.equal(showing(-1, PAGE * 2), PAGE * 2, 'a report that is not in the list changes nothing')
})

test('opening a report draws the smallest whole-page limit that includes it, without shrinking', () => {
  hegel.test((tc) => {
    const page = tc.draw(gs.integers({ minValue: 1, maxValue: 100 }), 'pageSize')
    const limit = page * tc.draw(gs.integers({ minValue: 1, maxValue: 10 }), 'pagesDrawn')
    const total = tc.draw(gs.integers({ minValue: 1, maxValue: 5000 }), 'total')
    const selected = tc.draw(gs.integers({ minValue: 0, maxValue: total - 1 }), 'selectedRow')

    for (const index of [selected, limit - 1, limit]) {
      if (index >= total) continue
      const expanded = showing(index, limit, page)
      const drawn = drawnCount(expanded, total)
      assert.ok(drawn > index && drawn <= total, 'the selected row is visible within the list')
      assert.ok(expanded >= limit, 'the limit never shrinks')
      assert.equal(expanded % page, 0, 'only whole pages are requested')
      if (expanded > limit) assert.ok(expanded - page <= index, 'no extra page is requested')
    }
  }, { printBlob: true, database: hegel.Database.disabled })
})

test('rows past the first page arrive by paging, so they land without an entrance', () => {
  assert.equal(arrivesQuietly(0), false)
  assert.equal(arrivesQuietly(PAGE - 1), false)
  assert.equal(arrivesQuietly(PAGE), true)
  assert.equal(arrivesQuietly(PAGE * 5), true)
})
