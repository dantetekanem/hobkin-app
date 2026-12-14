import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CiJob } from '../src/ci-receipts.ts'
import { applyCiPassed, checksPending, ciPassedAtHead, hasBadConclusion, isStaleSuccessOverFailure, passedAtHead, receiptsAtHead } from '../src/hosted-checks.ts'
import { applyRiskEvents } from '../src/risk.ts'
import type { HostedChecks, ReviewNode, Unit } from '../src/types.ts'

const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const BASE = 'c'.repeat(40)
const MERGED = 'd'.repeat(40)
const URL = 'https://github.com/o/r/actions/runs/1/job/7'

type Check = HostedChecks['checks'][number]
const check = (name: string, conclusion: string | null = 'success', status = conclusion === null ? 'in_progress' : 'completed'): Check => ({ name, status, conclusion, headSha: HEAD })
const hosted = (checks: Check[], more: Partial<HostedChecks> = {}): HostedChecks => ({ status: 'available', headSha: HEAD, checks, truncated: false, ...more })
const job = (
  name: string,
  conclusion: string | null,
  files: CiJob['files'],
  wholeSuites: CiJob['wholeSuites'] = [],
  tested: Pick<CiJob, 'merge' | 'mergeHead' | 'mergeBase' | 'checkedOut'> = { merge: false, checkedOut: HEAD },
  url = `${URL}/${name}`,
): CiJob => ({ name, url, conclusion, files, wholeSuites, ...tested })
const ran = (path: string, outcome: 'passed' | 'failed' = 'passed') => ({ path, outcome })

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

describe('hasBadConclusion and isStaleSuccessOverFailure', () => {
  it('rejects out-of-order stale successes overwriting a newer failure while allowing genuine newer reruns', () => {
    const failed = hosted([check('Tests', 'failure'), check('Lint', 'success')], {
      ci: [job('Tests', 'failure', [ran('test/total.test.js', 'failed')], [], { merge: false, checkedOut: HEAD }, 'https://github.com/o/r/actions/runs/20/job/200')],
    })
    assert.equal(hasBadConclusion(failed, HEAD), true)

    const fewerChecks = hosted([check('Tests', 'success')])
    assert.equal(isStaleSuccessOverFailure(failed, fewerChecks, HEAD), true, 'fewer checks cannot overwrite failure')

    const pendingAgain = hosted([check('Tests', null), check('Lint', 'success')])
    assert.equal(isStaleSuccessOverFailure(failed, pendingAgain, HEAD), true, 'pending snapshot cannot overwrite failure')

    const olderStamp = hosted([check('Tests', 'success'), check('Lint', 'success')], {
      ci: [job('Tests', 'success', [ran('test/total.test.js')], [], { merge: false, checkedOut: HEAD }, 'https://github.com/o/r/actions/runs/10/job/100')],
    })
    assert.equal(isStaleSuccessOverFailure(failed, olderStamp, HEAD), true, 'older job stamp cannot overwrite failure')

    const sameCountNoCi = hosted([check('Tests', 'success'), check('Lint', 'success')])
    assert.equal(isStaleSuccessOverFailure(failed, sameCountNoCi, HEAD), true, 'same check count without newer run cannot overwrite failure')

    const newerRerun = hosted([check('Tests', 'success'), check('Lint', 'success')], {
      ci: [job('Tests', 'success', [ran('test/total.test.js')], [], { merge: false, checkedOut: HEAD }, 'https://github.com/o/r/actions/runs/21/job/210')],
    })
    assert.equal(isStaleSuccessOverFailure(failed, newerRerun, HEAD), false, 'strictly newer completed run is allowed')
  })
})

