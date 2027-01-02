import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { validatedCi, type ReviewCi } from '#shared/review/ci.ts'
import type { Review } from '#shared/review/types.ts'
import type { HostedChecks } from '../../packages/change-review/src/types.ts'
import { assessmentFolder, Assessments } from '../src/review/assessment.ts'
import { checksPending, ciPassedAtHead, pullChecks, readCiStatus } from '../src/review/pull-checks.ts'
import type { ApiCall, HostApi } from '../src/review/code-hosts.ts'
import type { GhCall } from '../src/review/gh.ts'
import { createGitHubRestClient } from '../src/review/github-client.ts'
import { Reviews } from '../src/review/reviews.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

const head = 'a'.repeat(40)
const target = { kind: 'pull' as const, owner: 'owner', repo: 'repo', number: 7 }
const run = (status = 'completed', conclusion: string | null = 'success', head_sha = head) => ({ name: 'Tests', status, conclusion, head_sha })
const response = (check_runs: unknown[], total_count = check_runs.length): GhCall => async () => ({ kind: 'done', stdout: JSON.stringify({ total_count, check_runs }) })

test('reads one bounded GET at the candidate head and preserves failed, skipped and pending results', async () => {
  const gh: GhCall = async (args, input, options) => {
    assert.deepEqual(args, ['api', '--method', 'GET', `repos/owner/repo/commits/${head}/check-runs?per_page=100`])
    assert.equal(input, undefined)
    assert.equal(options?.timeoutMs, 10_000)
    return response([run(), run('completed', 'failure'), run('completed', 'skipped'), run('in_progress', null)])(args)
  }
  const evidence = await pullChecks({ target, head, gh })
  assert.equal(evidence.status, 'available')
  assert.deepEqual(evidence.checks.map((check) => check.conclusion), ['success', 'failure', 'skipped', null])
  assert.equal(evidence.truncated, false)
})

test('reports truncation and keeps returned check head identity', async () => {
  const evidence = await pullChecks({ target, head, gh: response([run('completed', 'success', 'b'.repeat(40))], 120) })
  assert.equal(evidence.truncated, true)
  assert.equal(evidence.checks[0]?.headSha, 'b'.repeat(40))
})

test('empty results are available, not proof that required checks passed', async () => {
  assert.equal((await pullChecks({ target, head, gh: response([]) })).status, 'available')
})

test('missing gh, failures, timeouts, malformed payloads and thrown errors are unknown', async () => {
  const calls: GhCall[] = [async () => ({ kind: 'missing' }), async () => ({ kind: 'timeout', ms: 10_000 }), async () => ({ kind: 'failed', code: 1, stdout: '', stderr: 'private error' }), async () => ({ kind: 'done', stdout: '{}' }), async () => ({ kind: 'done', stdout: 'invalid' }), response([{}]), async () => { throw new Error('private error') }]
  for (const gh of [undefined, ...calls]) {
    const evidence = await pullChecks({ target, head, gh })
    assert.equal(evidence.status, 'unknown')
    assert.deepEqual(evidence.checks, [])
    assert.ok(!JSON.stringify(evidence).includes('private error'))
  }
})

test("a named host's checks are read with one GET through its own API, and gh is never asked", async () => {
  const calls: ApiCall[] = []
  const api: HostApi = async (call) => {
    calls.push(call)
    return JSON.stringify({ total_count: 2, check_runs: [run(), run('completed', 'failure')] })
  }
  let asked = 0
  const gh: GhCall = async () => {
    asked += 1
    return { kind: 'missing' }
  }
  const named = { ...target, host: 'corp' }

  const evidence = await pullChecks({ target: named, head, gh, apiOf: () => api })

  assert.deepEqual(calls, [{ path: `repos/owner/repo/commits/${head}/check-runs?per_page=100` }])
  assert.deepEqual([evidence.status, evidence.checks.map((check) => check.conclusion), asked], ['available', ['success', 'failure'], 0])

  // A host that cannot be asked, or that fails, is unknown, and says nothing of what it answered.
  const failing: HostApi = async () => {
    throw new Error('private error')
  }
  for (const apiOf of [() => failing, () => null, () => { throw new Error('private error') }]) {
    const unknown = await pullChecks({ target: named, head, gh, apiOf })
    assert.equal(unknown.status, 'unknown')
    assert.ok(!JSON.stringify(unknown).includes('private error'))
  }
})

