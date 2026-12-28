import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { YoloAsk, YoloChange, YoloImproving, YoloMiss, YoloPart, YoloProject, YoloState } from '#shared/protocol/work.ts'
import { gates, improvingWork, inPlace, inPlaceTip, partGroups, partPress, ratingsDown, readinessRow } from '../src/features/work/yolo-page.ts'
import { ProjectCard } from '../src/features/work/YoloScreen.tsx'

// What pulls a project's ratings down and what is built to raise them (106-self-improvement).
const project = (change: Partial<YoloProject> = {}): YoloProject => ({ slug: 'api', name: 'api', on: true, ready: true, needs: [], work: 'landed', checkedAt: '2026-12-27T09:30:00Z', changes: [], ...change })
const ask = (what: string, times: number, change: Partial<YoloAsk> = {}): YoloAsk => ({ do: what, why: 'A retry that never ends shows nowhere.', at: 'src/jobs/retry.ts:41', times, ...change })
const miss = (name: YoloMiss['name'], needs: number, missed: number, average: number, asks: YoloAsk[] = []): YoloMiss => ({ name, needs, missed, average, asks })
const down = (rated: number, clear: number, criteria: YoloMiss[] = []) => ratingsDown(project({ ratings: { rated, clear, criteria } }))

test('what pulls the ratings down is how many of the last ones met the bar, then each score that missed, worst first, with what its reviews asked for most', () => {
  const said = down(20, 4, [
    miss('visibility', 7, 17, 3.1, [ask('Log each retry with its job name', 6), ask('Alert on a full queue', 2)]),
    miss('coverage', 5, 12, 4.6, [ask('Cover the empty cart', 3)]),
    miss('safety', 5, 12, 5),
  ])

  assert.equal(said?.met, '4 of the last 20 changes rated met your bar.')
  assert.deepEqual(said?.misses.map(({ line }) => line), ['Visibility missed its 7 in 17 of 20, averaging 3.1.', 'Coverage missed its 5 in 12 of 20, averaging 4.6.', 'Safety missed its 5 in 12 of 20, averaging 5.'])
  // Only the worst one says what would raise it, in the review's words, and its tooltip says why and where.
  assert.deepEqual(said?.misses.map(({ ask: asked }) => asked?.line ?? null), ['What would raise 6 of them: Log each retry with its job name.', null, null])
  assert.equal(said?.misses[0]!.ask?.tip, 'What would raise 6 of them: Log each retry with its job name.\nA retry that never ends shows nowhere.\nAt src/jobs/retry.ts:41.')
})

test('the counts read as a sentence at either end, with one rating, and when only the general rate was low', () => {
  assert.equal(down(12, 0, [miss('proof', 5, 12, 3.2)])?.met, 'None of the last 12 changes rated met your bar.')
  assert.deepEqual(down(20, 20), { met: 'Nothing: all of the last 20 changes rated met your bar.', misses: [] })
  assert.deepEqual(down(20, 15), { met: '15 of the last 20 changes rated met your bar. No score was too low by itself, only the general rate.', misses: [] })

  const one = down(1, 0, [miss('rollback', 7, 1, 4, [ask('Put the new page behind a flag.', 1, { at: 'project', why: '' })])])
  assert.equal(one?.met, 'The one change rated so far did not meet your bar.')
  assert.deepEqual(one?.misses.map(({ line, ask: asked }) => [line, asked]), [['Rollback scored 4, under its 7.', { line: 'What would raise it: Put the new page behind a flag.', tip: 'What would raise it: Put the new page behind a flag.' }]])
  assert.equal(down(9, 5, [miss('proof', 5, 4, 5, [ask('Test the empty cart', 1)])])?.misses[0]!.ask?.line, 'What would raise one of them: Test the empty cart.')
  assert.equal(down(1, 1)?.met, 'Nothing: the one change rated so far met your bar.')
})