describe('receiptsAtHead', () => {
  const TESTS = ['test/total.test.js', 'test/tax.test.js', 'test/models/cart_test.rb']
  const green = hosted([check('test')], { ci: [job('test', 'success', [ran('test/total.test.js')])] })

  it('takes a file as passed only from a job that ended in success at exactly the commit, and says which job', () => {
    assert.deepEqual(passedAtHead(green, HEAD, TESTS), [{ path: 'test/total.test.js', outcome: 'passed', job: 'test', url: `${URL}/test` }])
  })

  it('takes only a file a log names: a whole suite that passed names none, and can leave folders or packages out', () => {
    const suite = hosted([check('rails'), check('bun')], { ci: [job('rails', 'success', [], ['minitest']), job('bun', 'success', [], ['script'])] })
    assert.deepEqual(receiptsAtHead(suite, HEAD, [...TESTS, 'test/system/checkout_test.rb']), [])
  })

  it('lets a pass stand only when every CI check at the commit completed and none ended badly, since a job whose log was not read could have failed it', () => {
    const passedJob = job('test', 'success', [{ path: 'test/total.test.js', outcome: 'passed' }])
    for (const [other, why] of [[check('lint', 'failure'), 'another check failed'], [check('e2e', 'cancelled'), 'another check was cancelled'], [check('e2e', null), 'another check is still running']] as const) {
      assert.deepEqual(receiptsAtHead(hosted([check('test'), other], { ci: [passedJob] }), HEAD, TESTS), [], why)
    }
    assert.equal(passedAtHead(hosted([check('test'), check('lint'), check('reviews', null)], { ci: [passedJob] }), HEAD, TESTS).length, 1, 'a check that waits on people is no CI')
  })

  it("takes a job that tested a pull request's merge with its base as a run of the commit only where the commit holds that base", () => {
    const merged = (tested: Pick<CiJob, 'merge' | 'mergeHead' | 'mergeBase' | 'checkedOut'>) => hosted([check('test')], { ci: [job('test', 'success', [{ path: 'test/total.test.js', outcome: 'passed' }], [], tested)] })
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
    for (const conclusion of ['failure', 'timed_out']) {
      assert.deepEqual(receiptsAtHead(failing(conclusion), HEAD, TESTS).map((receipt) => [receipt.path, receipt.outcome, receipt.job]), [['test/total.test.js', 'failed', 'again']], conclusion)
      assert.deepEqual(passedAtHead(failing(conclusion), HEAD, TESTS), [], conclusion)
    }
    for (const conclusion of ['cancelled', null]) {
      assert.deepEqual(receiptsAtHead(failing(conclusion), HEAD, TESTS), [], String(conclusion))
    }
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

const FILES = [{ path: 'src/total.js', status: 'modified' }, { path: 'test/total.test.js', status: 'added' }]
const linkedTest = (path: string, at_head: NonNullable<ReviewNode['tests']>[number]['at_head'] = 'not-run') => ({
  path,
  relation: 'edited' as const,
  found: 'diff' as const,
  lifecycle: false,
  at_head,
})
const strictPassFor = (...paths: string[]): HostedChecks => hosted([check('javascript-tests')], {
  ci: [job('javascript-tests', 'success', paths.map((path) => ran(path, 'passed')))],
})

describe('applyCiPassed', () => {
  it('upgrades a provable unknown node to ci-passed ONLY with strict per-file passing receipts at head, saving priorProof', () => {
    const facts = (proof: ReviewNode['facts']['proof']['value'], effect: ReviewNode['facts']['effect']['value'] = 'behaviour') => ({
      ...part('x').facts,
      proof: { value: proof, evidence: 'from the proof step' },
      effect: { value: effect, evidence: '' },
    })
    const nodes = [
      part('total', { tests: [linkedTest('test/total.test.js')] }),
      part('removed', { change: 'removed', tests: [linkedTest('test/total.test.js')] }),
      part('constant', { kind: 'general', tests: [linkedTest('test/total.test.js')] }),
      part('comment', { facts: facts('unknown', 'text'), tests: [linkedTest('test/total.test.js')] }),
      part('spec', { kind: 'test', tests: [linkedTest('test/total.test.js')] }),
      part('direct', { facts: facts('isolated'), tests: [linkedTest('test/total.test.js')] }),
      part('untested', { facts: facts('none'), tests: [linkedTest('test/total.test.js')] }),
      part('localOnly', { tests: [linkedTest('test/total.test.js', 'passed')] }),
    ]
    const copy = structuredClone(nodes)
    const checks = strictPassFor('test/total.test.js')
    const result = applyCiPassed({ nodes, checks, head: HEAD, files: FILES })
    assert.deepEqual(nodes, copy, 'its input is left alone')
    assert.deepEqual(result.upgraded, ['total'])
    assert.deepEqual(result.revoked, [])
    const total = result.nodes[0]!
    assert.equal(total.facts.proof.value, 'ci-passed')
    assert.equal(total.facts.proof.evidence, 'Its tests passed in CI at this commit: test/total.test.js (javascript-tests); hobkin did not run them. Here: the test command could not start: bundler is missing')
    assert.deepEqual(total.extras.priorProof, copy[0]!.facts.proof)
    assert.deepEqual(total.tests![0]!.ci, { outcome: 'passed', job: 'javascript-tests', url: `${URL}/javascript-tests` })
    // A test that ran locally keeps its own result without ci annotation or upgrade.
    assert.equal(result.nodes.at(-1)!.facts.proof.value, 'unknown')
    assert.equal(result.nodes.at(-1)!.tests![0]!.ci, undefined)
  })

  it('NEVER grants ci-passed from loose aggregate checks, lint-only CI, whole-suite guesses, wrong checkouts, truncated checks, or failing CI', () => {
    const nodes = [part('total', { tests: [linkedTest('test/total.test.js')] })]
    const lintOnly = hosted([check('Required CI'), check('lint')])
    const wholeSuite = hosted([check('bun')], { ci: [job('bun', 'success', [], ['script'])] })
    const wrongCheckout = hosted([check('javascript-tests')], { ci: [job('javascript-tests', 'success', [ran('test/total.test.js')], [], { merge: false, checkedOut: OTHER })] })
    const unheldMerge = hosted([check('javascript-tests')], { ci: [job('javascript-tests', 'success', [ran('test/total.test.js')], [], { merge: true, mergeHead: HEAD, mergeBase: BASE, checkedOut: MERGED })] })
    const truncated = hosted([check('javascript-tests')], { truncated: true, ci: [job('javascript-tests', 'success', [ran('test/total.test.js')])] })
    const incomplete = hosted([check('javascript-tests'), check('e2e', null)], { ci: [job('javascript-tests', 'success', [ran('test/total.test.js')])] })
    const otherFailed = hosted([check('javascript-tests', 'failure')], {
      ci: [job('javascript-tests', 'failure', [ran('test/total.test.js', 'passed'), ran('test/tax.test.js', 'failed')])],
    })
    const unrelatedFile = strictPassFor('test/unrelated.test.js')

    for (const [label, checks] of [
      ['aggregate/lint-only with unrelated changed test', lintOnly],
      ['whole-suite guess', wholeSuite],
      ['wrong checkout SHA', wrongCheckout],
      ['PR merge with unheld base', unheldMerge],
      ['truncated checks', truncated],
      ['incomplete checks', incomplete],
      ['job ended in failure', otherFailed],
      ['unrelated test file passed', unrelatedFile],
    ] as const) {
      const result = applyCiPassed({ nodes, checks, head: HEAD, files: FILES })
      assert.deepEqual(result.upgraded, [], label)
      assert.equal(result.nodes[0]!.facts.proof.value, 'unknown', label)
    }

    // Passing held base allows the PR-merge job to grant strict credit.
    const heldResult = applyCiPassed({ nodes, checks: unheldMerge, head: HEAD, files: FILES, held: new Set([BASE]) })
    assert.deepEqual(heldResult.upgraded, ['total'])
    assert.equal(heldResult.nodes[0]!.facts.proof.value, 'ci-passed')
  })

  it('never upgrades a node when any of its linked tests failed in CI, and still records the failed receipt', () => {
    const nodes = [
      part('total', { tests: [linkedTest('test/total.test.js'), linkedTest('test/tax.test.js')] }),
    ]
    const checks = hosted([check('javascript-tests', 'failure')], {
      ci: [job('javascript-tests', 'failure', [ran('test/total.test.js', 'passed'), ran('/home/runner/work/r/r/test/tax.test.js', 'failed')])],
    })
    const result = applyCiPassed({ nodes, checks, head: HEAD, files: FILES })
    assert.deepEqual(result.upgraded, [])
    assert.equal(result.nodes[0]!.facts.proof.value, 'unknown')
    assert.equal(result.nodes[0]!.tests![0]!.ci, undefined, 'failed CI check invalidates pass receipt')
    assert.equal(result.nodes[0]!.tests![1]!.ci?.outcome, 'failed')
  })

  it('brings a saved review up to date on upgrade AND revokes ci-passed cleanly back to priorProof when CI fails or invalidates', () => {
    const raw = [
      part('total', { tests: [linkedTest('test/total.test.js')] }),
      part('save', { facts: { ...part('x').facts, effect: { value: 'data', evidence: 'write on line 2' } }, tests: [linkedTest('test/save.test.js')] }),
    ]
    const levelled = applyRiskEvents(raw, []).nodes
    const unitOf = (node: ReviewNode): Unit => ({
      id: `u-${node.id}`, title: node.id, level: 'mid', critical: false, nodes: [node.id], grouping: 'single', story_order: 1, where: '', what: '', code: [],
      facts: node.facts, why_level: [...node.level!.why, ...node.findings.map((finding) => finding.text)], would_change: [], watch: { signals: [], gaps: [] }, questions: [], reading_minutes: 1,
    })
    const units = levelled.map(unitOf)

    // 1. Upgrade with strict receipts.
    const up = applyCiPassed({ nodes: levelled, units, checks: strictPassFor('test/total.test.js', 'test/save.test.js'), head: HEAD, files: FILES })
    assert.deepEqual(up.upgraded, ['total', 'save'])
    assert.deepEqual(up.revoked, [])
    const [total, save] = up.nodes
    assert.deepEqual([total!.level!.floor, total!.level!.rule, total!.level!.current, total!.level!.why], ['mid', 5, 'mid', ['Tests passed in CI at this commit; hobkin did not run them, so which lines they reach is not shown.']])
    assert.deepEqual(total!.findings, [], 'tests ran in CI: no missing-test floor finding')
    assert.deepEqual([save!.level!.rule, save!.findings], [4, []])
    assert.deepEqual(up.lines.total, [
      { from: 'No test that ran shows these lines work.', to: 'Tests passed in CI at this commit; hobkin did not run them, so which lines they reach is not shown.' },
      { from: 'no test that ran shows the change', to: null },
    ])
    assert.deepEqual(up.units!.map((unit) => unit.facts.proof), [total!.facts.proof, save!.facts.proof])
    assert.deepEqual(applyRiskEvents(up.nodes, []).nodes, up.nodes)

    // 2. Revoke when a failure arrives for test/total.test.js.
    const failedChecks = hosted([check('javascript-tests', 'failure')], {
      ci: [job('javascript-tests', 'failure', [ran('test/total.test.js', 'failed'), ran('test/save.test.js', 'passed')])],
    })
    const down = applyCiPassed({ nodes: up.nodes, units: up.units, checks: failedChecks, head: HEAD, files: FILES })
    assert.deepEqual(down.upgraded, [])
    assert.deepEqual(down.revoked, ['total', 'save'])
    const [revokedTotal, revokedSave] = down.nodes
    assert.deepEqual(revokedTotal!.facts.proof, levelled[0]!.facts.proof, 'priorProof restored exactly')
    assert.deepEqual(revokedSave!.facts.proof, levelled[1]!.facts.proof)
    assert.equal(revokedTotal!.extras.priorProof, undefined)
    assert.equal(revokedTotal!.tests![0]!.ci?.outcome, 'failed', 'failed CI receipt recorded')
    assert.equal(revokedSave!.tests![0]!.ci, undefined, 'stale CI pass cleared')
    assert.deepEqual(revokedTotal!.level!.why, ['No test that ran shows these lines work.'])
    assert.deepEqual(revokedTotal!.findings.map((f) => f.rule), ['not-shown-by-a-test'])
    assert.deepEqual(revokedSave!.findings.map((f) => f.rule), ['tests-not-run'])
    assert.deepEqual(down.units!.map((unit) => unit.why_level), units.map((unit) => unit.why_level))
    assert.deepEqual(down.units!.map((unit) => unit.facts.proof), [revokedTotal!.facts.proof, revokedSave!.facts.proof])
    assert.deepEqual(applyRiskEvents(down.nodes, []).nodes, down.nodes)

    // 3. Also revokes when checks become pending, truncated, wrong checkout, or wrong headSha, and restores legacy ci-passed without priorProof.
    const legacy = structuredClone(up.nodes[0]!)
    delete legacy.extras.priorProof
    for (const bad of [
      hosted([check('javascript-tests', null)]),
      hosted([check('javascript-tests')], { truncated: true, ci: [job('javascript-tests', 'success', [ran('test/total.test.js')])] }),
      hosted([check('javascript-tests')], { ci: [job('javascript-tests', 'success', [ran('test/total.test.js')], [], { merge: false, checkedOut: OTHER })] }),
      hosted([check('javascript-tests')], { headSha: OTHER, ci: [job('javascript-tests', 'success', [ran('test/total.test.js')])] }),
    ]) {
      const revoked = applyCiPassed({ nodes: [legacy], checks: bad, head: HEAD, files: FILES })
      assert.deepEqual(revoked.revoked, ['total'])
      assert.equal(revoked.nodes[0]!.facts.proof.value, 'unknown')
      assert.equal(revoked.nodes[0]!.facts.proof.evidence, 'the test command could not start: bundler is missing')
      assert.equal(revoked.nodes[0]!.tests![0]!.ci, undefined)
    }
  })
})
