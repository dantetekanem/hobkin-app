import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setChecks } from 'hobkin/src/cli/work/build-settings.mjs'
import { evidenceAt, known, treeOf } from 'hobkin/src/cli/work/evidence.mjs'
import { chooseProject } from 'hobkin/src/cli/work/store.mjs'
import type { HostedChecks, TestRun } from '../../packages/change-review/src/types.ts'
import { keepEvidence, learnedChecks, projectOfReview, reviewChecks } from '../src/review/check-evidence.ts'
import { temporaryDirectory } from './support.ts'

/** hobkin's home with one project, `api`, chosen from a checkout whose origin is acme/api on GitHub, and that checkout's commit. */
function home(t: TestContext) {
  const root = realpathSync(temporaryDirectory(t))
  const repo = join(root, 'api')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=main')
  git('remote', 'add', 'origin', 'https://github.com/acme/api.git')
  writeFileSync(join(repo, 'app.js'), 'export const one = 1\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Start')
  const { slug } = chooseProject(root, repo, 'important')
  return { root, repo, slug, head: git('rev-parse', 'HEAD') }
}

test("a review checks as its project says: the project's own choice, else all of Work's, else every check again", (t) => {
  const { root, slug } = home(t)
  assert.equal(reviewChecks(root, slug), 'again', 'nothing changes until the user switches')

  setChecks(root, 'once')
  assert.deepEqual([reviewChecks(root, slug), reviewChecks(root, null)], ['once', 'once'])
  setChecks(root, 'hosted', { slug })
  assert.deepEqual([reviewChecks(root, slug), reviewChecks(root, null)], ['hosted', 'once'], "a review of no project hobkin knows checks as all of Work does")
})

test('a review is of its change\'s project, or of the project whose GitHub repository its pull request is in, and otherwise of none', async (t) => {
  const { root, slug } = home(t)
  assert.equal(await projectOfReview(root, { kind: 'change', slug, item: '4c9e21' }), slug)
  assert.equal(await projectOfReview(root, { kind: 'pull', owner: 'acme', repo: 'api', number: 3 }), slug)
  assert.equal(await projectOfReview(root, { kind: 'pull', owner: 'acme', repo: 'web', number: 3 }), null, 'a repository hobkin has no project for')
  assert.equal(await projectOfReview(root, { kind: 'pull', owner: 'acme', repo: 'api', number: 3, host: 'forge' }), null, "a repository of the same name on another code host is not GitHub's")
})

const JOB = 'https://github.com/acme/api/actions/runs/7/job/9'
const OTHER_JOB = 'https://github.com/acme/api/actions/runs/7/job/10'

/** A run of one test file at the commit with nothing changed, ended as given. */
const ranAtHead = (path: string, outcome: NonNullable<TestRun['outcome']>, more: Partial<TestRun> = {}): TestRun => ({
  kind: 'baseline',
  command: `node --test ${path}`,
  tests: [path],
  failed: outcome === 'failed' ? [path] : [],
  outcome,
  exit_code: outcome === 'passed' || outcome === 'passed-with-skips' ? 0 : 1,
  seconds: 1.5,
  condition_state: 'default',
  ...more,
})

/** A review that ran a, b, a file with a skipped test and one that could not start, and left c to CI; and what CI's two jobs said. */
function reviewed(head: string) {
  const graph = {
    nodes: [],
    runs: [
      { ...ranAtHead('test/a.test.js', 'failed'), tests: ['test/a.test.js', 'test/b.test.js'], failed: ['test/b.test.js'] },
      ranAtHead('test/a.test.js', 'passed'),
      ranAtHead('test/b.test.js', 'failed'),
      ranAtHead('test/skips.test.js', 'passed-with-skips'),
      ranAtHead('test/unstarted.test.js', 'not-run', { not_run: 'the test command could not start here.' }),
      // With a definition put back, and the run of that probe alone at head: neither is the review's run at head.
      ranAtHead('test/c.test.js', 'failed', { kind: 'revert', node: 'n1' }),
      ranAtHead('test/c.test.js', 'passed', { node: 'n1' }),
    ],
    passed_in_ci: [{ path: 'test/c.test.js', job: 'test', url: JOB }],
  }
  const hostedChecks: HostedChecks = {
    status: 'available',
    headSha: head,
    truncated: false,
    checks: [{ name: 'test', status: 'completed', conclusion: 'success', headSha: head }, { name: 'windows', status: 'completed', conclusion: 'failure', headSha: head }],
    ci: [
      { name: 'test', url: JOB, conclusion: 'success', files: [{ path: 'test/a.test.js', outcome: 'passed' }, { path: 'test/c.test.js', outcome: 'passed' }], wholeSuites: [] },
      { name: 'windows', url: OTHER_JOB, conclusion: 'failure', files: [{ path: 'test/b.test.js', outcome: 'failed' }], wholeSuites: [] },
    ],
  }
  return { graph, hostedChecks }
}

