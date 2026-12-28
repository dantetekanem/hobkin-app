import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { YoloChange, YoloPart, YoloProject } from '#shared/protocol/work.ts'
import { projectCard, readinessLine, type CardRead } from '../src/features/work/yolo-card.ts'
import { improvingWork, readinessRow } from '../src/features/work/yolo-page.ts'

const NOW = Date.parse('2026-11-24T15:00:00Z')
const PULLS_OFF = 'its pull request merges by itself once that is turned on'
const WORK_LEFT = "it still has work left: Recheck PR #21's dependency audit."

const project = (change: Partial<YoloProject> = {}): YoloProject => ({
  slug: 'api',
  name: 'api',
  on: true,
  ready: true,
  needs: [],
  work: 'landed',
  checkedAt: '2026-11-21T14:09:00Z',
  ...change,
})
const part = (name: string, state: YoloPart['state'], more: Partial<YoloPart> = {}): YoloPart => ({ name, label: name[0]!.toUpperCase() + name.slice(1), state, line: `${name} line`, needed: false, blocks: false, ...more })
const change = (item: string, rate: number | null, why: string | null): YoloChange => ({ item, title: `Change ${item}`, kind: rate === null ? null : 'a bug fix', rate, why })
const read = (shown: YoloProject, more: Partial<CardRead> = {}): CardRead => ({
  on: true,
  rate: 8,
  lowest: 6,
  waits: null,
  paused: false,
  pullRequests: false,
  readiness: readinessRow(shown, { workOn: true, now: NOW, zone: 'UTC' }),
  ...more,
})
const cardOf = (more: Partial<YoloProject>, context: Partial<CardRead> = {}) => {
  const shown = project(more)
  return projectCard(shown, read(shown, context), new Map())
}

test('a project that is off says Off, whatever waits on it', () => {
  const card = cardOf({ on: false, changes: [change('a', 9, null)] })
  assert.deepEqual([card.verdict.kind, card.verdict.text], ['off', 'Off'])
})

test('a ready project with a change that would merge says it merges by itself, with how many can', () => {
  const some = cardOf({ changes: [change('a', 9.2, null), change('b', 7.1, 'its general rate is 7.1, under 8')] })
  assert.deepEqual([some.verdict.kind, some.verdict.text], ['merges', 'Merges by itself: 1 of 2 can merge'])
  assert.deepEqual(some.changes.map(({ state }) => state), ['Would merge', 'Rate 7.1, under 8'])

  const all = cardOf({ changes: [change('a', 9.2, null)] })
  assert.equal(all.verdict.text, 'Merges by itself')
  assert.deepEqual(all.blockers, [])

  // Nothing waits and nothing stops it.
  assert.equal(cardOf({ changes: [] }).verdict.text, 'Merges by itself')
})

test('nine waiting and none able to merge says Merging nothing with the count, and each reason once with how many it holds', () => {
  const changes = [
    change('a', null, PULLS_OFF),
    change('b', null, PULLS_OFF),
    change('c', null, 'no review has scored it'),
    change('d', 7.6, WORK_LEFT),
    change('e', 7.4, WORK_LEFT),
    change('f', 6.2, 'its general rate is 6.2, under 8'),
    change('g', 7.6, 'its general rate is 7.6, under 8'),
    change('h', 9, 'it changes billing, a state machine no model covers yet'),
    change('i', 9, 'it changes billing, a state machine no model covers yet'),
  ]
  const card = cardOf({ changes })
  assert.deepEqual([card.verdict.kind, card.verdict.text], ['nothing', 'Merging nothing: 0 of 9 can merge'])
  assert.deepEqual(card.blockers.map(({ key, count }) => [key, count]), [
    ['pulls', 2],
    ['unrated', 1],
    ['note', 2],
    ['rate', 2],
    ['it changes billing, a state machine no model covers yet', 2],
  ])
  const pulls = card.blockers[0]!
  assert.equal(pulls.press, null, 'the window cannot turn pull request merging on')
  assert.match(pulls.text, /switched off in Hobkin/)
  // The rate press lowers the user's rate to what the best of them passes at, and only to one the user may pick.
  assert.deepEqual(card.blockers[3]!.press?.press, { do: 'rate', rate: 7 })
  assert.deepEqual(card.blockers[2]!.press?.press, { do: 'work', key: null })
  // A reason the model does not know is kept as the runtime wrote it.
  assert.equal(card.blockers[4]!.text, 'it changes billing, a state machine no model covers yet')
})

