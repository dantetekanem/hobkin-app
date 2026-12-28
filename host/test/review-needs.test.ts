import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewNeeds } from '#shared/review/needs.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import { assessmentFolder, Assessments } from '../src/review/assessment.ts'
import type { GhOutcome } from '../src/review/gh.ts'
import { engineNeeds, monitoringLines, withHobkinRate } from '../src/review/ratings.ts'
import { Reviews } from '../src/review/reviews.ts'
import { reviewStore } from '../src/review/store.ts'
import { recordUsage } from '../src/review/usage.ts'
import { hobkinNeedsOf } from '../src/work.ts'
import { temporaryDirectory } from './support.ts'

const HEAD = 'c'.repeat(40)
const answer = (score: number, evidence = 'A line the Reviewer wrote.') => ({ score, evidence })
const ENGINE_NEEDS = {
  kind: 'bug-fix',
  missing: 'A test of the empty cart.',
  scores: { coverage: answer(8), proof: answer(7, 'revert runs fail. Capped at 7: the change added no test.'), safety: answer(6), visibility: answer(7), rollback: answer(9) },
  head: HEAD,
  by: 'change-review',
  monitoring: 'given',
}

test("the change review's ratings take Hobkin's general rate and floors by Hobkin's own formula, and only what it needs is there", () => {
  const rated = engineNeeds({ needs: ENGINE_NEEDS })!

  assert.deepEqual(rated, { kind: 'bug-fix', scores: ENGINE_NEEDS.scores, missing: 'A test of the empty cart.', rate: 7.4, floors: [{ name: 'safety', score: 6, needs: 8 }], head: HEAD, by: 'change-review', monitoring: 'given' })
  // No monitoring known: no visibility, so no general rate; the floors of the four there still hold.
  const { visibility: _visibility, ...four } = ENGINE_NEEDS.scores
  const unknown = engineNeeds({ needs: { ...ENGINE_NEEDS, scores: four, monitoring: 'unknown' } })!
  assert.deepEqual([unknown.rate, unknown.floors, Object.keys(unknown.scores)], [undefined, [{ name: 'safety', score: 6, needs: 8 }], ['coverage', 'proof', 'safety', 'rollback']])
  // Not rated: nothing is made up.
  for (const graph of [{}, { needs: null }, { needs: { ...ENGINE_NEEDS, head: 'abc' } }, null]) assert.equal(engineNeeds(graph), undefined, JSON.stringify(graph))
  assert.equal(withHobkinRate({ scores: {}, head: HEAD, by: 'change-review' }).rate, undefined)
})

// ───────────────────────── What would raise a score, and whose rule set it, on the way to Work (spec 106) ─────────────────────────

const ITEM = { do: 'Add a test that calls total([]) and expects 0.', why: 'No test runs the empty cart.', gain: 2, effort: 'small' }
/** An item as the engine writes it: with marks of its own that Work is not sent. */
const raise = (at: string, more: object = {}) => ({ at, ...ITEM, by: 'reviewer', ...more })
const PARTS = [
  { id: 'n1', path: 'src/total.ts', lines: [10, 20], changed_lines: [14, 15], change: 'modified' },
  { id: 'n2', path: 'db/migrate/1_add.rb', lines: [3, 9], changed_lines: [], change: 'added' },
  { id: 'n3', path: 'src/gone.ts', lines: [5, 8], changed_lines: [], change: 'removed' },
  { id: 'n4', path: `src/${'deep/'.repeat(70)}total.ts`, lines: [1, 2], changed_lines: [1], change: 'modified' },
]
const withItems = (items: unknown, nodes: unknown = PARTS) => {
  const scores = { ...ENGINE_NEEDS.scores, coverage: { ...answer(5), items } }
  return engineNeeds({ nodes, needs: { ...ENGINE_NEEDS, scores } })!.scores.coverage!
}

