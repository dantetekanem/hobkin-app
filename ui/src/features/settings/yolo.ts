import type { YoloPart, YoloProject, YoloState } from '#shared/protocol/work.ts'
import type { ReviewNeeds } from '#shared/review/needs.ts'

/**
 * What the YOLO mode tile says (049-yolo-mode). The switch, the rate and each project's readiness are Hobkin's, read
 * from its work status. These are only the words.
 */

const LABELS: Record<string, string> = {
  tests: 'Tests',
  errors: 'Error tracking',
  slowQueries: 'Slow queries',
  performance: 'Performance metrics',
  logs: 'Searchable logs',
  alerts: 'Alerts',
  rollback: 'Rollback',
  deploy: 'Deploy',
  models: 'Models',
}
const NEEDED = ['tests', 'rollback', 'models']

/** A sample project's parts: every one done, but for the ones given. */
const sampleParts = (change: Record<string, Partial<YoloPart>> = {}): YoloPart[] =>
  Object.entries(LABELS).map(([name, label]): YoloPart => {
    const needed = NEEDED.includes(name)
    const part: Omit<YoloPart, 'blocks'> = { name, label, state: 'done', line: 'In place on the default branch.', needed, ...change[name] }
    return { ...part, blocks: needed && name !== 'models' && part.state !== 'done' }
  })

const SAMPLE_PR = 'https://github.com/acme/billing-api/pull/42'

const STEP_TAKEN = 'You took its step, "Verify the Sentry alert route", and the next check confirms it.'
const TESTS_FAIL = '2 tests fail at 77c1d0e: invoice totals round once, each receipt is sent once.'
const WORK_LEFT = 'it still has work left: The independent review still needs to cover the committed range.'

/** What the page draws with no host: a few projects, so what YOLO mode does on each, what holds it back, what raises it and each part can be seen. */
export const SAMPLE_YOLO: YoloState = {
  on: true,
  rate: 8,
  lowest: 6,
  highest: 10,
  ready: 2,
  waits: null,
  projects: [
    {
      slug: 'storefront',
      name: 'storefront',
      on: true,
      ready: true,
      needs: [],
      work: 'landed',
      checkedAt: '2026-11-18T16:20:00Z',
      parts: sampleParts({
        tests: { line: '1,284 tests and the type check pass at 5e1c0a7.', by: 'hobkin' },
        errors: { state: 'doing', line: STEP_TAKEN, action: 'sample-action' },
        alerts: { state: 'doing', line: STEP_TAKEN, action: 'sample-action' },
        rollback: { line: 'YOLO mode deploys nothing here, so a change is taken back by reverting it. Hobkin rehearsed that on the last merge, 5e1c0a7, in no checkout.', by: 'hobkin' },
        deploy: { state: 'user', line: 'Make space for the release build', action: 'sample-action' },
      }),
      ratings: {
        rated: 20,
        clear: 4,
        criteria: [
          {
            name: 'visibility',
            needs: 7,
            missed: 17,
            average: 3.1,
            asks: [{ do: 'Log each order sync with its job name and how many orders it sent', why: 'A sync that stops halfway shows nowhere until a shopper asks.', at: 'src/jobs/order-sync.ts:41', times: 6 }],
          },
          { name: 'coverage', needs: 5, missed: 12, average: 4.6, asks: [] },
          { name: 'proof', needs: 5, missed: 11, average: 4.4, asks: [] },
        ],
      },
      // The second is a row of the sample's own queue on Work, so its line has somewhere to go.
      improving: [
        { item: 's7', title: 'Make a regression on storefront show sooner', state: 'doing', key: 'yolo:raise:visibility:2026-11-19' },
        { item: '7a31c2', title: 'Tighten the checkout tests', state: 'open', key: 'safety:tests:2026-11-18' },
      ],
      // Hobkin's own rate and its AI review's (s2), Hobkin's alone (s3), the review's alone on a pull request (s4), and neither (s5).
      changes: [
        { item: 's2', title: 'Selling more than owned returns an error', kind: 'a bug fix', rate: 7.6, why: WORK_LEFT },
        { item: 's3', title: 'Difficulty multipliers apply to rewards', kind: 'a state machine fix', rate: 7.4, why: WORK_LEFT },
        { item: 's4', title: 'Cache the shipping quote per cart', kind: null, rate: null, why: 'its pull request merges by itself once that is turned on' },
        { item: 's5', title: 'Trim the cart page query', kind: null, rate: null, why: 'no review has scored it' },
      ],
      merged: [],
    },
    {
      slug: 'search-api',
      name: 'search-api',
      on: true,
      ready: true,
      needs: [],
      work: 'landed',
      checkedAt: '2026-11-19T08:10:00Z',
      parts: sampleParts({
        tests: { line: '412 tests pass at 4be71c2.', by: 'hobkin' },
        performance: { state: 'pr', line: 'Request timings with last week as the baseline.', pr: 'https://github.com/acme/search-api/pull/12', branch: 'hobkin/q1-metrics', item: 'q1' },
      }),
      ratings: { rated: 12, clear: 12, criteria: [] },
      improving: [],
      changes: [{ item: 'q4', title: 'Cache the facet counts', kind: 'performance work', rate: 9.2, why: null }],
      merged: [
        { at: '2026-11-19T15:30:00Z', item: 'q3', title: 'Drop the N+1 on saved searches', kind: 'performance work', rate: 9, head: '4be71c2', deploy: 'It deployed and held for 30 minutes: No new errors. No slow queries. p95 112 ms against a baseline of 140 ms.', held: true },
        { at: '2026-11-18T11:05:00Z', item: 'q2', title: 'Bump the HTTP client', kind: 'a package update', rate: 8.4, head: '9a0d3f1', deploy: 'It deployed and held for 30 minutes: No new errors. No slow queries. p95 139 ms against a baseline of 140 ms.', held: true },
      ],
    },
    {
      slug: 'billing-api',
      name: 'billing-api',
      on: true,
      ready: false,
      needs: [`Tests: ${TESTS_FAIL}`],
      work: 'landed',
      checkedAt: '2026-11-19T10:05:00Z',
      parts: sampleParts({
        tests: { state: 'todo', line: TESTS_FAIL, by: 'hobkin' },
        slowQueries: { state: 'pr', line: 'Queries over 100 ms are logged, and the suite fails on an N+1.', pr: SAMPLE_PR, branch: 'hobkin/b1-queries', item: 'b1' },
        deploy: { state: 'todo', line: 'No deploy path is written down yet.' },
      }),
      ratings: null,
      improving: [{ item: 'b6', title: 'Fix the failing tests on billing-api', state: 'doing', key: 'yolo:raise:suite:77c1d0e00000' }],
      changes: [{ item: 'b4', title: 'Round invoice totals once', kind: 'a bug fix', rate: 8.8, why: null }],
      merged: [],
    },
    {
      slug: 'docs-site',
      name: 'docs-site',
      // The user turned YOLO mode off here, so the page shows it as one line.
      on: false,
      ready: false,
      needs: ['Tests: its branch waits to merge.'],
      work: 'waiting',
      checkedAt: '2026-11-19T14:40:00Z',
      parts: sampleParts({
        tests: { state: 'pr', line: 'pnpm test runs the link checker.', branch: 'hobkin/d1', item: 'd1' },
        slowQueries: { state: 'done', line: 'It has no database.' },
        deploy: { state: 'done', line: 'Nothing deploys: the site is built by its host.', deploys: false },
      }),
      changes: [
        { item: 'd4', title: 'Fix the broken anchor links', kind: 'a bug fix', rate: 9, why: 'YOLO mode is off on its project' },
        { item: 'd5', title: 'Bump the link checker', kind: 'a package update', rate: 9.4, why: 'YOLO mode is off on its project' },
      ],
      merged: [],
    },
  ],
}