test("a change's one word of state follows its reason, and its rate is a number or a dash", () => {
  const card = cardOf({
    changes: [
      change('a', null, PULLS_OFF),
      change('b', null, 'no review has scored it'),
      change('c', 2.4, 'its general rate is 2.4, under 8'),
      change('d', 7, WORK_LEFT),
      change('e', 9, 'its project is paused'),
    ],
  })
  const by = Object.fromEntries(card.changes.map(({ item, state }) => [item, state]))
  assert.deepEqual(by, { a: 'Pull requests off', b: 'Not rated', c: 'Rate 2.4, under 8', d: 'Left you a note', e: 'Paused' })
  assert.ok(card.changes.every(({ state }) => !/asks you/i.test(state)))
})

test("a project still getting ready names the part that is not done, once, and holds every change", () => {
  const shown = project({
    ready: false,
    needs: ['Models: a breaks.'],
    parts: [
      part('models', 'todo', { needed: true, blocks: true, line: 'models line' }),
      part('tests', 'done', { needed: true }),
    ],
    models: [
      { spec: '_specs/tla/BackupListing.tla', state: 'broken' },
      { spec: '_specs/tla/DatabaseBootstrap.tla', state: 'broken' },
      { spec: '_specs/tla/PasswordRecovery.tla', state: 'broken' },
      { spec: '_specs/tla/Fine.tla', state: 'holds' },
    ],
    changes: [change('a', 9, null), change('b', null, PULLS_OFF)],
  })
  const card = projectCard(shown, read(shown), new Map())
  assert.deepEqual([card.verdict.kind, card.verdict.text], ['nothing', 'Merging nothing: 0 of 2 can merge'])
  const [readiness, pulls] = card.blockers
  assert.deepEqual([readiness!.key, readiness!.count], ['part:models', 2])
  assert.equal(readiness!.text, '3 models break on main: BackupListing.tla and 2 more')
  assert.match(readiness!.detail ?? '', /BackupListing\.tla, DatabaseBootstrap\.tla, PasswordRecovery\.tla/)
  assert.deepEqual(readiness!.press?.press, { do: 'readiness' })
  assert.equal(pulls!.key, 'pulls')
  // A change with no reason of its own waits for readiness. One with its own reason keeps it.
  assert.deepEqual(card.changes.map(({ state }) => state), ['Waits for readiness', 'Pull requests off'])
})

test('a project not ready that names no part still says why, and holds from work mode or a pause come first', () => {
  const card = cardOf({ ready: false, needs: ['Its readiness has not been checked yet.'], changes: [change('a', 9, null)] })
  assert.deepEqual(card.blockers.map(({ key, text }) => [key, text]), [['not-ready', 'Not ready for YOLO mode: Its readiness has not been checked yet.']])

  const paused = cardOf({ changes: [change('a', 9, null)] }, { paused: true })
  assert.deepEqual([paused.verdict.kind, paused.blockers[0]!.key, paused.changes[0]!.state], ['nothing', 'paused', 'Paused'])
  const waits = cardOf({ changes: [change('a', 9, null)] }, { waits: 'work mode is off' })
  assert.deepEqual([waits.blockers[0]!.key, waits.changes[0]!.state], ['waits', 'Waits for work mode'])
})