test('what would raise a score goes with it at a line anyone can open, and what has no line at the commit as the project', () => {
  const placed = (at: string, nodes?: unknown) => withItems([raise(at)], nodes).items?.[0]?.at
  assert.deepEqual(withItems([raise('n1', { lifts: { most: 3, why: 'x' } })]).items, [{ at: 'src/total.ts:14', ...ITEM }], 'at its first changed line')
  assert.equal(placed('n2'), 'db/migrate/1_add.rb:3', 'else its first')
  assert.equal(placed('src/total.ts:15'), 'src/total.ts:15')
  assert.equal(placed('project'), 'project')
  assert.equal(placed('n3'), 'project', 'a removed part has its lines at the base')
  assert.equal(placed('n4'), 'project', 'a place too long to keep')
  assert.equal(placed('n9'), 'project', 'a part the graph lacks')
  assert.equal(placed('../../etc/passwd:3'), 'project')
  assert.equal(placed('n1', null), 'project', 'a graph with no parts')
})

test('at most five items go with a score, one that does not hold is left out, and a score with none says nothing of them', () => {
  assert.equal(withItems(Array.from({ length: 7 }, () => raise('n1'))).items?.length, 5)
  const wrong = [{ do: ' ' }, { why: 7 }, { gain: 0 }, { gain: 2.5 }, { gain: 10 }, { effort: 'huge' }]
  const broken = [null, 'x', ...wrong.map((more) => raise('n1', more))]
  assert.deepEqual(withItems([...broken, raise('n2')]).items?.map(({ at }) => at), ['db/migrate/1_add.rb:3'])
  assert.equal(withItems([raise('n1', { do: 'One\nline.' })]).items?.[0]?.do, 'One line.')
  for (const none of [undefined, [], broken, 'x']) assert.equal('items' in withItems(none), false)
})

test('a score a rule set says so, and only by that very mark', () => {
  const marked = (byRule: unknown) => {
    const scores = { ...ENGINE_NEEDS.scores, visibility: { ...answer(3), byRule } }
    return engineNeeds({ needs: { ...ENGINE_NEEDS, scores } })!.scores.visibility!
  }
  assert.equal(marked(true).byRule, true)
  for (const other of [undefined, false, 'true', 1]) assert.equal('byRule' in marked(other), false, String(other))
})

test("Hobkin's own scores are named as Hobkin's, with what is still missing and the commit they were made at", () => {
  const review = { kind: 'feature', rate: 8.2, scores: { coverage: answer(9), proof: answer(8), safety: answer(9), visibility: answer(7), rollback: answer(8) }, floors: [], missing: 'A request test.', head: HEAD, stale: false }

  const needs = hobkinNeedsOf({ slug: 'shop', item: 'a1', title: 'A', review })

  assert.deepEqual(needs, { kind: 'feature', scores: review.scores, missing: 'A request test.', rate: 8.2, floors: [], head: HEAD, by: 'hobkin' } satisfies ReviewNeeds)
  assert.equal(hobkinNeedsOf({ slug: 'shop', item: 'a1', title: 'A', review: null }), undefined)
})

test("the project's monitoring and way back, from Hobkin's readiness record, are the lines handed to the Reviewer", () => {
  const words = { errors: 'Error tracking', slowQueries: 'Slow queries', performance: 'Performance metrics', logs: 'Searchable logs', alerts: 'Alerts', rollback: 'Rollback', deploy: 'Deploy', tests: 'Tests' }
  const parts = {
    tests: { state: 'done', line: 'bin/rails test passes on main.' },
    errors: { state: 'done', line: 'Sentry gets every exception.' },
    alerts: { state: 'todo', line: 'No alert reaches the user.' },
    rollback: { state: 'done', line: 'Revert the merge and deploy: ten minutes.' },
  }

  assert.deepEqual(monitoringLines({ at: '2026-11-20T10:00:00.000Z', parts }, words), ['Error tracking: Sentry gets every exception.', 'Alerts: not in place: No alert reaches the user.', 'Rollback: Revert the merge and deploy: ten minutes.'])
  assert.equal(monitoringLines({ at: null, parts }, words), undefined, 'never recorded: nothing is known of it')
  assert.equal(monitoringLines(null, words), undefined)
})