test('named hosts and invalid heads do not call GitHub', async () => {
  let calls = 0
  const gh: GhCall = async () => { calls += 1; return { kind: 'missing' } }
  for (const request of [{ target: { ...target, host: 'other' }, head }, { target, head: 'branch' }, { target, head: 'c'.repeat(41) }]) {
    assert.equal((await pullChecks({ ...request, gh })).status, 'unknown')
  }
  assert.equal(calls, 0)
})

const hosted = (checks: HostedChecks['checks'], extra: Partial<HostedChecks> = {}): HostedChecks => ({ status: 'available', headSha: head, checks, truncated: false, ...extra })
const ci = (status: string, conclusion: string | null, name = 'Tests') => ({ name, status, conclusion, headSha: head })
const strictCi = (conclusion: 'success' | 'failure', runId = 1, jobId = 10, outcome: 'passed' | 'failed' = conclusion === 'success' ? 'passed' : 'failed'): HostedChecks =>
  hosted([ci('completed', conclusion)], {
    ci: [
      {
        name: 'Tests',
        url: `https://github.com/owner/repo/actions/runs/${runId}/job/${jobId}`,
        conclusion,
        files: [{ path: 'test/total.test.js', outcome }],
        wholeSuites: [],
        merge: false,
        checkedOut: head,
      },
    ],
  })
const FILES = [{ path: 'src/total.js', status: 'modified' }, { path: 'test/total.test.js', status: 'added' }]

/** A finished review of the pull request at `head`, made while its CI was still to come: one changed function no test could answer for here. */
function savedWhileCiRan(t: TestContext) {
  const root = temporaryDirectory(t)
  const folder = assessmentFolder(root, target, head)
  mkdirSync(folder, { recursive: true })
  const facts = { effect: { value: 'behaviour', evidence: 'executable lines changed' }, proof: { value: 'unknown', evidence: 'the test command could not start: bundler is missing' }, exposure: { value: 'everyone', evidence: 'no condition' }, undo: { value: 'rollback', evidence: 'revert' } }
  const node = {
    id: 'total',
    kind: 'function',
    symbol: 'total',
    path: 'src/total.js',
    lines: [1, 3],
    change: 'modified',
    changed_lines: [2],
    entries: [],
    tests: [{ path: 'test/total.test.js', relation: 'added', found: 'diff', lifecycle: false, at_head: 'not-run' }],
    facts,
    extras: {},
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: { floor: 'mid', rule: 5, current: 'mid', why: ['No test that ran shows these lines work.'], if: [] },
    critical: false,
    findings: [{ rule: 'not-shown-by-a-test', text: 'no test that ran shows the change', by: 'floor' }],
    watch: null,
    questions: [],
  }
  writeFileSync(join(folder, 'graph.json'), JSON.stringify({ schema: 'review-graph/1', base: 'b'.repeat(40), head, hostedChecks: hosted([]), nodes: [node], edges: [] }))
  writeFileSync(join(folder, 'units.json'), JSON.stringify({ units: [{ id: 'u1', title: 'total', level: 'mid', critical: false, nodes: ['total'], facts, why_level: ['No test that ran shows these lines work.', 'no test that ran shows the change'], questions: [] }] }))
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({ level: 'mid', critical: false, needsYou: 0, worthALook: 1, safe: 0, storyBy: 'model', at: '2026-12-02T10:00:00.000Z', range: { base: 'b'.repeat(40), head } }))
  const assessments = new Assessments({ root, run: async () => Promise.reject(new Error('no model is asked')), repoOf: () => null })
  const saved = (file: string) => JSON.parse(readFileSync(join(folder, file), 'utf8'))
  return { root, assessments, saved }
}

test("CI that passed at the reviewed commit is read the engine's way, and so is CI still to come", () => {
  assert.equal(ciPassedAtHead(hosted([ci('completed', 'success')]), head), true)
  assert.equal(checksPending(hosted([ci('in_progress', null)])), true)
})