test('with nothing rated yet, or a Hobkin that does not say, nothing is said of the ratings', () => {
  assert.equal(down(0, 0), null)
  assert.equal(ratingsDown(project({ ratings: null })), null)
  assert.equal(ratingsDown(project()), null)
})

const work = (item: string, state: string, change: Partial<YoloImproving> = {}): YoloImproving => ({ item, title: `Work ${item}`, state, key: 'yolo:raise:visibility', ...change })
const finished = (item: string, change: Partial<YoloChange> = {}): YoloChange => ({ item, title: `Work ${item}`, kind: 'a small change', rate: 9, why: null, readiness: true, ...change })
const NOTHING_HOLDS = { on: true, waits: null, paused: false, setAside: new Set<string>(), live: true }
const RATED = { rated: 4, clear: 3, criteria: [miss('safety', 5, 1, 6)] }

test('each piece of improvement work says where it stands in a word or three, and opens the way the page opens it', () => {
  const said = improvingWork(
    project({
      ratings: RATED,
      improving: [work('a1', 'open'), work('a2', 'stuck'), work('a3', 'doing'), work('a4', 'waiting'), work('b1', 'branch'), work('b2', 'branch'), work('b3', 'branch'), work('b4', 'branch'), work('c1', 'pr'), work('d1', 'paused')],
      changes: [
        finished('b1'),
        finished('b2', { rate: null, why: 'its review has not rated it' }),
        finished('b3', { why: 'its scores are for an older commit', reviewHead: 'a'.repeat(40) }),
        finished('c1', { rate: null, why: 'its pull request merges by itself once that is turned on' }),
      ],
    }),
    NOTHING_HOLDS,
  )

  assert.equal(said?.heading, 'What Hobkin is building to raise them')
  assert.equal(said?.next, null)
  assert.deepEqual(said?.rows.map(({ item, state, tone }) => [item, state, tone]), [
    ['a1', 'Queued', 'quiet'],
    ['a2', 'Queued', 'quiet'],
    ['a3', 'Being built', 'live'],
    ['a4', 'Waits for you', 'warn'],
    // Finished work lands by itself once its review rates it well enough, so only another reason makes it the user's.
    ['b1', 'Waiting to land', 'live'],
    ['b2', 'Waiting to land', 'live'],
    ['b3', 'Waiting to land', 'live'],
    ['b4', 'Waiting to land', 'live'],
    ['c1', 'Waits for you', 'warn'],
    ['d1', 'Under way', 'quiet'],
  ])

  const row = Object.fromEntries((said?.rows ?? []).map((entry) => [entry.item, entry]))
  assert.deepEqual(row.a1!.open, { to: 'work', target: '[data-queue-row="item:api:a1"]' })
  assert.deepEqual(row.b1!.open, { to: 'review', id: 'change:api:b1' })
  assert.equal(row.a1!.label, 'Work a1: Queued. Opens it on Work.')
  assert.equal(row.b1!.label, 'Work b1: Waiting to land. Opens its review.')
})

test('improvement work set aside in the queue waits for the user, since nobody moves it until they put it back', () => {
  const shown = project({ improving: [work('a1', 'open'), work('a2', 'open'), work('a3', 'doing')] })
  const said = improvingWork(shown, { ...NOTHING_HOLDS, setAside: new Set(['item:api:a2', 'item:web:a1']) })
  assert.deepEqual(said?.rows.map(({ item, state, tone }) => [item, state, tone]), [['a1', 'Queued', 'quiet'], ['a2', 'Waits for you', 'warn'], ['a3', 'Being built', 'live']])
})

test('a finished improvement the rules leave to the user waits for them', () => {
  const [row] = improvingWork(project({ improving: [work('b1', 'branch')], changes: [finished('b1', { rate: 7.2, why: 'its general rate is 7.2, under 8', setting: 'lowestRate' })] }), NOTHING_HOLDS)!.rows
  assert.deepEqual([row!.state, row!.tone], ['Waits for you', 'warn'])
})