const PART_WORDS = {
  errors: 'Error tracking', slowQueries: 'Slow queries', performance: 'Performance metrics', logs: 'Searchable logs', alerts: 'Alerts',
  rollback: 'Rollback', deploy: 'Deploy', tests: 'Tests',
}
const READ_AT = '2026-12-28T10:00:00.000Z'
/** The parts of a project no readiness run looked at, with what Hobkin found itself: its tests and its way back. */
const unread = { state: 'todo', line: 'Not checked yet.' }
const ownBar = {
  tests: { state: 'done', line: '3,944 tests and the type check pass at 1e451a3.', by: 'hobkin' },
  errors: unread, slowQueries: unread, performance: { state: 'doing', line: 'Its readiness run sets this up.' }, logs: unread, alerts: unread,
  rollback: { state: 'done', line: 'Reverting its last merge comes out clean.', by: 'hobkin' },
  deploy: unread,
}

test("a project's monitoring is known only once a readiness run recorded a part of it, whatever Hobkin found of its tests and its way back", () => {
  const lines = (more: object = {}) => monitoringLines({ at: READ_AT, parts: { ...ownBar, ...more } }, PART_WORDS)
  const tests = { ...ownBar.tests, recorded: true }
  assert.equal(lines(), undefined)
  assert.equal(lines({ tests, deploy: { state: 'done', line: 'Kamal, from main.', recorded: true } }), undefined, 'nor by a record of the rest')
  const said = { state: 'doing', line: 'A run is at work on it.' }
  assert.equal(lines({ tests, errors: said }), undefined, 'nor by what is said of a part no run recorded')

  const errors = { state: 'done', line: 'Sentry gets every exception.', recorded: true }
  assert.deepEqual(lines({ errors }), [
    'Error tracking: Sentry gets every exception.',
    'Slow queries: not checked yet.',
    'Performance metrics: not checked yet.',
    'Searchable logs: not checked yet.',
    'Alerts: not checked yet.',
    'Rollback: Reverting its last merge comes out clean.',
    'Deploy: not checked yet.',
  ])
  // An older Hobkin marks no part, so its lines say which were recorded.
  const { recorded: _recorded, ...unmarked } = errors
  assert.equal(lines({ errors: unmarked })?.[0], 'Error tracking: Sentry gets every exception.')
})

test('the Reviewer is told which monitoring the change itself puts in place, and a part the project has no use for is said as not needed', () => {
  const parts = {
    errors: { state: 'pr', line: 'Sentry in config/initializers/sentry.rb.', branch: 'hobkin/a1-sentry', item: 'a1', recorded: true },
    slowQueries: { state: 'done', line: 'It has no database.', notApplicable: true, recorded: true },
    performance: { state: 'doing', line: 'A timer on each job.', branch: 'hobkin/b2-timers', item: 'b2', recorded: true },
    alerts: { state: 'user', line: 'Add the Sentry key', branch: 'hobkin/a1-sentry', item: 'a1', recorded: true },
  }
  const told = (item?: string) => monitoringLines({ at: READ_AT, parts }, PART_WORDS, item)
  assert.deepEqual(told('a1'), [
    'Error tracking: this change puts it in place: Sentry in config/initializers/sentry.rb.',
    'Slow queries: not needed: It has no database.',
    'Performance metrics: not in place: A timer on each job.',
    'Alerts: this change puts it in place, once the user takes one step: Add the Sentry key',
  ])
  assert.deepEqual(told('b2')?.slice(0, 3), [
    'Error tracking: not in place: Sentry in config/initializers/sentry.rb.',
    'Slow queries: not needed: It has no database.',
    'Performance metrics: this change puts it in place: A timer on each job.',
  ])
  assert.equal(told()?.[0], 'Error tracking: not in place: Sentry in config/initializers/sentry.rb.', 'a change of no item puts nothing in place')
  assert.ok(monitoringLines({ at: READ_AT, parts: { errors: { ...parts.errors, line: 'x'.repeat(400) } } }, PART_WORDS, 'a1')![0]!.length <= 200)
})