test("a finished review made while its CI was still to come takes its checks once they come in, and CI's pass only with strict receipts, with no model asked", (t) => {
  const { assessments, saved } = savedWhileCiRan(t)
  assert.equal(assessments.checksPendingAt(target, head), true)
  // Nothing more came in: nothing is written.
  assert.equal(assessments.updateChecks(target, head, hosted([]), FILES), false)
  // Its check started: the graph keeps it, and nothing is proven by it yet.
  assert.equal(assessments.updateChecks(target, head, hosted([ci('in_progress', null)]), FILES), true)
  assert.deepEqual([saved('graph.json').hostedChecks.checks.length, saved('graph.json').nodes[0].facts.proof.value], [1, 'unknown'])
  // Aggregate green check without strict job receipts does NOT upgrade unknown -> ci-passed.
  assert.equal(assessments.updateChecks(target, head, hosted([ci('completed', 'success')]), FILES), true)
  assert.equal(saved('graph.json').nodes[0].facts.proof.value, 'unknown', 'aggregate green check alone never grants ci-passed')
  // Strict per-file job receipt at head upgrades unknown -> ci-passed and updates units.json.
  assert.equal(assessments.updateChecks(target, head, strictCi('success', 1, 10), FILES), true)
  assert.deepEqual([saved('graph.json').nodes[0].facts.proof.value, saved('units.json').units[0].facts.proof.value], ['ci-passed', 'ci-passed'])
  assert.equal(assessments.checksPendingAt(target, head), false, 'settled: not read again')
})

test("looking again at a pull request whose review was made while its CI ran reads its checks once more, and only then", async (t) => {
  const { root, assessments, saved } = savedWhileCiRan(t)
  const store = reviewStore(root)
  store.write(target, ({ change: { title: 'Round the total', project: 'owner/repo', head, base: 'b'.repeat(40) }, files: FILES }) as unknown as Review, [])
  const asked: string[] = []
  let changed = 0
  const reviews = new Reviews({
    store,
    sources: { change: { head: async () => null, read: async () => Promise.reject(new Error('no')) }, pull: { head: async () => head, read: async () => Promise.reject(new Error('no')) } },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
    assessments,
    pullChecks: async (_target, at) => (asked.push(at), strictCi('success', 1, 10)),
    onChange: () => (changed += 1),
    now: () => 1000,
  })
  t.after(() => reviews.close())

  await reviews.lookAgain('pr:owner/repo/7')

  assert.deepEqual(asked, [head])
  assert.equal(saved('graph.json').nodes[0].facts.proof.value, 'ci-passed')
  assert.ok(changed > 0, 'the window hears of it')
  // Settled: a later look asks nothing more.
  await reviews.lookAgain('pr:owner/repo/7', () => 1000 + 61_000)
  assert.deepEqual(asked, [head])
})

