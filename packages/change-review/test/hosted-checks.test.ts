import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CiJob } from '../src/ci-receipts.ts'
import { applyCiPassed, checksPending, ciPassedAtHead, passedAtHead, receiptsAtHead } from '../src/hosted-checks.ts'
import { applyRiskEvents } from '../src/risk.ts'
import type { HostedChecks, ReviewNode, Unit } from '../src/types.ts'

const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)

type Check = HostedChecks['checks'][number]
const check = (name: string, conclusion: string | null = 'success', status = conclusion === null ? 'in_progress' : 'completed'): Check => ({ name, status, conclusion, headSha: HEAD })
const hosted = (checks: Check[], more: Partial<HostedChecks> = {}): HostedChecks => ({ status: 'available', headSha: HEAD, checks, truncated: false, ...more })

describe('ciPassedAtHead', () => {
  it('passes when every required CI check succeeded at the reviewed commit, whatever else is still running', () => {
    assert.equal(ciPassedAtHead(hosted([check('Required CI'), check('required_checks / all'), check('lint', null)]), HEAD), true)
    assert.equal(ciPassedAtHead(hosted([check('Required CI'), check('Required CI (ubuntu)', null)]), HEAD), false, 'a required check still running')
    assert.equal(ciPassedAtHead(hosted([check('Required CI', 'skipped')]), HEAD), false, 'a required check that did not succeed')
  })
  it('with no required check named, passes only when every CI check completed and at least one succeeded', () => {
    assert.equal(ciPassedAtHead(hosted([check('test'), check('docs', 'skipped'), check('style', 'neutral')]), HEAD), true)
    assert.equal(ciPassedAtHead(hosted([check('test'), check('build', null)]), HEAD), false)
    assert.equal(ciPassedAtHead(hosted([check('docs', 'skipped')]), HEAD), false)
    assert.equal(ciPassedAtHead(hosted([]), HEAD), false)
  })
  it('fails on any CI check that ended badly, and ignores the checks that wait on reviews and code owners', () => {
    for (const conclusion of ['failure', 'timed_out', 'action_required', 'cancelled']) {
      assert.equal(ciPassedAtHead(hosted([check('Required CI'), check('lint', conclusion)]), HEAD), false, conclusion)
    }
    const approvals = [check('reviews', 'action_required'), check('restricted-merges', 'failure'), check('codeowners', null)]
    assert.equal(ciPassedAtHead(hosted([check('Required CI'), ...approvals]), HEAD), true)
    assert.equal(ciPassedAtHead(hosted([check('test'), ...approvals]), HEAD), true)
    assert.equal(ciPassedAtHead(hosted(approvals), HEAD), false, 'approvals alone are no CI')
  })
  it('passes only for complete results of the exact commit reviewed', () => {
    const passing = [check('Required CI')]
    assert.equal(ciPassedAtHead(hosted(passing, { status: 'unknown' }), HEAD), false)
    assert.equal(ciPassedAtHead(hosted(passing, { truncated: true }), HEAD), false)
    assert.equal(ciPassedAtHead(hosted(passing, { headSha: OTHER }), HEAD), false)
    assert.equal(ciPassedAtHead(hosted([...passing, { ...check('lint'), headSha: OTHER }]), HEAD), false)
    assert.equal(ciPassedAtHead(hosted(passing), OTHER), false)
  })
})

describe('checksPending', () => {
  it('is pending while no CI check is there yet or one has not completed, and never for results that are not available', () => {
    assert.equal(checksPending(hosted([])), true)
    assert.equal(checksPending(hosted([check('reviews', null)])), true, 'only approvals so far')
    assert.equal(checksPending(hosted([check('Required CI'), check('lint', null, 'queued')])), true)
    assert.equal(checksPending(hosted([check('Required CI'), check('lint', 'failure'), check('reviews', null)])), false)
    assert.equal(checksPending(hosted([check('Required CI', null)], { status: 'unknown' })), false)
  })
})