const sampleHead = (start: string) => start.padEnd(40, '0')
const answer = (score: number, evidence: string) => ({ score, evidence })

/**
 * The AI reviews of the sample's waiting changes, as the host's review list carries them (spec 058): s2's made at an older
 * commit than its change is at now, and s4's, on a pull request, with nothing known of the monitoring.
 */
export const SAMPLE_YOLO_REVIEWS: { id: string; head: string; needs: ReviewNeeds[] }[] = [
  {
    id: 'change:storefront:s2',
    head: sampleHead('5e1c0a'),
    needs: [
      {
        kind: 'bug-fix',
        scores: {
          coverage: answer(8, 'The spec covers selling more than the stock.'),
          proof: answer(8, 'A test was added that failed before the change.'),
          safety: answer(9, 'Only a check is added; nothing is written.'),
          visibility: answer(7, 'The error reaches the tracker.'),
          rollback: answer(9, 'One revert takes it back.'),
        },
        rate: 8.2,
        head: sampleHead('3b9d21'),
        by: 'change-review',
      },
    ],
  },
  {
    id: 'change:storefront:s4',
    head: sampleHead('a7f310'),
    needs: [
      {
        kind: 'performance',
        scores: {
          coverage: answer(7, 'The quote is tested with and without the cache.'),
          proof: answer(8, 'A timing test shows one quote per cart.'),
          safety: answer(9, 'The cache lives in memory and expires.'),
          rollback: answer(9, 'One revert takes it back.'),
        },
        head: sampleHead('a7f310'),
        by: 'change-review',
        monitoring: 'unknown',
      },
    ],
  },
]

/** "3 of 5 projects ready". */
export function readyCount({ ready, projects }: YoloState): string {
  if (!projects.length) return 'No projects yet'
  return `${ready} of ${projects.length} ${projects.length === 1 ? 'project' : 'projects'} ready`
}

/** The tile's heading: off, or how far along the projects are. */
export const yoloValue = (yolo: YoloState): string => (yolo.on ? `On · ${readyCount(yolo)}` : 'Off')

/** What the switch means as it stands. Work Hobkin files to improve a project is what makes it ready, so it merges by its rating before that. */
export function yoloSays(yolo: YoloState): string {
  if (!yolo.on) return 'Every merge and deploy asks you. Turning this on merges nothing: Hobkin first checks each project it is on for and sets up what is missing.'
  return `On a ready project it is on for, a small change its review rates ${yolo.rate} or more merges and deploys by itself, and Hobkin reports it. Hobkin's own work to improve a project merges by the same rating, even before it is ready. Everything else still asks you.`
}

/** The rates the user may pick, lowest first. */
export const rateChoices = ({ lowest, highest }: YoloState): number[] => Array.from({ length: highest - lowest + 1 }, (_, index) => lowest + index)

/** The projects where every change still asks, each with what it needs first. */
export const stillNeeded = ({ projects }: YoloState): YoloProject[] => projects.filter(({ ready }) => !ready)

/** The sample state after a click, so the tile answers with no host as Hobkin would. */
export const sampleAfter = (yolo: YoloState, change: { on?: boolean; rate?: number }): YoloState => ({ ...yolo, ...change })