test('updateChecks revokes ci-passed on failure, recomputes graph.needs and decision, clears ratings cache, withdraws stale grades, and guards against stale successes', (t) => {
  const root = temporaryDirectory(t)
  const changeTarget = { kind: 'change' as const, slug: 'shop', item: 'c1' }
  const base = 'b'.repeat(40)
  const folder = assessmentFolder(root, changeTarget, head)
  mkdirSync(folder, { recursive: true })
  const originalProof = { value: 'unknown', evidence: 'the test command could not start: bundler is missing' }
  const ciProof = { value: 'ci-passed', evidence: 'Its tests passed in CI at this commit: test/total.test.js (Tests); Hobkin did not run them. Here: the test command could not start: bundler is missing' }
  const facts = { effect: { value: 'behaviour', evidence: 'executable lines changed' }, proof: ciProof, exposure: { value: 'everyone', evidence: 'no condition' }, undo: { value: 'rollback', evidence: 'revert' } }
  const node = {
    id: 'total',
    kind: 'function',
    symbol: 'total',
    path: 'src/total.js',
    lines: [1, 3],
    change: 'modified',
    changed_lines: [2],
    entries: [],
    tests: [{ path: 'test/total.test.js', relation: 'added', found: 'diff', lifecycle: false, at_head: 'not-run', ci: { outcome: 'passed', job: 'Tests', url: 'https://github.com/owner/repo/actions/runs/1/job/10' } }],
    facts,
    extras: { priorProof: originalProof },
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: { floor: 'mid', rule: 5, current: 'mid', why: ['Tests passed in CI at this commit; Hobkin did not run them, so which lines they reach is not shown.'], if: [] },
    critical: false,
    findings: [],
    watch: null,
    questions: [],
  }
  const initialNeeds = {
    kind: 'bug-fix',
    head,
    by: 'change-review',
    monitoring: 'given',
    scores: {
      coverage: { score: 4, evidence: 'CI ran tests. Capped at 4: tests passed in CI at this commit, but no test Hobkin ran proves a changed definition (total).', capped: { from: 8, why: 'tests passed in CI at this commit, but no test Hobkin ran proves a changed definition (total)' } },
      proof: { score: 4, evidence: 'CI ran tests. Capped at 4: tests passed in CI at this commit, but no added or changed test Hobkin ran was measured proving a changed definition.', capped: { from: 8, why: 'tests passed in CI at this commit, but no added or changed test Hobkin ran was measured proving a changed definition' } },
      safety: { score: 9, evidence: 'Small change.' },
      visibility: { score: 8, evidence: 'Sentry monitors errors.' },
      rollback: { score: 9, evidence: 'Clean revert.' },
    },
    decision: {
      policyVersion: 1,
      candidate: { base, head },
      risk: 'unknown',
      proof: 'missing',
      eligibility: 'held',
      requirements: [],
      evidenceIds: [],
      blockingReasons: ['Hosted CI file pass does not establish revert-tested proof'],
      nextAction: 'Run local revert-tested proof.',
    },
  }
  writeFileSync(
    join(folder, 'graph.json'),
    JSON.stringify({
      schema: 'review-graph/1',
      base,
      head,
      test_evidence_version: 1,
      hostedChecks: strictCi('success', 1, 10),
      passed_in_ci: [{ path: 'test/total.test.js', job: 'Tests', url: 'https://github.com/owner/repo/actions/runs/1/job/10' }],
      runs: [{ kind: 'baseline', tests: ['test/other.test.js'], outcome: 'passed', exit_code: 0, seconds: 0.1, failed: [], command: 'bun test test/other.test.js', condition_state: 'default' }],
      nodes: [node],
      edges: [],
      needs: initialNeeds,
    }),
  )
  writeFileSync(join(folder, 'units.json'), JSON.stringify({ units: [{ id: 'u1', title: 'total', level: 'mid', critical: false, nodes: ['total'], facts, why_level: ['Tests passed in CI at this commit; Hobkin did not run them, so which lines they reach is not shown.'], questions: [] }] }))
  writeFileSync(join(folder, 'summary.json'), JSON.stringify({ level: 'mid', critical: false, needsYou: 0, worthALook: 1, safe: 0, storyBy: 'model', at: '2026-12-02T10:00:00.000Z', range: { base, head } }))

  const withdrawn: unknown[][] = []
  const assessments = new Assessments({
    root,
    run: async () => Promise.reject(new Error('no model')),
    repoOf: () => null,
    onStarting: (...args) => withdrawn.push(args),
  })
  const saved = (file: string) => JSON.parse(readFileSync(join(folder, file), 'utf8'))

  // Prime the ratings cache before refresh.
  const before = assessments.needsOf(changeTarget, head, base)!
  assert.equal(before.scores.coverage?.score, 4)
  assert.equal(before.decision?.proof, 'missing')

  // A rerun fails (same check count!) -> revokes ci-passed, updates units & graph.needs, clears cache, withdraws stale grades.
  assert.equal(assessments.updateChecks(changeTarget, head, strictCi('failure', 2, 20), FILES), true)
  assert.equal(saved('graph.json').nodes[0].facts.proof.value, 'unknown')
  assert.equal(saved('graph.json').nodes[0].tests[0].ci.outcome, 'failed')
  assert.equal(saved('graph.json').passed_in_ci, undefined, 'revoked test is pruned from passed_in_ci')
  assert.equal(saved('units.json').units[0].facts.proof.value, 'unknown')
  assert.deepEqual(withdrawn, [[changeTarget, head, base]], 'stale recorded grades withdrawn on CI revocation')

  // Immediately re-reading needsOf sees refreshed caps (coverage 4 -> 3) and contradicted/risky decision (cache was cleared).
  const after = assessments.needsOf(changeTarget, head, base)!
  assert.equal(after.scores.coverage?.score, 3)
  assert.equal(after.scores.proof?.score, 4)
  assert.equal(after.decision?.proof, 'contradicted')
  assert.equal(after.decision?.risk, 'risky')
  assert.equal(after.decision?.eligibility, 'held')

  // Out-of-order stale successes cannot overwrite the newer failure.
  assert.equal(assessments.updateChecks(changeTarget, head, strictCi('success', 1, 10), FILES), false, 'older job stamp rejected')
  assert.equal(assessments.updateChecks(changeTarget, head, hosted([ci('in_progress', null)]), FILES), false, 'pending snapshot rejected')
  assert.equal(assessments.updateChecks(changeTarget, head, hosted([]), FILES), false, 'fewer checks rejected')
  assert.equal(assessments.updateChecks(changeTarget, head, hosted([ci('completed', 'success')]), FILES), false, 'same count without newer run rejected')
  assert.equal(saved('graph.json').nodes[0].facts.proof.value, 'unknown')

  // A genuinely newer completed rerun IS accepted and re-applies caps + decision.
  assert.equal(assessments.updateChecks(changeTarget, head, strictCi('success', 3, 30), FILES), true)
  assert.equal(saved('graph.json').nodes[0].facts.proof.value, 'ci-passed')
  const rerunNeeds = assessments.needsOf(changeTarget, head, base)!
  assert.equal(rerunNeeds.scores.coverage?.score, 4)
  assert.equal(rerunNeeds.decision?.proof, 'missing')
  assert.equal(rerunNeeds.decision?.eligibility, 'held')
})