test('Hobkin says whose a finished improvement is, since why it waits cannot tell one that goes back to its agent', () => {
  const at = (yours: boolean, change: Partial<YoloChange>) => {
    const shown = project({ ready: false, work: 'waiting', item: 'r1', parts: [part('logs', 'pr', { item: 'r1' })], improving: [work('r1', 'branch', { yours })], changes: [finished('r1', change)] })
    return [improvingWork(shown, NOTHING_HOLDS)!.rows[0]!.state, rowOf(shown).state, partGroups(shown)[0]!.rows[0]!.state]
  }
  const low = { rate: 6.4, why: 'visibility scored 3, under 7', setting: 'lowestVisibility' }
  assert.deepEqual(at(true, low), ['Waits for you', 'Waits for your yes', 'Branch for your yes'])
  assert.deepEqual(at(false, low), ['Waiting to land', 'Waits to merge', 'Waits to merge'])
  // With YOLO mode off nothing lands by itself, and Hobkin works out whose none of it is.
  assert.deepEqual(at(false, { why: 'YOLO mode is off' }), ['Waits for you', 'Waits for your yes', 'Branch for your yes'])
})

test('with no improvement work, a project that is on says what comes next, or why nothing does', () => {
  const next = (change: Partial<YoloProject> = {}, context = {}) => improvingWork(project({ ratings: RATED, improving: [], ...change }), { ...NOTHING_HOLDS, ...context })?.next

  assert.equal(next(), 'Nothing right now. Hobkin files the next one from a test or model that fails on the default branch, or from a score that three new ratings missed.')
  // More than those two can come next on a project still being set up, so it says only what the next one is for.
  assert.equal(next({ ready: false }), 'Nothing right now. Hobkin files the next one from what holds the project or its ratings down.')
  assert.equal(next({ work: 'none', ready: false }), 'Nothing yet. Hobkin files its readiness work on the next pass.')
  assert.equal(next({ work: 'none', ready: false }, { waits: 'work mode is off' }), 'Nothing right now, and Hobkin files nothing new while work mode is off.')
  assert.equal(next({}, { paused: true }), 'Nothing right now, and Hobkin files nothing new while api is paused on Work.')

  // YOLO mode off files nothing and says nothing, but work already under way still shows. An older Hobkin sends no such work.
  assert.equal(improvingWork(project({ improving: [] }), { ...NOTHING_HOLDS, on: false }), null)
  assert.equal(improvingWork(project({ improving: [], on: false }), NOTHING_HOLDS), null)
  assert.equal(improvingWork(project({ improving: [work('a1', 'doing')] }), { ...NOTHING_HOLDS, on: false })?.rows.length, 1)
  assert.equal(improvingWork(project(), NOTHING_HOLDS), null)
})

test('with no ratings said over it, the heading names what is being raised', () => {
  assert.equal(improvingWork(project({ improving: [work('a1', 'doing')] }), NOTHING_HOLDS)?.heading, 'What Hobkin is building to raise its ratings')
})

const part = (name: string, state: YoloPart['state'], change: Partial<YoloPart> = {}): YoloPart => ({ name, label: name, state, line: `What ${name} found.`, needed: true, blocks: false, ...change })

