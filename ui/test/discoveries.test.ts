import assert from 'node:assert/strict'
import test from 'node:test'
import { keyLabel } from '../src/lib/platform.ts'
import { observeTips, type TipContext } from '../src/features/discovery/observe.ts'
import { TipSession } from '../src/features/discovery/session.ts'
import { featureLessons as lessons, lessons as allLessons, shortcutLesson } from '../src/features/discovery/lessons.ts'
import { KEY_LIST } from '../src/app/key-list.ts'

const context: TipContext = { screen: 'routines' }
const projects = ['one', 'two', 'three'].map(slug => ({ slug, state: 'chosen' as const }))
const runs = ['one', 'two'].map(id => ({ id, title: '', state: 'running', work: { slug: id } }))
const spread = { ...context, projects, runs, screen: 'work' }
const dream = { scheduleId: 'daily/dream', outcome: 'completed', body: 'Discovery: world' }

test('a lesson requires an occurrence; a dream can choose but not create one', () => {
  assert.equal(Object.keys(lessons).length, 30)
  assert.deepEqual(observeTips({ ...context, reports: [dream] }), [])
  for (const incomplete of [{ projects }, { runs }, { projects: projects.slice(0, 2), runs }]) {
    assert.ok(!observeTips({ ...spread, projects: [], runs: [], ...incomplete }).some(x => x.lesson === 'world'))
  }
  const [chosen] = observeTips({ ...spread, reports: [dream] })
  assert.equal(chosen?.lesson, 'world'); assert.equal(chosen?.dream, true)
  assert.equal(observeTips({ ...spread, runs: runs.toReversed() }).find(x => x.lesson === 'world')?.key, chosen?.key)
})

test('the approved lessons can each win on matching evidence, not just be found in search', () => {
  const change = { key: 'one:fix', slug: 'one', item: 'fix', head: 'abcd', branch: 'fix', size: { lines: 400, files: 3 }, scoring: { scores: [{ score: 5, evidence: 'needs a rollback check' }] } }
  const facts: TipContext = { ...spread, changes: [change as NonNullable<TipContext['changes']>[number]], codeProjects: ['one'],
    runs: [{ ...runs[0]!, work: { slug: 'one', item: 'fix' } }, runs[1]!], project: 'one', board: true, widget: 'disk',
    helper: 'helper', proof: 'broken', proofTraceLength: 2, schedule: 'watch', skillRun: 'run', report: 'r1', catchUp: 'r1', typedAnswer: 'q',
    decision: 'd', models: true, researcher: 'experiment' }
  const sample: TipContext[] = ['home', 'work', 'project', 'memory', 'settings', 'integrations'].map(screen => ({ ...facts, screen }))
  sample.push({ screen: 'memory', local: [{ lesson: 'memory', key: 'editable' }, { lesson: 'expiry', key: 'editable' }] })
  for (const screen of ['canvas', 'home']) sample.push({ screen, canvas: { kind: 'drawing', open: true, revision: 1, url: 'https://example.com/drawing', title: null } })
  sample.push({ screen: 'canvas', canvas: { open: true, url: 'http://localhost:9000', title: null } })
  for (const lesson of ['story', 'origin', 'review-pass', 'compare-runs'] as const) sample.push({ screen: 'review', local: [{ lesson, key: 'mounted-feature' }] })
  const winners = new Set(sample.flatMap(scene => observeTips(scene).map(({ lesson }) => {
    const cards = observeTips({ ...scene, reports: [{ ...dream, body: 'Discovery: ' + lesson }] })
    return new TipSession([], []).observe(cards, true)?.lesson
  })))
  assert.deepEqual([...winners].sort(), Object.keys(lessons).sort())
})

test('shortcut opportunities use catalog bindings and screen eligibility', () => {
  const entry = (keys: string, where?: string) => KEY_LIST.find(k => k.keys === keys && (!where || k.where === where))!
  const focus = shortcutLesson(entry('⌘L'))
  const proofSearch = shortcutLesson(entry('/'))
  const stack = shortcutLesson(entry('⇧S'))
  const home = observeTips({ screen: 'home', shortcuts: true })
  const proof = observeTips({ screen: 'proof', shortcuts: true })
  assert.equal(new TipSession([], []).observe(home, true)?.lesson, focus)
  assert.ok(proof.some(o => o.lesson === proofSearch))
  assert.ok(!home.some(o => o.lesson === proofSearch || o.lesson === stack))
  assert.ok(!proof.some(o => o.lesson === stack))
  for (const binding of KEY_LIST) assert.ok(allLessons[shortcutLesson(binding)].text.includes(keyLabel(binding.keys)))
})

test('independently using a feature first suppresses it without an exposure', () => {
  const options = observeTips({ screen: 'integrations' })
  const s = new TipSession([], ['integrations'])
  assert.equal(s.observe(options, true), null)
  assert.equal(s.seen.size, 0)
  assert.equal(new TipSession([], []).observe(options, true)?.lesson, 'integrations')
})

test('following Try it on the prompted change is not independent use; trying another change is', () => {
  const session = new TipSession([], [])
  const card = session.observe([{ lesson: 'try-it', key: 'revision-one', subject: 'first-change' }], true)!
  session.end(card)

  session.practice('try-it', 'first-change')
  assert.equal(session.used.has('try-it'), false)
  session.practice('try-it', 'second-change')
  assert.equal(session.used.has('try-it'), true)
})

test('busy observations and losers are spent; expiry and stale callbacks cannot advance the teacher', () => {
  const s = new TipSession([], [])
  const opportunities = observeTips(spread)
  assert.equal(s.observe(opportunities, false), null)
  assert.equal(s.observe(opportunities, true), null)
  const [a, b] = opportunities
  assert.ok(a && b)
  const shown = s.observe([{ ...a, key: 'new' }, { ...b, key: 'other' }], true)!
  assert.ok(shown); assert.equal(s.observe([shown, { ...b, key: 'during' }], true), shown)
  s.end(shown)
  assert.equal(s.observe([{ ...b, key: 'during' }, { ...b, key: 'other' }], true), null)
  const later = s.observe([{ ...b, key: 'later' }], true)!
  s.end(shown); assert.equal(s.current, later)
  s.practice(later.lesson); assert.equal(s.current, later)
  s.end(later)
  assert.equal(s.observe([{ ...later, key: 'independent' }, { ...shown, key: 'again' }], true), null)
})