/** A gh that answers the check runs, and each job's log by its id; the calls it got. */
function actions(runs: unknown[], logs: Record<string, string | null>) {
  const calls: string[] = []
  const gh: GhCall = async (args) => {
    const path = args[3]!
    calls.push(path)
    if (path.includes('/check-runs')) return { kind: 'done', stdout: JSON.stringify({ total_count: runs.length, check_runs: runs }) }
    const id = /actions\/jobs\/(\d+)\/logs$/.exec(path)?.[1]
    const log = id ? logs[id] : undefined
    return log == null ? { kind: 'failed', code: 1, stdout: '', stderr: 'gone' } : { kind: 'done', stdout: log }
  }
  return { gh, calls }
}
const job = (id: number, name: string, conclusion: string | null = 'success', slug = 'github-actions') => ({ id, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, head_sha: head, html_url: `https://github.com/owner/repo/actions/runs/1/job/${id}`, app: { slug } })

test("reads which test files each completed GitHub Actions job ran from its log, once, and only GitHub Actions' jobs", async () => {
  const actionsTarget = { kind: 'pull' as const, owner: 'owner', repo: 'ci-logs', number: 9 }
  const { gh, calls } = actions(
    [job(101, 'javascript-tests'), job(102, 'still running', null), job(103, 'external', 'success', 'circleci-checks'), job(104, 'gone', 'failure')],
    { '101': '2026-12-03T17:22:01.1Z test/javascript/dialog.test.js:\n2026-12-03T17:22:01.2Z (pass) dialog > opens', '104': null },
  )
  const evidence = await pullChecks({ target: actionsTarget, head, gh })
  assert.deepEqual(evidence.ci, [{ name: 'javascript-tests', url: 'https://github.com/owner/repo/actions/runs/1/job/101', conclusion: 'success', files: [{ path: 'test/javascript/dialog.test.js', outcome: 'passed' }], wholeSuites: [], merge: false }])
  assert.deepEqual(calls, [`repos/owner/ci-logs/commits/${head}/check-runs?per_page=100`, 'repos/owner/ci-logs/actions/jobs/101/logs', 'repos/owner/ci-logs/actions/jobs/104/logs'])
  // A finished job's log does not change, and a failed/missing log is cached for a short TTL so neither is fetched again.
  await pullChecks({ target: actionsTarget, head, gh })
  assert.equal(calls.filter((call) => call.endsWith('/101/logs')).length, 1)
  assert.equal(calls.filter((call) => call.endsWith('/104/logs')).length, 1)
})