test('a part Hobkin checked itself says so where it is listed, in place or not', () => {
  const failing = project({ ready: false, parts: [part('Tests', 'todo', { line: '2 tests fail at 1e451a3: a, b.', by: 'hobkin', blocks: true }), part('Rollback', 'todo')] })
  const [tests, rollback] = partGroups(failing)[0]!.rows
  assert.equal(tests!.line, 'Checked by Hobkin: 2 tests fail at 1e451a3: a, b.')
  assert.equal(rollback!.line, 'What Rollback found.')

  const passing = project({ parts: [part('Tests', 'done', { line: '412 tests pass at 1e451a3.', by: 'hobkin' }), part('Slow queries', 'done'), part('Rollback', 'done', { line: 'Hobkin rehearsed it.', by: 'hobkin' })] })
  assert.equal(inPlace(passing), 'In place: Tests (checked by Hobkin), Slow queries and Rollback (checked by Hobkin).')
  assert.equal(inPlaceTip(passing), 'In place: Tests (checked by Hobkin), Slow queries and Rollback (checked by Hobkin).\nTests: 412 tests pass at 1e451a3.\nRollback: Hobkin rehearsed it.')
  assert.equal(inPlaceTip(project({ parts: [part('Tests', 'done')] })), 'In place: Tests.')
  assert.equal(inPlaceTip(failing), null)
})

const rowOf = (change: Partial<YoloProject>) => readinessRow(project(change), { workOn: true, now: Date.parse('2026-12-27T15:00:00Z'), zone: 'UTC' })

test('a readiness run is offered for a part it can redo, and not for one Hobkin checks again by itself', () => {
  const tests = part('tests', 'todo', { blocks: true })
  const shown = project({ ready: false, parts: [tests] })
  const readiness = rowOf({ ready: false })
  assert.deepEqual(partPress(shown, tests, readiness), { label: 'Check readiness', press: { do: 'readiness' } })
  assert.equal(partPress(shown, { ...tests, by: 'hobkin' }, readiness), null)
})

test('a project Hobkin found ready says so whatever its readiness work is at, and its press stays that of the work', () => {
  const PARTS = [part('tests', 'done', { by: 'hobkin' }), part('logs', 'doing')]
  const never = rowOf({ work: 'none', parts: [part('tests', 'done', { by: 'hobkin' })] })
  assert.deepEqual([never.state, never.tone, never.detail, never.action], ['Ready', 'ok', 'Every part is in place.', 'Check again'])

  const queued = rowOf({ work: 'queued', parts: PARTS })
  assert.deepEqual([queued.state, queued.canRun, queued.detail], ['Ready', true, 'YOLO mode can run here. Still being set up: 1 in progress. Its readiness work is in the queue.'])
  const running = rowOf({ work: 'running', parts: PARTS })
  assert.deepEqual([running.state, running.canRun, running.detail], ['Ready', false, 'YOLO mode can run here. Still being set up: 1 in progress. Its readiness work is running now.'])
  const waiting = rowOf({ work: 'waiting', item: 'r1', parts: PARTS })
  assert.deepEqual([waiting.state, waiting.action, waiting.press], ['Ready', 'Open on Work', { do: 'open', key: null }])
})

test('a readiness branch waits for the user only when more than its review holds it', () => {
  const branch = part('tests', 'pr', { item: 'r1' })
  const at = (changes: YoloChange[]) => {
    const shown: Partial<YoloProject> = { ready: false, work: 'waiting', item: 'r1', parts: [branch], changes }
    return [rowOf(shown).state, partGroups(project(shown))[0]!.rows[0]!.state]
  }
  assert.deepEqual(at([finished('r1')]), ['Waits to merge', 'Waits to merge'])
  assert.deepEqual(at([finished('r1', { rate: null, why: 'no review has scored it' })]), ['Waits to merge', 'Waits to merge'])
  assert.deepEqual(at([]), ['Waits to merge', 'Waits to merge'], 'Hobkin has not listed it yet')
  assert.deepEqual(at([finished('r1', { why: 'YOLO mode is off' })]), ['Waits for your yes', 'Branch for your yes'])

  // Proof work lands on Hobkin's own checks, with no rating and no yes.
  assert.deepEqual(at([finished('r1', { rate: null, why: "it is proof work, which lands once Hobkin's own checks pass: the next pass checks it" })]), ['Waits to merge', 'Waits to merge'])

  // Its row still opens it on Work, and promises no merge of the user's.
  assert.equal(rowOf({ ready: false, work: 'waiting', item: 'r1', changes: [] }).detail, 'Its branch is under Finished changes on Work, and it counts once it merges.')
})