/** A home with a review of the shop's change at HEAD, its change review finished with `graph`. */
function reviewed(t: TestContext, graph: object, card: () => { hobkinNeeds?: ReviewNeeds | null } | null = () => null, start?: string) {
  const root = temporaryDirectory(t)
  const target = { kind: 'change' as const, slug: 'shop', item: 'a1' }
  reviewStore(root).write(target, ({ change: { title: 'Round the totals', project: 'shop', head: HEAD, base: 'b'.repeat(40) }, files: [{ path: 'cart.rb' }] }) as unknown as Review, [])
  const folder = assessmentFolder(root, target, HEAD)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({ level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '2026-11-23T10:00:00.000Z' }))
  writeFileSync(join(folder, 'graph.json'), JSON.stringify(graph))
  const assessments = new Assessments({ root, run: async () => Promise.reject(new Error('not run here')), repoOf: () => null })
  const reviews = new Reviews({
    store: reviewStore(root),
    sources: { change: { head: async () => HEAD, ...(start ? { start: async () => start } : {}), read: async () => Promise.reject(new Error('no')) }, pull: { head: async () => null, read: async () => Promise.reject(new Error('no')) } },
    work: () => ({ workAction: async () => ({}) }),
    card: () => {
      const given = card()
      return given && { landing: 'merge', yes: '', branch: null, pr: null, scores: null, ...given }
    },
    head: () => HEAD,
    assessments,
    now: () => Date.parse('2026-11-24T10:00:00.000Z'),
  })
  t.after(() => reviews.close())
  return Object.assign(reviews, { root, folder, assessments })
}

test("a review's status and row carry its ratings, the commit they were made at and Hobkin's rate and floors", (t) => {
  const hobkins: ReviewNeeds = { kind: 'feature', scores: { coverage: answer(9) }, head: HEAD, by: 'hobkin' }
  const reviews = reviewed(t, { nodes: [], needs: ENGINE_NEEDS }, () => ({ hobkinNeeds: hobkins }))

  const status = reviews.status('change:shop:a1')
  const row = reviews.list().reviews.find((entry) => entry.id === 'change:shop:a1')

  const own = { ...engineNeeds({ needs: ENGINE_NEEDS })!, at: '2026-11-23T10:00:00.000Z' }
  assert.deepEqual(status.needs, [own, hobkins])
  assert.deepEqual(row?.needs, [own, hobkins])
})

test('proof coverage comes from an exact fresh native graph, not an ordinary rating or carried graph', (t) => {
  const base = 'b'.repeat(40)
  const proofCoverage = { spec: '_specs/001-state/spec.md', models: ['State.tla'], tests: ['state.test.ts'] }
  const needs = { ...ENGINE_NEEDS, proofCoverage }
  assert.equal(engineNeeds({ needs })?.proofCoverage, undefined, 'generic ratings are never receipt producers')
  const summary = { level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '2026-11-23T10:00:00.000Z', range: { base, head: HEAD } }
  for (const [graph, saved, expected] of [
    [{ base, head: HEAD, needs }, summary, proofCoverage],
    [{ base, head: HEAD, needs }, { ...summary, range: undefined }, undefined],
    [{ base, head: HEAD, needs, notRated: { tries: 1, why: 'partial' } }, summary, undefined],
    [{ base, head: HEAD, needs }, { ...summary, carried: { from: HEAD, why: 'carried', tests: 1 } }, undefined],
  ] as const) {
    const reviews = reviewed(t, graph)
    writeFileSync(join(reviews.folder, 'summary.json'), JSON.stringify(saved))
    assert.deepEqual(reviews.status('change:shop:a1').needs?.[0]?.proofCoverage, expected)
  }
})

test('a legacy baseline without a runner verdict cannot answer a review or publish grades, even at the exact range', (t) => {
  const target = { kind: 'change' as const, slug: 'shop', item: 'a1' }
  const base = 'b'.repeat(40)
  const run = { kind: 'baseline', tests: Array.from({ length: 24 }, (_, i) => `test/model${i}_test.rb`), failed: [], exit_code: 1, not_run: 'Could not find rack-3.2.9 (Bundler::GemNotFound).' }
  for (const graph of [{ runs: [run] }, { runs: [{ ...run, exit_code: 0, not_run: undefined }] }, { nodes: [{ runs: [{ ...run, not_run: undefined, failed: run.tests }] }] }]) {
    const { assessments, folder } = reviewed(t, { base, head: HEAD, needs: ENGINE_NEEDS, ...graph })
    writeFileSync(join(folder, 'summary.json'), JSON.stringify({ at: '2026-12-02', deploy: 'risky', why: 'Some tests failed.', range: { base, head: HEAD } }))
    writeFileSync(join(folder, 'story.md'), 'Some tests failed.')
    assert.equal(assessments.status(target, HEAD, base).state, 'idle')
    assert.equal(assessments.read(target, HEAD, base), null)
    assert.equal(assessments.needsOf(target, HEAD, base), null)
  }
})