test('pullChecks skips uncached job logs in background when githubClient budget is exhausted, stops on 403/429, and bounds jobsRead LRU to 500 entries', async () => {
  let now = 1_700_000_000_000
  const resetSec = Math.floor((now + 300_000) / 1000)

  // 1) Background poll with !canRunBackground() skips uncached job log fetches.
  const lowClient = createGitHubRestClient(
    async () => ({
      kind: 'done',
      stdout: `HTTP/2.0 200 OK\r\nx-ratelimit-remaining: 200\r\nx-ratelimit-reset: ${resetSec}\r\n\r\n${JSON.stringify({ total_count: 1, check_runs: [job(8001, 'unit')] })}`,
    }),
    { now: () => now, reserveQuota: 500 },
  )
  await lowClient.api({ path: 'user', priority: 'interactive' })
  assert.equal(lowClient.canRunBackground(), false)

  const bgLogCalls: string[] = []
  const bgGh: GhCall = async (args) => {
    bgLogCalls.push(args.at(-1) ?? '')
    return { kind: 'done', stdout: 'test/bg.test.js:\n(pass) ok' }
  }
  const bgEvidence = await pullChecks({
    target: { kind: 'pull', owner: 'owner', repo: 'bg-shed', number: 1 },
    head,
    gh: bgGh,
    github: async () => JSON.stringify({ total_count: 1, check_runs: [job(8001, 'unit')] }),
    githubClient: lowClient,
    priority: 'background',
    now: () => now,
  })
  assert.equal(bgEvidence.status, 'available')
  assert.equal(bgLogCalls.length, 0, 'background pullChecks sheds uncached job log fetches when !canRunBackground()')

  // 2) A 429 rate-limit response on the first job log stops the loop immediately and trips githubClient breaker.
  const rlCalls: string[] = []
  const rlClient = createGitHubRestClient(async () => ({ kind: 'done', stdout: '{}' }), { now: () => now })
  const rlGh: GhCall = async (args) => {
    const p = args.at(-1) ?? ''
    rlCalls.push(p)
    if (p.includes('/check-runs')) {
      return { kind: 'done', stdout: JSON.stringify({ total_count: 3, check_runs: [job(8101, 'j1'), job(8102, 'j2'), job(8103, 'j3')] }) }
    }
    return { kind: 'failed', code: 1, stdout: 'HTTP/2.0 429 Too Many Requests\r\nretry-after: 30\r\n\r\n', stderr: 'gh: HTTP 429 Too Many Requests' }
  }
  await pullChecks({
    target: { kind: 'pull', owner: 'owner', repo: 'rl-stop', number: 2 },
    head,
    gh: rlGh,
    githubClient: rlClient,
    github: async () => JSON.stringify({ total_count: 3, check_runs: [job(8101, 'j1'), job(8102, 'j2'), job(8103, 'j3')] }),
    now: () => now,
  })
  assert.deepEqual(rlCalls, ['repos/owner/rl-stop/actions/jobs/8101/logs'], 'stops immediately after 429 instead of firing remaining jobs')
  assert.equal(rlClient.isRateLimited(), true, 'trips shared githubClient breaker on job log 429')

  // 3) jobsRead is bounded to 500 entries (LRU eviction drops the oldest job once >500 unique jobs are cached).
  const lruFetched = new Map<number, number>()
  const lruTarget = { kind: 'pull' as const, owner: 'owner', repo: 'lru-bound', number: 3 }
  const runBatch = async (ids: number[]) => {
    const gh: GhCall = async (args) => {
      const p = args[3]!
      if (p.includes('/check-runs')) {
        return { kind: 'done', stdout: JSON.stringify({ total_count: ids.length, check_runs: ids.map((id) => job(id, `j-${id}`)) }) }
      }
      const id = Number(/jobs\/(\d+)\/logs$/.exec(p)![1])
      lruFetched.set(id, (lruFetched.get(id) ?? 0) + 1)
      return { kind: 'done', stdout: `test/f${id}.test.js:\n(pass) case` }
    }
    await pullChecks({ target: lruTarget, head, gh, now: () => now })
  }
  // Insert 520 unique jobs (26 batches of 20) -> job 90001 must be evicted while job 90520 remains cached.
  for (let batch = 0; batch < 26; batch += 1) {
    const ids = Array.from({ length: 20 }, (_, i) => 90_001 + batch * 20 + i)
    await runBatch(ids)
  }
  assert.equal(lruFetched.get(90_001), 1)
  assert.equal(lruFetched.get(90_520), 1)
  await runBatch([90_520])
  assert.equal(lruFetched.get(90_520), 1, 'newest job stays cached')
  await runBatch([90_001])
  assert.equal(lruFetched.get(90_001), 2, 'oldest job was evicted once cache exceeded 500 entries')
})

test('a log longer than five megabytes is read from its end', async () => {
  const long = `${'x'.repeat(6 * 1024 * 1024)}\ntest/late.test.js:\n(fail) late`
  const big = actions([job(201, 'big', 'failure')], { '201': long })
  const evidence = await pullChecks({ target: { kind: 'pull' as const, owner: 'owner', repo: 'big-log', number: 1 }, head, gh: big.gh })
  assert.deepEqual(evidence.ci?.[0]?.files, [{ path: 'test/late.test.js', outcome: 'failed' }])
})