describe('receiptsAtHead', () => {
  const URL = 'https://github.com/o/r/actions/runs/1/job/7'
  const job = (name: string, conclusion: string | null, files: CiJob['files'], wholeSuites: CiJob['wholeSuites'] = [], tested: Pick<CiJob, 'merge' | 'mergeHead' | 'mergeBase' | 'checkedOut'> = { merge: false, checkedOut: HEAD }): CiJob => ({ name, url: `${URL}/${name}`, conclusion, files, wholeSuites, ...tested })
  const ran = (path: string, outcome: 'passed' | 'failed' = 'passed') => ({ path, outcome })
  const TESTS = ['test/total.test.js', 'test/tax.test.js', 'test/models/cart_test.rb']
  const green = hosted([check('test')], { ci: [job('test', 'success', [ran('test/total.test.js')])] })

  it('takes a file as passed only from a job that ended in success at exactly the commit, and says which job', () => {
    assert.deepEqual(passedAtHead(green, HEAD, TESTS), [{ path: 'test/total.test.js', outcome: 'passed', job: 'test', url: `${URL}/test` }])
  })

  it('takes only a file a log names: a whole suite that passed names none, and can leave folders or packages out', () => {
    // `rails test` leaves out test/system, and `bun test` in one package says nothing of another's.
    const suite = hosted([check('rails'), check('bun')], { ci: [job('rails', 'success', [], ['minitest']), job('bun', 'success', [], ['script'])] })
    assert.deepEqual(receiptsAtHead(suite, HEAD, [...TESTS, 'test/system/checkout_test.rb']), [])
  })

  it('lets a pass stand only when every CI check at the commit completed and none ended badly, since a job whose log was not read could have failed it', () => {
    const ran = job('test', 'success', [{ path: 'test/total.test.js', outcome: 'passed' }])
    for (const [other, why] of [[check('lint', 'failure'), 'another check failed'], [check('e2e', 'cancelled'), 'another check was cancelled'], [check('e2e', null), 'another check is still running']] as const) {
      assert.deepEqual(receiptsAtHead(hosted([check('test'), other], { ci: [ran] }), HEAD, TESTS), [], why)
    }
    assert.equal(passedAtHead(hosted([check('test'), check('lint'), check('reviews', null)], { ci: [ran] }), HEAD, TESTS).length, 1, 'a check that waits on people is no CI')
  })

  it("takes a job that tested a pull request's merge with its base as a run of the commit only where the commit holds that base", () => {
    const BASE = 'c'.repeat(40)
    const merged = (tested: Pick<CiJob, 'merge' | 'mergeHead' | 'mergeBase' | 'checkedOut'>) => hosted([check('test')], { ci: [job('test', 'success', [{ path: 'test/total.test.js', outcome: 'passed' }], [], tested)] })
    const MERGED = 'd'.repeat(40)
    const ofHead = { merge: true, mergeHead: HEAD, mergeBase: BASE, checkedOut: MERGED }
    assert.deepEqual(passedAtHead(merged(ofHead), HEAD, TESTS), [], 'a merge with a base the commit does not hold is other content')
    assert.deepEqual(passedAtHead(merged(ofHead), HEAD, TESTS, new Set([BASE])).map((receipt) => receipt.path), ['test/total.test.js'], 'a merge with a base the commit holds is the commit itself')
    assert.deepEqual(passedAtHead(merged({ ...ofHead, mergeHead: OTHER }), HEAD, TESTS, new Set([BASE])), [], 'a merge of another head')
    assert.deepEqual(passedAtHead(merged({ merge: true, checkedOut: MERGED }), HEAD, TESTS, new Set([BASE])), [], 'a merge whose base the log does not name')
    assert.deepEqual(passedAtHead(merged({ merge: false }), HEAD, TESTS), [], 'a job whose checkout the log does not show, such as one cut short')
    assert.deepEqual(passedAtHead(merged({ merge: false, checkedOut: OTHER }), HEAD, TESTS), [], 'a job that checked out another commit')
    assert.deepEqual(passedAtHead(merged({}), HEAD, TESTS), [], 'a job read before what it checked out was asked')
    const failed = hosted([check('test', 'failure')], { ci: [job('test', 'failure', [{ path: 'test/total.test.js', outcome: 'failed' }], [], { merge: true, mergeHead: HEAD, mergeBase: BASE, checkedOut: MERGED })] })
    assert.deepEqual(receiptsAtHead(failed, HEAD, TESTS), [], "a merge's failure is not the commit's either")
  })

  it('reads nothing from a job that was cancelled, skipped, neutral or is still running, whatever it printed first', () => {
    for (const conclusion of ['cancelled', 'skipped', 'neutral', 'stale', 'action_required', 'startup_failure', null]) {
      const checks = hosted([check('test', conclusion)], { ci: [job('test', conclusion, [ran('test/total.test.js'), ran('test/tax.test.js', 'failed')], ['minitest'])] })
      assert.deepEqual(receiptsAtHead(checks, HEAD, TESTS), [], String(conclusion))
    }
  })

  it('reads nothing from results that are not complete results of the commit reviewed', () => {
    assert.deepEqual(receiptsAtHead(green, OTHER, TESTS), [], 'results of another commit')
    assert.deepEqual(receiptsAtHead({ ...green, headSha: OTHER }, HEAD, TESTS), [])
    assert.deepEqual(receiptsAtHead({ ...green, checks: [{ ...check('test'), headSha: OTHER }] }, HEAD, TESTS), [], 'a check of another commit among them')
    assert.deepEqual(receiptsAtHead({ ...green, truncated: true }, HEAD, TESTS), [], 'a list that was cut short')
    assert.deepEqual(receiptsAtHead({ ...green, status: 'unknown' }, HEAD, TESTS), [])
    assert.deepEqual(receiptsAtHead(hosted([check('test')]), HEAD, TESTS), [], 'checks that passed with no job log read name no file')
  })

  it('never passes a file that any finished job failed, and keeps a failure only from a job that failed or ran out of time', () => {
    const failing = (conclusion: string | null) => hosted([check('test'), check('again', conclusion)], {
      ci: [job('test', 'success', [ran('test/total.test.js'), ran('test/tax.test.js')]), job('again', conclusion, [ran('test/total.test.js', 'failed')])],
    })
    // With a check that failed, no pass stands, and the failure is kept.
    for (const conclusion of ['failure', 'timed_out']) {
      assert.deepEqual(receiptsAtHead(failing(conclusion), HEAD, TESTS).map((receipt) => [receipt.path, receipt.outcome, receipt.job]), [['test/total.test.js', 'failed', 'again']], conclusion)
      assert.deepEqual(passedAtHead(failing(conclusion), HEAD, TESTS), [], conclusion)
    }
    // A failure a job printed before it was cancelled, or before it has ended, is no result of its own, and still holds every pass back.
    for (const conclusion of ['cancelled', null]) {
      assert.deepEqual(receiptsAtHead(failing(conclusion), HEAD, TESTS), [], String(conclusion))
    }
    // A job that ended well but printed a failure for a file, such as a retry, never passes that file.
    const retried = hosted([check('test')], { ci: [job('test', 'success', [ran('test/total.test.js', 'failed'), ran('test/tax.test.js')])] })
    assert.deepEqual(passedAtHead(retried, HEAD, TESTS).map((receipt) => receipt.path), ['test/tax.test.js'])
  })
})