test('what would raise a score goes to Work alone: a window, which has no place for it, is not sent it', (t) => {
  const scores = { ...ENGINE_NEEDS.scores, coverage: { ...answer(5), items: [raise('n1')] } }
  const reviews = reviewed(t, { nodes: PARTS, needs: { ...ENGINE_NEEDS, scores } })
  const kept = reviews.assessments.needsOf({ kind: 'change', slug: 'shop', item: 'a1' }, HEAD)!
  assert.equal(kept.scores.coverage?.items?.length, 1)
  for (const needs of [reviews.status('change:shop:a1').needs, reviews.list().reviews[0]?.needs]) {
    assert.deepEqual(needs, [{ ...kept, scores: { ...kept.scores, coverage: answer(5) } }])
  }
})

test('a replacement that has not reached its checkout cannot republish the previous grade', async (t) => {
  const target = { kind: 'change' as const, slug: 'shop', item: 'a1' }
  const base = 'b'.repeat(40)
  const { root, assessments } = reviewed(t, { base, head: HEAD, needs: ENGINE_NEEDS })
  assert.ok(assessments.needsOf(target, HEAD, base)?.rate)
  assessments.start({ target, head: HEAD, base, description: { source: 'none' } }, { again: true })
  assert.equal(assessments.needsOf(target, HEAD, base), null, 'waiting for the checkout')
  await assessments.settled()
  assert.equal(assessments.needsOf(target, HEAD, base), null, 'preparation failed')
  const restarted = new Assessments({ root, run: async () => { throw Error('unused') }, repoOf: () => null })
  assert.equal(restarted.needsOf(target, HEAD, base), null, 'restarting does not revive a superseded grade')
})

test('the graph must corroborate a summary that names the current range', t => {
  const target = { kind: 'change' as const, slug: 'shop', item: 'a1' }
  const base = 'b'.repeat(40)
  const { assessments, folder } = reviewed(t, { base: 'd'.repeat(40), head: HEAD, needs: ENGINE_NEEDS })
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({ at: '2026-12-02', deploy: 'safe', range: { base, head: HEAD } }))
  assert.equal(assessments.status(target, HEAD, base).state, 'idle')
  assert.equal(assessments.needsOf(target, HEAD, base), null)
})

test('a focused pass cannot publish a grade over a failed, skipped or unexecuted baseline', (t) => {
  const run = { kind: 'baseline', tests: ['focused_test.rb'], failed: [], outcome: 'passed', exit_code: 0 }
  for (const outcome of ['failed', 'passed-with-skips', 'skipped', 'setup-failed', 'inconclusive', 'not-run', 'passed']) {
    const { assessments } = reviewed(t, { base: 'b'.repeat(40), head: HEAD, runs: [{ ...run, tests: ['baseline_test.rb'], outcome, exit_code: outcome === 'passed' ? 0 : 1 }, run], needs: ENGINE_NEEDS })
    const target = { kind: 'change' as const, slug: 'shop', item: 'a1' }
    assert.equal(assessments.status(target, HEAD).state, 'ready', 'the assessment itself is complete')
    assert.equal(Boolean(assessments.needsOf(target, HEAD)?.rate), outcome === 'passed', outcome)
    assert.equal(Boolean(assessments.notRatedOf(target, HEAD)?.why), outcome !== 'passed', outcome)
  }
})

const sample = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const sampleFiles = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8')) as ReviewFileContents[]