test('CI status is conservative, exact and does not download logs', async () => {
  const read = (runs: unknown[], total = runs.length) => readCiStatus({ target, head, gh: response(runs, total) })
  assert.equal((await read([run()])).state, 'passed')
  assert.equal((await read([run('completed', 'skipped')])).state, 'unavailable')
  assert.equal((await read([run(), run('in_progress', null)])).state, 'pending')
  assert.equal((await read([run('completed', 'failure'), run('in_progress', null)])).state, 'failed')
  assert.equal((await read([])).state, 'pending')
  assert.equal((await read([run()], 2)).state, 'unavailable')
  assert.equal((await read([run('completed', 'success', 'b'.repeat(40))])).state, 'stale')
  const calls: (readonly string[])[] = []
  const gh: GhCall = async (args) => {
    calls.push(args)
    return response([{ ...run(), id: 55, app: { slug: 'github-actions' } }])(args)
  }
  await readCiStatus({ target, head, gh })
  assert.equal(calls.length, 1)
})

test('CI status lookup never waits for the provider and cannot carry green to a new commit', async (t) => {
  const root = temporaryDirectory(t)
  const store = reviewStore(root)
  let currentHead = head
  let complete!: (value: ReviewCi) => void
  const provider = new Promise<ReviewCi>((resolve) => { complete = resolve })
  const reviews = new Reviews({
    store,
    sources: { change: { head: async () => null, read: async () => Promise.reject(new Error('no')) }, pull: { head: async () => currentHead, read: async () => Promise.reject(new Error('no')) } },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
    ciStatus: () => provider,
  })
  t.after(() => reviews.close())
  const id = 'pr:owner/repo/7'
  await reviews.lookAgain(id, () => 1000)
  assert.notEqual(reviews.status(id).ci?.state, 'passed')

  complete({ head, state: 'passed', total: 1, running: 0, failed: [] })
  await provider
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(reviews.status(id).ci?.state, 'passed')

  currentHead = 'b'.repeat(40)
  await reviews.lookAgain(id, () => 1000 + 61_000)
  assert.equal(reviews.status(id).ci?.state, 'stale')
})

test('generic CI results are checked before they can read as green', () => {
  const good = { head, state: 'passed', total: 1, running: 0, failed: [] }
  assert.equal(validatedCi(good, head).state, 'passed')
  assert.equal(validatedCi({ ...good, head: 'b'.repeat(40) }, head).state, 'stale')
  assert.equal(validatedCi({ ...good, total: 0 }, head).state, 'unavailable')
  assert.equal(validatedCi({ ...good, running: 1 }, head).state, 'unavailable')
  assert.equal(validatedCi({ ...good, failed: ['build'] }, head).state, 'unavailable')
  assert.equal(validatedCi({ ...good, failed: null }, head).state, 'unavailable')
  assert.equal(validatedCi(null, head).state, 'unavailable')
})

test('a superseded CI read cannot overwrite a newer candidate', async (t) => {
  const store = reviewStore(temporaryDirectory(t))
  const newHead = 'b'.repeat(40)
  let currentHead = head
  let finishOld!: (value: ReviewCi) => void
  const oldRead = new Promise<ReviewCi>((resolve) => { finishOld = resolve })
  const passing = (at: string): ReviewCi => ({ head: at, state: 'passed', total: 1, running: 0, failed: [] })
  const failing: ReviewCi = { head: newHead, state: 'failed', total: 1, running: 0, failed: ['Tests'] }
  const reviews = new Reviews({
    store,
    sources: { change: { head: async () => null, read: async () => Promise.reject(new Error('no')) }, pull: { head: async () => currentHead, read: async () => Promise.reject(new Error('no')) } },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
    ciStatus: (_target, at) => at === head ? oldRead : Promise.resolve(failing),
  })
  t.after(() => reviews.close())
  const id = 'pr:owner/repo/7'
  await reviews.lookAgain(id, () => 1000)
  currentHead = newHead
  await reviews.lookAgain(id, () => 62_000)
  assert.deepEqual(reviews.status(id).ci, failing)

  finishOld(passing(head))
  await oldRead
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(reviews.status(id).ci, failing)
})