/** A changed function no local test could run for, at its floor once levelled. */
function part(id: string, more: Partial<ReviewNode> = {}): ReviewNode {
  return {
    id,
    kind: 'function',
    symbol: id,
    path: `src/${id}.js`,
    lines: [1, 3],
    change: 'modified',
    changed_lines: [2],
    entries: [],
    facts: {
      effect: { value: 'behaviour', evidence: 'executable lines changed' },
      proof: { value: 'unknown', evidence: 'the test command could not start: bundler is missing' },
      exposure: { value: 'everyone', evidence: 'no condition' },
      undo: { value: 'rollback', evidence: 'revert' },
    },
    extras: {},
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: null,
    critical: false,
    findings: [],
    watch: null,
    questions: [],
    ...more,
  }
}

const PASSED = hosted([check('Required CI'), check('lint')])
const FILES = [{ path: 'src/total.js', status: 'modified' }, { path: 'test/total.test.js', status: 'added' }]

describe('applyCiPassed', () => {
  it("marks each of a part's tests that ran only in CI with its job, and proves the part by CI when its own tests passed there, whatever else CI did", () => {
    const tested = (id: string, tests: ReviewNode['tests']) => part(id, { tests })
    const nodes = [
      tested('total', [{ path: 'test/total.test.js', relation: 'edited', found: 'diff', lifecycle: false, at_head: 'not-run' }]),
      tested('tax', [{ path: 'test/tax.test.js', relation: 'before', found: 'import', lifecycle: false, at_head: 'not-run' }]),
      tested('round', [{ path: 'test/round.test.js', relation: 'before', found: 'scan', lifecycle: false, at_head: 'passed' }]),
    ]
    // CI as a whole failed: the per-file results still say which tests ran and how.
    const checks = hosted([check('javascript-tests', 'failure')], {
      ci: [{ name: 'javascript-tests', url: 'https://github.com/o/r/actions/runs/1/job/7', conclusion: 'failure', files: [{ path: 'test/total.test.js', outcome: 'passed' }, { path: '/home/runner/work/r/r/test/tax.test.js', outcome: 'failed' }, { path: 'test/round.test.js', outcome: 'failed' }], wholeSuites: [] }],
    })
    const result = applyCiPassed({ nodes, checks, head: HEAD, files: [] })
    assert.deepEqual(result.upgraded, ['total'])
    const [total, tax, round] = result.nodes
    assert.equal(total!.facts.proof.value, 'ci-passed')
    assert.equal(total!.facts.proof.evidence, 'Its tests passed in CI at this commit: test/total.test.js (javascript-tests); hobkin did not run them. Here: the test command could not start: bundler is missing')
    assert.deepEqual(total!.tests![0]!.ci, { outcome: 'passed', job: 'javascript-tests', url: 'https://github.com/o/r/actions/runs/1/job/7' })
    assert.equal(tax!.facts.proof.value, 'unknown', 'a test that failed in CI proves nothing')
    assert.equal(tax!.tests![0]!.ci?.outcome, 'failed')
    // A test that ran here keeps its own result.
    assert.equal(round!.tests![0]!.ci, undefined)
  })

  it('turns the unknown proof of each changed function into ci-passed once CI passed at the commit and the change has a test file, and nothing else', () => {
    const facts = (proof: ReviewNode['facts']['proof']['value'], effect: ReviewNode['facts']['effect']['value'] = 'behaviour') => ({ ...part('x').facts, proof: { value: proof, evidence: 'from the proof step' }, effect: { value: effect, evidence: '' } })
    const nodes = [
      part('total'),
      part('removed', { change: 'removed' }),
      part('constant', { kind: 'general' }),
      part('comment', { facts: facts('unknown', 'text') }),
      part('spec', { kind: 'test' }),
      part('direct', { facts: facts('isolated') }),
      part('untested', { facts: facts('none') }),
    ]
    const copy = structuredClone(nodes)
    const result = applyCiPassed({ nodes, checks: PASSED, head: HEAD, files: FILES })
    assert.deepEqual(nodes, copy, 'its input is left alone')
    assert.deepEqual(result.upgraded, ['total'])
    const total = result.nodes[0]!
    assert.equal(total.facts.proof.value, 'ci-passed')
    assert.equal(total.facts.proof.evidence, 'Tests passed in CI at this commit (Required CI and lint), with test/total.test.js in the change; hobkin did not run them. Here: the test command could not start: bundler is missing')
    assert.deepEqual(result.nodes.slice(1), copy.slice(1))
  })

  it('changes nothing when CI did not pass at the commit, or the change has no test file it keeps', () => {
    const nodes = [part('total')]
    const none = (checks: HostedChecks, files: { path: string; status: string }[]) => applyCiPassed({ nodes, checks, head: HEAD, files }).upgraded
    assert.deepEqual(none(hosted([check('Required CI', null)]), FILES), [])
    assert.deepEqual(none(PASSED, [{ path: 'src/total.js', status: 'modified' }]), [])
    assert.deepEqual(none(PASSED, [{ path: 'src/total.js', status: 'modified' }, { path: 'test/total.test.js', status: 'deleted' }]), [])
    assert.deepEqual(none(PASSED, [{ path: 'test/total.test.js', status: 'removed' }, { path: 'test/cart.test.js', status: 'unchanged' }]), [])
  })

  it('brings a saved review up to date: the floor, its reason and its finding on each part, and the lines and facts of the units that tell it', () => {
    const levelled = applyRiskEvents([part('total'), part('save', { facts: { ...part('x').facts, effect: { value: 'data', evidence: 'write on line 2' } } })], []).nodes
    const unitOf = (node: ReviewNode): Unit => ({
      id: `u-${node.id}`, title: node.id, level: 'mid', critical: false, nodes: [node.id], grouping: 'single', story_order: 1, where: '', what: '', code: [],
      facts: node.facts, why_level: [...node.level!.why, ...node.findings.map((finding) => finding.text)], would_change: [], watch: { signals: [], gaps: [] }, questions: [], reading_minutes: 1,
    })
    const units = levelled.map(unitOf)
    const result = applyCiPassed({ nodes: levelled, units, checks: PASSED, head: HEAD, files: FILES })
    assert.deepEqual(result.upgraded, ['total', 'save'])
    const [total, save] = result.nodes
    assert.deepEqual([total!.level!.floor, total!.level!.rule, total!.level!.current, total!.level!.why], ['mid', 5, 'mid', ['Tests passed in CI at this commit; hobkin did not run them, so which lines they reach is not shown.']])
    assert.deepEqual(total!.findings, [], 'tests ran in CI: no test is missing')
    assert.deepEqual([save!.level!.rule, save!.findings], [4, []])
    assert.deepEqual(result.lines.total, [
      { from: 'No test that ran shows these lines work.', to: 'Tests passed in CI at this commit; hobkin did not run them, so which lines they reach is not shown.' },
      { from: 'no test that ran shows the change', to: null },
    ])
    assert.deepEqual(result.units!.map((unit) => unit.why_level), [
      ['Tests passed in CI at this commit; hobkin did not run them, so which lines they reach is not shown.'],
      ['It changes data it writes, sends or keeps, everyone runs it, and tests passed in CI at this commit; hobkin did not run them.'],
    ])
    assert.deepEqual(result.units!.map((unit) => unit.facts.proof), [total!.facts.proof, save!.facts.proof])
    // Replayed from its floors, the part comes out the same: the upgrade is what the rules give.
    assert.deepEqual(applyRiskEvents(result.nodes, []).nodes, result.nodes)
  })
})