test('a change review whose tests did not run holds back no verdict: a pull request is approved, and a finished change approved and merged', async (t) => {
  const { base, head } = sample.change
  const unrun = { kind: 'baseline', tests: ['test/cart_test.rb'], failed: [], outcome: 'not-run', exit_code: 1, not_run: 'Could not find rack-3.2.9 (Bundler::GemNotFound).' }
  for (const [id, verdict] of [['pr:acme/shop/482', 'approve'], ['change:shop:a1', 'approve-merge']] as const) {
    const root = temporaryDirectory(t)
    const target = targetOfReviewId(id)!
    reviewStore(root).write(target, sample, sampleFiles)
    const folder = assessmentFolder(root, target, head)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'summary.json'), JSON.stringify({ level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '2026-12-02T10:00:00.000Z', deploy: null, why: 'Baseline: tests did not run.', range: { base, head } }))
    writeFileSync(join(folder, 'graph.json'), JSON.stringify({ base, head, runs: [unrun] }))
    const assessments = new Assessments({ root, run: async () => Promise.reject(new Error('not run here')), repoOf: () => null })
    assert.ok(assessments.notRatedOf(target, head, base), 'its tests did not run, so it is not rated')
    const sent: unknown[][] = []
    const reviews = new Reviews({
      store: reviewStore(root),
      sources: { change: { head: async () => head, read: async () => Promise.reject(new Error('no')) }, pull: { head: async () => head, start: async () => base, read: async () => Promise.reject(new Error('no')) } },
      work: () => ({ workAction: async (...args: unknown[]) => (sent.push(args), { message: 'Hobkin merged it.' }) }),
      card: () => ({ landing: 'merge', yes: 'Merge it on this machine.', branch: null, pr: null }),
      gh: async (args): Promise<GhOutcome> => {
        // The pull request is still at the commit that was reviewed.
        if (!args.includes('--method') && args.at(-1) === 'repos/acme/shop/pulls/482') return { kind: 'done', stdout: JSON.stringify({ state: 'open', head: { sha: head }, base: { ref: 'main' } }) }
        if (args.includes('--method')) sent.push([args[args.indexOf('--method') + 1], args.find((arg) => arg.startsWith('repos/'))])
        return { kind: 'done', stdout: JSON.stringify({ html_url: 'https://github.com/acme/shop/pull/482#pullrequestreview-1' }) }
      },
      assessments,
      now: () => Date.parse('2026-12-02T11:00:00.000Z'),
    })
    t.after(() => reviews.close())

    const preview = await reviews.preview(id, verdict, '', head)
    const { message } = await reviews.verdict(id, verdict, '', preview.confirm, head)

    if (verdict === 'approve') {
      assert.equal(preview.post?.event, 'APPROVE')
      assert.equal(message, 'Posted to GitHub: https://github.com/acme/shop/pull/482#pullrequestreview-1')
      assert.deepEqual(sent, [['POST', 'repos/acme/shop/pulls/482/reviews']])
    } else {
      assert.equal(preview.lines[0], 'Merge it on this machine.')
      assert.equal(message, 'Hobkin merged it.')
      assert.deepEqual(sent, [['merge', 'shop', 'a1', { head }]])
    }
  }
})

test('a refused proof step with no test command yields no grades', (t) => {
  const why = 'the checkout has uncommitted changes.'
  const { assessments } = reviewed(t, { test_evidence_version: 1, runs: [], nodes: [{ facts: { proof: { evidence: `tests were not run: ${why}` } } }], needs: ENGINE_NEEDS })
  const target = { kind: 'change' as const, slug: 'shop', item: 'a1' }
  assert.equal(assessments.needsOf(target, HEAD), null)
  assert.match(assessments.notRatedOf(target, HEAD)?.why ?? '', /uncommitted/)
})

test('a changed stack base invalidates a same-head score on the card and in the list', async (t) => {
  const reviews = reviewed(t, { base: 'b'.repeat(40), head: HEAD, needs: ENGINE_NEEDS }, undefined, 'a'.repeat(40))
  const id = 'change:shop:a1'
  assert.equal(reviews.status(id).rating?.state, 'nothing', 'the current base is not yet verified')
  await reviews.lookAgain(id)
  assert.equal(reviews.status(id).stale, true)
  assert.equal(reviews.status(id).assessment?.state, 'idle')
  assert.equal(reviews.list().reviews.find(row => row.id === id)?.rating?.state, 'waits')
  assert.equal(reviews.status(id).needs, undefined)
})

test('reading a final graph before its summary is published does not permanently hide the rating', (t) => {
  const reviews = reviewed(t, { needs: ENGINE_NEEDS })
  const summary = join(reviews.folder, 'summary.json')
  renameSync(summary, summary + '.pending')
  assert.equal(reviews.status('change:shop:a1').rating?.state, 'waits')
  renameSync(summary + '.pending', summary)
  assert.equal(reviews.status('change:shop:a1').rating?.state, 'rated')
})