test('a project still being set up holds its other changes, and not the work that improves it', () => {
  const setting = project({ slug: 'docs', name: 'docs', ready: false, changes: [finished('r1'), finished('r2', { rate: 7, why: 'its general rate is 7, under 8' }), finished('c1', { readiness: undefined })] })
  const yolo: YoloState = { on: true, rate: 8, lowest: 6, highest: 10, ready: 0, projects: [setting] }

  const counted = gates(yolo, { waits: null, paused: new Set() })
  assert.deepEqual(counted.steps.map(({ count }) => count), [3, 2, 1])
  assert.deepEqual(counted.holds, [{ reason: 'its general rate is under 8.', count: 1 }, { reason: 'docs is still being set up.', count: 1 }])
  // What holds every merge holds it too.
  assert.deepEqual(gates(yolo, { waits: 'work mode is off', paused: new Set() }).holds, [{ reason: 'work mode is off.', count: 3 }])
})

/** A project's card as the page draws it, with its readiness line open. */
const drawn = (change: Partial<YoloProject>, on = true) => {
  const shown = project(change)
  const yolo: YoloState = { on, rate: 8, lowest: 6, highest: 10, ready: 1, projects: [shown] }
  const setting = { saving: false, problem: null, change: async () => {} }
  return renderToStaticMarkup(createElement(ProjectCard, { project: shown, workProject: undefined, yolo, live: true, workOn: true, finished: [], reviews: [], setAside: new Set<string>(), setting, setSample: () => {}, onSetting: () => {}, initiallyOpen: true }))
}
const sections = (html: string) => [...html.matchAll(/<section aria-label="([^"]+)"/g)].map(([, name]) => name)

test("a project's card says what pulls its ratings down and what is built to raise them between what waits and what merged by itself", () => {
  const html = drawn({
    ratings: { rated: 20, clear: 4, criteria: [miss('visibility', 7, 17, 3.1, [ask('Log each retry with its job name', 6)])] },
    improving: [work('a1', 'doing')],
    changes: [finished('c1', { readiness: undefined })],
    merged: [{ at: '2026-12-26T09:00:00Z', item: 'm1', title: 'Fix login', kind: 'a bug fix', rate: 9, head: 'abc1234', deploy: 'Nothing was deployed.', held: null }],
    parts: [part('Tests', 'done', { line: '412 tests pass at 1e451a3.', by: 'hobkin' })],
  })

  assert.deepEqual(sections(html), ['Waiting', 'What pulls its ratings down', 'What Hobkin is building to raise them', 'Merged by itself', 'Readiness of api'])
  for (const words of ['4 of the last 20 changes rated met your bar.', 'Visibility missed its 7 in 17 of 20, averaging 3.1.', 'What would raise 6 of them: Log each retry with its job name.']) assert.ok(html.includes(words), words)
  assert.match(html, /role="button"[^>]*aria-label="Work a1: Being built. Opens it on Work."/)
  assert.ok(html.includes('In place: Tests (checked by Hobkin).'))
})

test('a card shows neither for a project that is off, or from an older Hobkin, and says what comes next with nothing under way', () => {
  const said = { ratings: RATED, improving: [work('a1', 'doing')] }
  assert.deepEqual(sections(drawn({ ...said, on: false })), ['Readiness of api'])
  assert.deepEqual(sections(drawn({})), ['Readiness of api'])
  assert.deepEqual(sections(drawn({ ratings: null, improving: [] })), ['What Hobkin is building to raise its ratings', 'Readiness of api'])
  assert.ok(drawn({ ratings: null, improving: [] }).includes('Nothing right now. Hobkin files the next one'))
  assert.deepEqual(sections(drawn({ ratings: null, improving: [] }, false)), ['Readiness of api'])
})
