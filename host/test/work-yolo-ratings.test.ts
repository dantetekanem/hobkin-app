import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { YoloProject } from '#shared/protocol/work.ts'
import { workFrom } from '../src/work.ts'

/** One project of YOLO mode as the window gets it, from what the runtime sent of it. */
const reaches = (sent: Record<string, unknown>): YoloProject => {
  const yolo = { on: true, rate: 8, lowest: 6, highest: 10, ready: 0, projects: [{ slug: 'api', name: 'api', ready: false, needs: [], ...sent }] }
  return workFrom({ work: { enabled: true, plan: [], projects: [], yolo }, waiting: null })!.yolo!.projects[0]!
}

const ASK = { do: 'Log each retry with its job name', why: 'A retry that never ends shows nowhere.', at: 'src/jobs/retry.ts:41', times: 6 }
const MISS = { name: 'visibility', needs: 7, missed: 17, average: 3.1, asks: [ASK] }
const RATINGS = { rated: 20, clear: 4, criteria: [MISS, { name: 'coverage', needs: 5, missed: 12, average: 4.6, asks: [] }] }
const IMPROVING = [{ item: 'a41c07', title: 'Raise visibility on api', state: 'doing', key: 'yolo:raise:visibility' }]
const TESTS = { name: 'tests', label: 'Tests', state: 'done', line: '412 tests pass at 4be71c2.', needed: true, blocks: false }

test("what pulls a project's ratings down, the work that raises them and the parts Hobkin checked reach the window as the runtime sent them", () => {
  const project = reaches({ ratings: RATINGS, improving: IMPROVING, parts: [{ ...TESTS, by: 'hobkin' }] })

  assert.deepEqual(project.ratings, RATINGS)
  assert.deepEqual(project.improving, IMPROVING)
  assert.deepEqual(project.parts, [{ ...TESTS, by: 'hobkin' }])
  // None rated yet, and nothing under way, are answers of their own.
  assert.equal(reaches({ ratings: null }).ratings, null)
  assert.deepEqual(reaches({ improving: [] }).improving, [])
  // Whose a finished one is, when the runtime says.
  for (const yours of [true, false]) assert.deepEqual(reaches({ improving: [{ ...IMPROVING[0], yours }] }).improving, [{ ...IMPROVING[0], yours }])
})

test('a Hobkin older than self-improvement sends none of it, and the window gets none', () => {
  const project = reaches({ parts: [TESTS] })

  assert.equal('ratings' in project, false)
  assert.equal('improving' in project, false)
  assert.deepEqual(project.parts, [TESTS])
  assert.equal('parts' in reaches({}), false)
})

test('what is not in the shape the page shows is left out, and the rest is kept', () => {
  for (const ratings of ['many', 3, [], {}, { ...RATINGS, rated: '20' }, { ...RATINGS, clear: -1 }, { ...RATINGS, criteria: null }]) {
    assert.equal('ratings' in reaches({ ratings }), false, JSON.stringify(ratings))
  }
  const odd = [null, 'coverage', { ...MISS, name: 'speed' }, { ...MISS, needs: null }, { ...MISS, missed: 1.5 }, { ...MISS, average: 'low' }, { ...MISS, asks: undefined }]
  assert.deepEqual(reaches({ ratings: { ...RATINGS, criteria: [...odd, MISS] } }).ratings, { ...RATINGS, criteria: [MISS] })
  const asks = [null, { ...ASK, do: ' ' }, { ...ASK, why: 7 }, { ...ASK, at: undefined }, { ...ASK, times: 0 }, ASK]
  assert.deepEqual(reaches({ ratings: { ...RATINGS, criteria: [{ ...MISS, asks }] } }).ratings?.criteria, [MISS])

  assert.equal('improving' in reaches({ improving: 'soon' }), false)
  assert.deepEqual(reaches({ improving: [null, { ...IMPROVING[0], title: '' }, { ...IMPROVING[0], state: 4 }, { ...IMPROVING[0], item: undefined }, ...IMPROVING] }).improving, IMPROVING)
  assert.deepEqual(reaches({ improving: [{ ...IMPROVING[0], yours: 'maybe' }] }).improving, IMPROVING)

  assert.deepEqual(reaches({ parts: [{ ...TESTS, by: 'a run' }] }).parts, [TESTS])
})