test("the list's line for a repository counts about how many tokens its reviews took this week", (t) => {
  const reviews = reviewed(t, { nodes: [] })
  recordUsage(reviews.folder, { pass: 'review', tier: 'high', model: 'a', at: '2026-11-23T09:00:00.000Z', input: 900_000, output: 100_000, cacheRead: 0, cacheWrite: 100_000, tokens: 1_100_000 })

  assert.deepEqual(reviews.list().repos, [{ project: 'shop', current: 0, waiting: 0, outdated: 0, builtThisWeek: 1, tokensThisWeek: 1_100_000 }])
})

test('a review whose change review gave no ratings is not rated, and says nothing made up', (t) => {
  const reviews = reviewed(t, { nodes: [] })

  assert.equal(reviews.status('change:shop:a1').needs, undefined)
})

test('engineNeeds preserves score facts and validates ProofDecision without trust, clamping forged eligible payloads to held', () => {
  const decision = {
    policyVersion: 1,
    candidate: { base: 'b'.repeat(40), head: HEAD },
    risk: 'unknown',
    proof: 'missing',
    eligibility: 'eligible',
    requirements: [{ id: 'proof:n1', summary: 'Demonstrate total', mandatory: true, state: 'unknown', evidenceIds: ['n1:proof'] }],
    evidenceIds: ['n1:proof'],
    blockingReasons: ['CI file pass is not revert-tested proof'],
    nextAction: 'Run local revert-tested proof.',
  }
  const rated = engineNeeds({
    needs: {
      ...ENGINE_NEEDS,
      scores: {
        ...ENGINE_NEEDS.scores,
        coverage: { ...answer(4), facts: ['n1:proof', '  ', 'test/total.test.js'] },
      },
      decision,
    },
  })!
  assert.deepEqual(rated.scores.coverage?.facts, ['n1:proof', 'test/total.test.js'])
  assert.equal(rated.decision?.eligibility, 'held', 'forged eligible without exception fails closed to held')
  assert.equal(rated.decision?.proof, 'missing')
  assert.equal(rated.decision?.risk, 'unknown')

  // Mismatched candidate head or bad policyVersion drops decision without trusting it.
  assert.equal(engineNeeds({ needs: { ...ENGINE_NEEDS, decision: { ...decision, candidate: { head: 'a'.repeat(40) } } } })?.decision, undefined)
  assert.equal(engineNeeds({ needs: { ...ENGINE_NEEDS, decision: { ...decision, policyVersion: 2 } } })?.decision, undefined)
})

test('a rating carried to a validated range still names the older commit that was scored', async (t) => {
  const from = 'd'.repeat(40)
  const hobkins: ReviewNeeds = { kind: 'feature', scores: { coverage: answer(9) }, head: 'e'.repeat(40), by: 'hobkin' }
  // Carried to HEAD: the change review's graph names the commit it was rated at, its summary where it came from.
  const base = 'b'.repeat(40)
  const reviews = reviewed(t, { base: '1'.repeat(40), head: from, nodes: [], needs: { ...ENGINE_NEEDS, head: from } }, () => ({ hobkinNeeds: hobkins }), base)
  writeFileSync(join(reviews.folder, 'summary.json'), JSON.stringify({ level: 'safe', critical: false, needsYou: 0, worthALook: 0, safe: 1, storyBy: 'model', at: '2026-11-23T10:00:00.000Z', range: { base, head: HEAD }, carried: { from, why: 'Only its start moved.', tests: 1 } }))
  await reviews.lookAgain('change:shop:a1')

  const status = reviews.status('change:shop:a1')
  const row = reviews.list().reviews.find((entry) => entry.id === 'change:shop:a1')

  const words = ['Rated at ddddddd, where this review was built, before it was carried to ccccccc.', 'Rated at eeeeeee; the change is at ccccccc now.']
  assert.deepEqual(status.needs?.map((needs) => [needs.head, needs.atOtherCommit]), [[from, words[0]], ['e'.repeat(40), words[1]]])
  assert.deepEqual(row?.needs?.map((needs) => needs.atOtherCommit), words)
})