test("on a project that is not ready, Hobkin's own work to improve it may merge, and only the rest is held", () => {
  const own = (item: string, rate: number | null, why: string | null): YoloChange => ({ ...change(item, rate, why), readiness: true })
  const shown: Partial<YoloProject> = {
    ready: false,
    needs: ['Tests: 2 tests fail at 1e451a3.'],
    parts: [part('tests', 'todo', { needed: true, blocks: true })],
    changes: [own('a', 9, null), change('b', 9, null), own('c', null, 'its review has not rated it')],
    improving: [{ item: 'a', title: 'Change a', state: 'branch', key: 'yolo:raise:proof:2026-11-24', yours: false }],
  }
  const card = cardOf(shown)
  assert.deepEqual(card.changes.map(({ item, state, tone }) => [item, state, tone]), [['a', 'Would merge', 'ok'], ['b', 'Waits for readiness', 'quiet'], ['c', 'Not rated', 'quiet']])
  assert.equal(card.changes[0]!.tip.startsWith('It passes every rule, so the next pass tries to merge it.'), true)
  assert.deepEqual(card.blockers.map(({ key, count }) => [key, count]), [['part:tests', 1], ['unrated', 1]])
  assert.deepEqual([card.verdict.kind, card.verdict.text, card.verdict.tone], ['merges', 'Merges only work to improve it: 1 of 3 can merge', 'warn'])
  // The block under it says the same of that work.
  assert.equal(improvingWork(project(shown), { on: true, waits: null, paused: false, setAside: new Set(), live: true })?.rows[0]?.state, 'Waiting to land')

  // With no part to name, the line that says the project is not ready counts the same ones.
  assert.deepEqual(cardOf({ ...shown, parts: [] }).blockers.map(({ key, count }) => [key, count]), [['not-ready', 1], ['unrated', 1]])

  // The setting that holds the project holds the same ones.
  const named = cardOf({ ...shown, holds: ['testsPass'] }, { rules: { lowestRate: 8, testsPass: true } })
  assert.deepEqual(named.changes.map(({ state }) => state), ['Would merge', 'Tests failing', 'Not rated'])
  assert.deepEqual(named.blockers.map(({ key, count }) => [key, count]), [['setting:testsPass', 1], ['unrated', 1]])
  assert.equal(named.verdict.text, 'Merges only work to improve it: 1 of 3 can merge')

  // What holds every merge holds this work too, and with none of it ready the card holds them all.
  for (const [context, state] of [[{ waits: 'work mode is off' }, 'Waits for work mode'], [{ paused: true }, 'Paused']] as const) {
    const held = cardOf(shown, context)
    assert.deepEqual([held.changes[0]!.state, held.blockers[0]!.count, held.verdict.text], [state, 3, 'Merging nothing: 0 of 3 can merge'])
  }
  assert.equal(cardOf({ ...shown, changes: [change('b', 9, null)] }).verdict.text, 'Merging nothing: 0 of 1 can merge')
})

test("proof work waits for Hobkin's own checks, said once whatever each one waits for", () => {
  const waits = (what: string) => `it is proof work, which lands once Hobkin's own checks pass: ${what}`
  const card = cardOf({ changes: [change('a', null, waits('Hobkin checks it on its next pass')), change('b', null, waits('its test checks/b.test.ts fails at this commit'))] })
  assert.deepEqual(card.changes.map(({ state, tone }) => [state, tone]), [['Waits for checks', 'quiet'], ['Waits for checks', 'quiet']])
  assert.match(card.changes[1]!.tip, /its test checks\/b\.test\.ts fails at this commit\./)
  assert.deepEqual(card.blockers.map(({ key, text, count, press }) => [key, text, count, press]), [['proof', "Proof work lands once Hobkin's own checks pass", 2, null]])
  assert.equal(card.blockers[0]!.detail, "It is proof work, which lands once Hobkin's own checks pass: Hobkin checks it on its next pass.")
})

test("a change's row carries its review's five numbers when it is rated, and always says where its ratings stand", () => {
  const answer = (score: number) => ({ score, evidence: 'Seen.' })
  const head = 'a'.repeat(40)
  const needs = [{ kind: 'bug-fix', scores: { coverage: answer(9), proof: answer(9), safety: answer(9), rollback: answer(9) }, rate: 8.4, head, by: 'change-review' }]
  const shown = project({ changes: [change('a', 8.4, null), change('b', 7, null)] })
  const rated = { state: 'rated' as const, text: 'Rated at aaaaaaa: 8.4.', rate: 8.4, head }
  const card = projectCard(shown, read(shown), new Map([['a', { head, needs, rating: rated }]]))
  const by = Object.fromEntries(card.changes.map(({ item, rating }) => [item, rating.text]))
  assert.equal(by.a?.endsWith('9 9 9 \u2013 9'), true)
  assert.equal(by.b, 'Rating not reported')
  assert.match(card.changes[0]!.tip, /^It passes every rule.*Review: /)
})

test('readiness reads as one line: what is not done, and when it was checked', () => {
  const shown = project({ parts: [part('tests', 'done'), part('deploy', 'todo'), part('errors', 'user', { action: 'x' })] })
  assert.equal(readinessLine(shown, read(shown).readiness), 'Readiness: 1 waiting on you, 1 to do, checked Sat, Nov 21, 14:09')
  const branch = project({ parts: [part('logs', 'pr', { item: 'l1' })] })
  assert.equal(readinessLine(branch, read(branch).readiness), 'Readiness: 1 waiting to merge, checked Sat, Nov 21, 14:09')
  const bare = project({ checkedAt: null })
  assert.equal(readinessLine(bare, read(bare).readiness), 'Readiness: not checked yet')
})
