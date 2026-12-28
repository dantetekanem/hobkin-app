import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { readVerification, type PropertyEvidence } from 'hobkin/src/cli/work/verification/evidence.mjs'
import { deployOf } from '#shared/review/assessment.ts'
import type { ReviewTarget } from '#shared/review/ids.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import { Assessments, assessmentFolder } from '../src/review/assessment.ts'
import { overlayPropertySummary, reviewPropertyChecks } from '../src/review/property-verification.ts'
import { Reviews } from '../src/review/reviews.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

const SAMPLE = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const SAMPLE_FILES = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8')) as ReviewFileContents[]
const TARGET: ReviewTarget = { kind: 'change', slug: 'shop', item: '4f2c' }

function miniRepo(t: TestContext) {
  const root = temporaryDirectory(t)
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=main')
  writeFileSync(join(repo, 'app.ts'), 'export const value = 1\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'base')
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(repo, 'app.ts'), 'export const value = 2\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'head1')
  const head1 = git('rev-parse', 'HEAD')
  writeFileSync(join(repo, 'app.ts'), 'export const value = 3\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'head2')
  const head2 = git('rev-parse', 'HEAD')
  return { root, repo, base, head1, head2 }
}

function minimalReview(base: string, head: string): Review {
  return {
    ...SAMPLE,
    id: 'change:shop:4f2c',
    change: { ...SAMPLE.change, title: 'Update value', project: 'shop', item: '4f2c', base, head, branch: 'hobkin/4f2c' },
    notices: [],
  }
}

function writeCompletedArtifacts(root: string, target: ReviewTarget, base: string, head: string, opts: { graphHead?: string; propertyChecks?: PropertyEvidence[]; deploy?: 'safe' | 'risky' | null; carriedFrom?: string } = {}) {
  const folder = assessmentFolder(root, target, head)
  mkdirSync(folder, { recursive: true })
  const graphHead = opts.graphHead ?? head
  const deploy = opts.deploy === undefined ? 'safe' : opts.deploy
  writeFileSync(
    join(folder, 'graph.json'),
    JSON.stringify({
      schema: 'review-graph/1',
      range: `${base}..${graphHead}`,
      base,
      head: graphHead,
      test_evidence_version: 1,
      model_checks: [],
      ...(opts.propertyChecks ? { property_checks: opts.propertyChecks } : {}),
      runs: [{ kind: 'baseline', command: 'bun test', condition_state: 'default', seconds: 0.1, tests: ['app.test.ts'], exit_code: 0, outcome: 'passed', failed: [] }],
      nodes: [
        {
          id: 'n1',
          kind: 'function',
          symbol: 'value',
          path: 'app.ts',
          lines: [1, 1],
          change: 'modified',
          level: { current: deploy === 'risky' ? 'high' : 'safe' },
          critical: false,
          facts: { proof: { value: 'lifecycle-observed', evidence: 'proven' } },
          runs: [],
        },
      ],
      edges: [],
      coverage: { truncated: false, notes: [] },
    }),
  )
  writeFileSync(
    join(folder, 'units.json'),
    JSON.stringify({
      schema: 'review-units/1',
      map: 'node-level',
      attention: { units: 1, reading_minutes: 1 },
      units: [
        {
          id: 'u1',
          title: 'Updates value',
          level: deploy === 'risky' ? 'high' : 'safe',
          critical: false,
          nodes: ['n1'],
          grouping: 'single',
          story_order: 1,
          where: 'app.ts',
          what: 'Updates value.',
          code: [],
          facts: {
            effect: { value: 'behaviour', evidence: '' },
            proof: { value: 'lifecycle-observed', evidence: '' },
            exposure: { value: 'everyone', evidence: '' },
            undo: { value: 'rollback', evidence: '' },
          },
          why_level: [],
          would_change: [],
          watch: 'not assessed',
          questions: [],
          reading_minutes: 1,
        },
      ],
    }),
  )
  writeFileSync(
    join(folder, 'story.md'),
    [
      '# Update value',
      '',
      '## Opening',
      '',
      deploy === 'risky'
        ? '**Risky to deploy.** Breaks caller.'
        : '**Safe to deploy.** Every part is shown to work, or cannot break anything.',
      '',
      '**Level: safe.** No suggestion would change it. Reading time: about 1 minute.',
      '',
      '## Conclusion',
      '',
      deploy === 'risky' ? '**Verdict: risky to deploy** (high).' : '**Verdict: safe to deploy** (safe).',
      '',
      '**Proof:** Test commands: `bun test` (baseline, the requested tests passed).',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(folder, 'summary.json'),
    JSON.stringify({
      range: { base, head },
      level: deploy === 'risky' ? 'high' : 'safe',
      critical: false,
      needsYou: deploy === 'risky' ? 1 : 0,
      worthALook: 0,
      safe: deploy === 'risky' ? 0 : 1,
      storyBy: 'model',
      at: '2026-12-14T21:00:00.000Z',
      deploy,
      why: deploy === 'risky' ? 'Breaks caller.' : 'Every part is shown to work, or cannot break anything.',
      ...(opts.carriedFrom ? { carried: { from: opts.carriedFrom, why: 'Only docs changed.', tests: 1 } } : {}),
    }),
  )
}

test('reviewPropertyChecks enforces exact full git SHA, catches read failures, and works read-only with real readVerification', (t) => {
  const root = temporaryDirectory(t)
  const fullSha = 'a'.repeat(40)
  const sha256 = 'b'.repeat(64)
  let called = 0
  const logged: string[] = []

  assert.deepEqual(
    reviewPropertyChecks(
      { slug: 'shop', head: fullSha.slice(0, 12) },
      {
        data: () => root,
        read: () => {
          called += 1
          return [{ id: 'retry', state: 'violated' }]
        },
      },
    ),
    [],
  )
  assert.equal(called, 0, 'short SHA must never call readVerification')

  assert.deepEqual(
    reviewPropertyChecks(
      { slug: null, head: fullSha },
      {
        data: () => root,
        read: () => {
          called += 1
          return [{ id: 'retry', state: 'violated' }]
        },
      },
    ),
    [],
  )
  assert.equal(called, 0, 'missing project slug must never call readVerification')

  assert.deepEqual(
    reviewPropertyChecks(
      { slug: 'shop', head: sha256 },
      {
        data: () => root,
        read: (_root, slug, head) => {
          assert.equal(slug, 'shop')
          assert.equal(head, sha256)
          return [{ id: 'retry', state: 'violated', durationMs: 15 }]
        },
      },
    ),
    [{ id: 'retry', state: 'violated', durationMs: 15 }],
  )

  assert.deepEqual(
    reviewPropertyChecks(
      { slug: 'shop', head: fullSha },
      {
        data: () => root,
        read: () => {
          throw new Error('corrupt store')
        },
        log: (line) => logged.push(line),
      },
    ),
    [],
  )
  assert.equal(logged.length, 1)
  assert.match(logged[0]!, /corrupt store/)

  // Real readVerification against empty temp home returns empty without writing anything.
  assert.deepEqual(reviewPropertyChecks({ slug: 'shop', head: fullSha }, { data: () => root, read: readVerification }), [])
})

test('overlayPropertySummary withholds safe on confirmed violation without triggering risky, never makes pending/errors green, and keeps passed separate', () => {
  const safe = {
    level: 'safe' as const,
    critical: false,
    needsYou: 0,
    worthALook: 0,
    safe: 1,
    storyBy: 'model' as const,
    at: '2026-12-14T21:00:00.000Z',
    deploy: 'safe' as const,
    why: 'Every part is shown to work, or cannot break anything.',
  }

  const violated = overlayPropertySummary(safe, [{ id: 'retry', state: 'violated' }])
  assert.equal(violated.deploy, null)
  assert.equal(deployOf(violated), null, 'confirmed violation must not flip deploy to risky (no automatic fixes) or stay green safe')
  assert.match(violated.why ?? '', /confirmed violation.*retry/i)

  const pending = overlayPropertySummary(safe, [{ id: 'retry', state: 'pending' }, { id: 'auth', state: 'unavailable' }])
  assert.equal(pending.deploy, 'safe', 'pending/unavailable does not fabricate a violation')
  assert.match(pending.why ?? '', /unavailable.*pending.*not passing/i)

  const passed = overlayPropertySummary({ ...safe, deploy: null, why: 'Tests did not run.' }, [{ id: 'retry', state: 'passed' }])
  assert.equal(passed.deploy, null, 'passed property never turns an unrun review green')
  assert.equal(passed.why, 'Tests did not run.')
})

test('Assessments overlays live exact-head property evidence across status, read, and present without leaking across carried heads or into tests/models', (t) => {
  const { root, repo, base, head1, head2 } = miniRepo(t)
  writeCompletedArtifacts(root, TARGET, base, head1)

  const evidenceByHead = new Map<string, PropertyEvidence[]>()
  const assessments = new Assessments({
    root,
    repoOf: () => repo,
    run: async () => assert.fail('must not re-run review'),
    propertyEvidence: (_target, head) => evidenceByHead.get(head) ?? [],
  })

  // 1) Initially no property evidence -> clean safe review, no property notices.
  assert.equal(assessments.status(TARGET, head1, base).summary?.deploy, 'safe')
  const cleanPresented = assessments.present(TARGET, minimalReview(base, head1))
  assert.ok(cleanPresented)
  assert.equal(cleanPresented.notices.some((n) => /property/i.test(n)), false)

  // 2) Live exact-head violation arrives later -> immediately reflected in status, read, and present with zero LLM calls!
  evidenceByHead.set(head1, [{ id: 'retry', state: 'violated', durationMs: 44 }])
  const violatedStatus = assessments.status(TARGET, head1, base)
  assert.equal(violatedStatus.summary?.deploy, null)
  assert.match(violatedStatus.summary?.why ?? '', /confirmed violation.*retry/i)

  const violatedRead = assessments.read(TARGET, head1, base)
  assert.ok(violatedRead)
  assert.equal(violatedRead.summary.deploy, null)
  assert.match(violatedRead.story, /\*\*Properties:\*\* .*`retry`/)
  assert.match(violatedRead.story, /\*\*No deployment verdict\.\*\*/)

  const violatedPresented = assessments.present(TARGET, minimalReview(base, head1))
  assert.ok(violatedPresented)
  assert.ok(violatedPresented.notices.some((n) => /confirmed violation.*retry/i.test(n)))
  assert.deepEqual(violatedPresented.models ?? [], [], 'property verification stays out of TLA+ models')
  assert.deepEqual(
    violatedPresented.nodes.filter((n) => n.kind === 'test'),
    cleanPresented.nodes.filter((n) => n.kind === 'test'),
    'property verification stays completely separate from test nodes',
  )

  // 3) Pending/stalled/interrupted/unavailable states are shown visibly as not passing, never green.
  evidenceByHead.set(head1, [{ id: 'retry', state: 'stalled' }, { id: 'drain', state: 'interrupted' }])
  const stalledStatus = assessments.status(TARGET, head1, base)
  assert.equal(stalledStatus.summary?.deploy, 'safe')
  assert.match(stalledStatus.summary?.why ?? '', /stalled.*interrupted.*not passing/i)
  const stalledPresented = assessments.present(TARGET, minimalReview(base, head1))
  assert.ok(stalledPresented?.notices.some((n) => /not passing/i.test(n)))

  // 4) Carried review at head2 (graph.head === head1) must NEVER inherit head1's persisted property violation!
  writeCompletedArtifacts(root, TARGET, base, head2, {
    graphHead: head1,
    propertyChecks: [{ id: 'retry', state: 'violated' }],
    carriedFrom: head1,
  })
  // The carry copied the rendered story as well as the graph, including the old verdict.
  writeFileSync(join(assessmentFolder(root, TARGET, head2), 'story.md'), violatedRead.story)
  const offlineAssessments = new Assessments({
    root,
    repoOf: () => repo,
    run: async () => assert.fail('must not run'),
  })
  assert.equal(offlineAssessments.status(TARGET, head2, base).summary?.deploy, 'safe')
  const carried = offlineAssessments.read(TARGET, head2, base)
  assert.ok(carried)
  assert.doesNotMatch(carried.story, /confirmed violation|`retry`/i)
  assert.match(carried.story, /\*\*Safe to deploy\.\*\*/)
  const carriedPresented = offlineAssessments.present(TARGET, minimalReview(base, head2))
  assert.ok(carriedPresented)
  assert.equal(carriedPresented.notices.some((n) => /retry/i.test(n)), false, 'stale carried graph property_checks must never leak onto head2')
})

test('confirmed property violation never triggers automatic fixRisk via settleRisk, preserves manual verdicts, and surfaces notices before Change Review completes', async (t) => {
  const { root, repo, base, head1 } = miniRepo(t)
  writeCompletedArtifacts(root, TARGET, base, head1)
  const store = reviewStore(root)
  const review = minimalReview(base, head1)
  store.write(TARGET, review, SAMPLE_FILES)

  const workActions: string[] = []
  const assessments = new Assessments({
    root,
    repoOf: () => repo,
    run: async () => assert.fail('must not run'),
    propertyEvidence: (_target, head) => (head === head1 ? [{ id: 'retry', state: 'violated' }] : []),
  })

  const reviews = new Reviews({
    assessments,
    store,
    sources: {
      change: {
        head: async () => head1,
        start: async () => base,
        read: async () => {
          throw new Error('unused')
        },
      },
      pull: {
        head: async () => null,
        read: async () => {
          throw new Error('unused')
        },
      },
    },
    head: () => head1,
    card: () => ({ landing: 'merge', yes: 'Merge into main', branch: 'hobkin/4f2c', pr: null, scores: null, hobkinNeeds: null, stack: null }),
    ownWork: () => ({ at: 'finished', head: head1, left: null, held: null }),
    work: () => ({
      async workAction(action) {
        workActions.push(action)
        return { ok: true, message: 'Hobkin merged it.' }
      },
    }),
  })

  await reviews.prepare('change:shop:4f2c', { changeReview: false })
  await reviews.settleRisk('change:shop:4f2c')
  assert.deepEqual(workActions, [], 'confirmed property violation must NEVER trigger automatic fixRisk')

  // Manual/explicit user verdict still previews and dispatches normally (explicit decisions preserved).
  const preview = await reviews.preview('change:shop:4f2c', 'approve-merge', '', head1, true)
  assert.equal(preview.verdict, 'approve-merge')
  await reviews.verdict('change:shop:4f2c', 'approve-merge', '', preview.confirm, head1, true)
  assert.equal(workActions.some((action) => action === 'merge'), true, 'explicit manual merge decision must remain available')

  // Also test before Change Review is ready: notices still surface exact-head property status.
  const emptyRoot = temporaryDirectory(t)
  const emptyStore = reviewStore(emptyRoot)
  emptyStore.write(TARGET, review, SAMPLE_FILES)
  const pendingAssessments = new Assessments({
    root: emptyRoot,
    repoOf: () => repo,
    run: async () => assert.fail('must not run'),
    propertyEvidence: (_target, head) => (head === head1 ? [{ id: 'retry', state: 'running' }] : []),
  })
  const pendingReviews = new Reviews({
    assessments: pendingAssessments,
    store: emptyStore,
    sources: {
      change: {
        head: async () => head1,
        start: async () => base,
        read: async () => {
          throw new Error('unused')
        },
      },
      pull: {
        head: async () => null,
        read: async () => {
          throw new Error('unused')
        },
      },
    },
    head: () => head1,
    card: () => null,
    work: () => ({ async workAction() { return {} } }),
  })
  await pendingReviews.lookAgain('change:shop:4f2c')
  await pendingReviews.prepare('change:shop:4f2c', { changeReview: false })
  const opened = pendingReviews.get('change:shop:4f2c')
  assert.ok(opened.review.notices.some((n) => /running.*retry.*not passing/i.test(n)))
})