test('what a review learned is kept under the tree of its commit: each file it ran at head as review, each file a job of CI ran as ci', (t) => {
  const { root, repo, slug, head } = home(t)
  const { graph, hostedChecks } = reviewed(head)

  const kept = keepEvidence({ root, project: slug, cwd: repo, head, graph, hostedChecks })

  const tree = treeOf(repo, head)!
  const told = (path: string) => evidenceAt(root, slug, tree).filter((record) => record.check === `test:${path}`).map((record) => [record.source, record.outcome, record.head, record.url ?? null])
  assert.deepEqual(told('test/a.test.js'), [['ci', 'passed', head, JOB], ['review', 'passed', head, null]])
  assert.deepEqual(told('test/b.test.js'), [['ci', 'failed', head, OTHER_JOB], ['review', 'failed', head, null]])
  assert.deepEqual(told('test/c.test.js'), [['ci', 'passed', head, JOB]], "a file left to CI has CI's word, and none of the review's")
  assert.deepEqual([told('test/skips.test.js'), told('test/unstarted.test.js')], [[], []], 'a run that skipped a test, or could not start, is no result')
  assert.equal(kept, 5)
  // A reader that takes only clean sources finds it, for this content and no other.
  assert.equal(known(root, slug, { tree, check: 'test:test/a.test.js', clean: true }).outcome, 'passed')
  assert.equal(known(root, slug, { tree, check: 'test:test/b.test.js', clean: true }).outcome, 'failed')

  assert.equal(keepEvidence({ root, project: slug, cwd: repo, head, graph, hostedChecks }), 0, 'the same review kept twice adds nothing')
  assert.equal(keepEvidence({ root, project: slug, cwd: repo, head: 'f'.repeat(40), graph, hostedChecks }), 0, 'a commit the checkout does not have has no tree to keep under')
})

test("CI's word is kept only from a job that ended at exactly the reviewed commit: a cancelled job, one still running, and results of another commit write nothing", (t) => {
  const { root, repo, slug, head } = home(t)
  const { graph, hostedChecks } = reviewed(head)
  const ci = (checks: HostedChecks) => learnedChecks(graph, checks, head).filter((learned) => learned.source === 'ci').map((learned) => learned.check)

  assert.deepEqual(ci(hostedChecks), ['test:test/a.test.js', 'test:test/b.test.js', 'test:test/c.test.js'])
  for (const conclusion of ['cancelled', 'skipped', 'neutral', null]) {
    assert.deepEqual(ci({ ...hostedChecks, ci: hostedChecks.ci!.map((job) => ({ ...job, conclusion })) }), [], String(conclusion))
  }
  assert.deepEqual(ci({ ...hostedChecks, headSha: 'b'.repeat(40) }), [], 'results of another commit')
  assert.deepEqual(ci({ ...hostedChecks, truncated: true }), [], 'a list that was cut short')
  assert.deepEqual(learnedChecks(graph, undefined, head).map((learned) => learned.source), ['review', 'review'], 'with no checks read, only what the review ran')
  // Nothing of it reaches the ledger either.
  keepEvidence({ root, project: slug, cwd: repo, head, graph, hostedChecks: { ...hostedChecks, headSha: 'b'.repeat(40) } })
  assert.deepEqual(evidenceAt(root, slug, treeOf(repo, head)!).map((record) => record.source), ['review', 'review'])
})
