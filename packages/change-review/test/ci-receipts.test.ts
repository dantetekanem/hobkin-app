import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ciReceipts, readCiJob, receiptsOf, type CiJobLog } from '../src/ci-receipts.ts'

/** A GitHub Actions log: every line stamped with its time, as GitHub writes them. */
const stamped = (lines: string[]) => lines.map((line) => `2026-12-03T17:22:01.1234567Z ${line}`).join('\n')
const job = (name: string, conclusion: string, lines: string[]): CiJobLog => ({ name, conclusion, url: `https://github.com/o/r/actions/runs/1/job/${name}`, log: stamped(lines) })

describe('ciReceipts', () => {
  it("reads Bun's per-file results, a failing case failing its file, and keeps only the review's test files", () => {
    const log = job('javascript-tests', 'failure', [
      '##[group]Run bun test test/javascript',
      'bun test test/javascript',
      '##[endgroup]',
      'test/javascript/dialog_motion.test.js:',
      '(pass) dialog motion > opens [12.00ms]',
      '\u001b[31m(fail)\u001b[0m dialog motion > closes [3.00ms]',
      'test/javascript/chart.test.js:',
      '(pass) chart > draws [1.00ms]',
      'test/javascript/other.test.js:',
      '(pass) other > runs',
      ' 3 pass',
      ' 1 fail',
    ])
    assert.deepEqual(ciReceipts([log], ['test/javascript/dialog_motion.test.js', 'test/javascript/chart.test.js']), [
      { path: 'test/javascript/dialog_motion.test.js', outcome: 'failed', job: 'javascript-tests', url: log.url },
      { path: 'test/javascript/chart.test.js', outcome: 'passed', job: 'javascript-tests', url: log.url },
    ])
  })

  it("reads Jest's and Vitest's lines for each file, and paths written from the runner's own folder", () => {
    const jest = job('jest', 'success', ['PASS src/cart.test.ts', ' PASS  /home/runner/work/r/r/src/money.test.ts (5 tests)'])
    const vitest = job('vitest', 'failure', [' ✓ src/tax.test.ts (3 tests) 12ms', ' ❯ src/round.test.ts (2 tests | 1 failed) 8ms'])
    const files = ['src/cart.test.ts', 'src/money.test.ts', 'src/tax.test.ts', 'src/round.test.ts']
    assert.deepEqual(
      ciReceipts([jest, vitest], files).map(({ path, outcome }) => [path, outcome]),
      [['src/cart.test.ts', 'passed'], ['src/money.test.ts', 'passed'], ['src/tax.test.ts', 'passed'], ['src/round.test.ts', 'failed']],
    )
  })

  it("reads the files Minitest's and RSpec's failures name, and a whole suite that passed counts every test file of its runner", () => {
    const rails = job('test', 'failure', [
      '##[group]Run bin/rails test',
      'bin/rails test',
      '##[endgroup]',
      'Failure:',
      'GoalTest#test_trajectory [test/models/goal_test.rb:12]:',
      'rails test test/models/goal_test.rb:12',
      '120 runs, 300 assertions, 1 failures, 0 errors, 0 skips',
    ])
    const rspec = job('spec', 'success', ['##[group]Run bundle exec rspec', 'bundle exec rspec', '##[endgroup]', '42 examples, 0 failures'])
    const files = ['test/models/goal_test.rb', 'test/models/plan_test.rb', 'spec/models/user_spec.rb', 'test/javascript/a.test.js']
    assert.deepEqual(
      ciReceipts([rails, rspec], files).map(({ path, outcome, job: name }) => [path, outcome, name]),
      [
        ['test/models/goal_test.rb', 'failed', 'test'],
        ['spec/models/user_spec.rb', 'passed', 'spec'],
      ],
      'the failed Rails suite says nothing of its other files; the passed RSpec suite speaks for every spec, and neither for a JavaScript test',
    )
  })

  it('a whole Bun suite that passed counts every JavaScript test file, but one run on chosen files speaks only for them', () => {
    const whole = job('js', 'success', ['##[group]Run bun test --timeout 30000', 'bun test --timeout 30000', '##[endgroup]', ' 12 pass', ' 0 fail'])
    const chosen = job('js-some', 'success', ['##[group]Run bun test test/a.test.js', 'bun test test/a.test.js', '##[endgroup]', ' 1 pass'])
    assert.deepEqual(ciReceipts([whole], ['test/a.test.js', 'test/b.test.ts', 'test/c_test.rb']).map((receipt) => receipt.path), ['test/a.test.js', 'test/b.test.ts'])
    assert.deepEqual(ciReceipts([chosen], ['test/a.test.js', 'test/b.test.ts']), [])
  })

  it('a file that failed in one job and passed in another is failed, and a job still running says nothing', () => {
    const passed = job('node-22', 'success', ['test/a.test.js:', '(pass) a'])
    const failed = job('node-20', 'failure', ['test/a.test.js:', '(fail) a'])
    const running = job('node-18', null as unknown as string, ['test/b.test.js:', '(pass) b'])
    assert.deepEqual(ciReceipts([passed, failed, running], ['test/a.test.js', 'test/b.test.js']).map(({ path, outcome, job: name }) => [path, outcome, name]), [['test/a.test.js', 'failed', 'node-20']])
  })

  it("says which commit a job checked out, and whether it was a pull request's merge with its base, as GitHub's checkout writes them", () => {
    const HEAD = 'a'.repeat(40)
    const BASE = 'c'.repeat(40)
    const MERGED = 'd'.repeat(40)
    const merge = readCiJob(job('test', 'success', [
      '##[group]Checking out the ref',
      '[command]/usr/bin/git checkout --progress --force refs/remotes/pull/12/merge',
      `HEAD is now at 1f2e3d4 Merge ${HEAD} into ${BASE}`,
      '[command]/usr/bin/git log -1 --format=%H',
      MERGED,
      '##[endgroup]',
    ]))
    assert.deepEqual([merge.checkedOut, merge.merge, merge.mergeHead, merge.mergeBase], [MERGED, true, HEAD, BASE])
    const nameless = readCiJob(job('test', 'success', ['[command]/usr/bin/git checkout --progress --force refs/remotes/pull/12/merge']))
    assert.deepEqual([nameless.checkedOut, nameless.merge, nameless.mergeBase], [undefined, true, undefined])
    const own = readCiJob(job('test', 'success', ['[command]/usr/bin/git checkout --progress --force -B main refs/remotes/origin/main', "Switched to a new branch 'main'", '[command]/usr/bin/git log -1 --format=%H', HEAD]))
    assert.deepEqual([own.checkedOut, own.merge, own.mergeBase], [HEAD, false, undefined])
    // A log whose start was cut off, or a job with no checkout, says nothing of what it tested.
    const cut = readCiJob(job('test', 'success', ['test/total.test.js:', '(pass) total > adds']))
    assert.deepEqual([cut.checkedOut, cut.merge], [undefined, false])
  })

  it('names a file only by its whole path from the top: a path in a package is not a file at the top with the same tail', () => {
    const ran = readCiJob(job('test', 'success', ['packages/api/test/util.test.ts:', '(pass) util > trims', '/home/runner/work/shop/shop/test/total.test.js:', '(pass) total > adds']))
    assert.deepEqual(receiptsOf([ran], ['test/util.test.ts', 'packages/api/test/util.test.ts', 'test/total.test.js'], { wholeSuites: false }).map((receipt) => receipt.path), ['packages/api/test/util.test.ts', 'test/total.test.js'])
  })
})
