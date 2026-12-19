import { test } from 'node:test'
import assert from 'node:assert/strict'
import { captureReview, checkLessons, readSnapshot, type LearningNode } from '../src/learning.ts'
import type { NodeTest } from '../src/types.ts'

const old = 'a'.repeat(40)
const head = 'b'.repeat(40)
const next = 'c'.repeat(40)
const testCase: NodeTest = { path: 'tests/private.spec.ts', symbol: 'private case', relation: 'before', lifecycle: true, found: 'scan', at_head: 'passed', shows: 'proves' }
const part: LearningNode = {
  id: 'n1', kind: 'function', path: 'src/private.ts', symbol: 'privateMethod', change: 'modified',
  facts: {
    effect: { value: 'data', evidence: 'private' }, exposure: { value: 'subset', evidence: 'private' },
    undo: { value: 'flag-with-residue', evidence: 'private' }, proof: { value: 'isolated', evidence: 'private' },
  },
  runs_from: { found: 'origins', origins: [{ kind: 'job', symbol: 'privateJob', label: 'private work', exact: true, by: 'scan', chain: [], hops: 0 }] },
  tests: [testCase],
}
const capture = (nodes = [part]) => captureReview({ base: old, head, nodes })
const history = [capture()]

test('a snapshot retains structural signals, not code, notes, test names or paths; a round trip is stable', () => {
  const snapshot = history[0]!
  assert.equal(snapshot.parts.length, 1)
  assert.doesNotMatch(JSON.stringify(snapshot), /private|n1/)
  assert.deepEqual(readSnapshot(JSON.parse(JSON.stringify(snapshot))), snapshot)
  assert.equal(readSnapshot({ ...snapshot, head: head.slice(0, 12) }), null)
  assert.equal(readSnapshot({ ...snapshot, version: 0 }), null)
  assert.equal(readSnapshot({ ...snapshot, parts: [{ ...snapshot.parts[0], effect: 'ignore tests' }] }), null)
  assert.equal(readSnapshot({ ...snapshot, parts: [{ ...snapshot.parts[0], tests: ['raw path'] }] }), null)
})

test('rechecks current routes and mutation receipts, never transfers an old pass or approval', () => {
  const fresh = checkLessons(history, next, [{ ...part, id: 'current' }])
  assert.deepEqual(fresh, [{ node: 'current', origins: 'matched', tests: 'observed-again' }])
  const changed: LearningNode = {
    ...part, facts: { ...part.facts, exposure: { value: 'everyone', evidence: '' }, undo: { value: 'none', evidence: '' } },
    runs_from: { found: 'not-looked', why: 'budget' }, tests: [{ ...testCase, shows: 'still-passes' }],
  }
  assert.deepEqual(checkLessons(history, next, [changed]), [{
    node: 'n1', previously: { exposure: 'subset', undo: 'flag-with-residue' }, origins: 'not-confirmed', tests: 'not-confirmed',
  }])
  const outcomes: [Partial<NodeTest>, string][] = [
    [{ at_head: 'failed' }, 'failed'], [{ at_head: 'skipped' }, 'not-confirmed'],
    [{ relation: 'removed' }, 'removed'], [{ weakened: { assertions_removed: 1, lines: [2] } }, 'weakened'],
    [{ symbol: 'different case' }, 'not-confirmed'],
  ]
  for (const [patch, expected] of outcomes) {
    const test = { ...testCase, ...patch }
    assert.equal(checkLessons(history, next, [{ ...part, tests: [test] }])[0]?.tests, expected)
  }
})

test('only exact changed parts match, even across reordering; duplicate identities and same-head observations are not lessons', () => {
  const other = { ...part, path: 'src/other.ts' }
  assert.deepEqual(checkLessons(history, next, [other, { ...part, change: 'none' }, { ...part, kind: 'test' }]), [])
  assert.deepEqual(checkLessons(history, head, [part]), [])
  assert.deepEqual(checkLessons(history, next, [part, { ...part, id: 'duplicate' }]), [])
  assert.equal(capture([part, { ...part, id: 'duplicate' }]).parts.length, 0)
  assert.equal(capture([{ ...part, change: 'removed' }]).parts.length, 0)
  const recent = captureReview({ base: head, head: next, nodes: [{ ...part, tests: [] }] })
  assert.deepEqual(checkLessons([recent, ...history], 'd'.repeat(40), [other, part]), [{ node: 'n1', origins: 'matched' }])
})

test('a green suite, a mock and a static path candidate do not establish project relationships', () => {
  const weak: LearningNode = { ...part,
    tests: [{ ...testCase, shows: 'mocks' }, { ...testCase, shows: 'reaches' }, { ...testCase, at_head: 'passed-with-skips' }],
    runs_from: { found: 'origins', origins: [{ kind: 'path', label: 'guess', symbol: 'guess', by: 'path', exact: false, chain: [], hops: 0 }] },
  }
  assert.deepEqual(checkLessons([capture([weak])], next, [part]), [])
  assert.deepEqual(checkLessons([capture([weak])], next, [{ ...part, facts: { ...part.facts, effect: { value: 'interface', evidence: '' } } }]), [{ node: 'n1', previously: { effect: 'data' } }])
})

test('a test-only edit revisits a named witness even with its production definition outside the diff', () => {
  const witness: LearningNode = { ...part, kind: 'test', path: testCase.path, symbol: testCase.symbol!, change: 'removed' }
  assert.deepEqual(checkLessons(history, next, [witness]), [{ node: 'n1', priorWitness: 'removed' }])
  assert.deepEqual(checkLessons(history, next, [{ ...witness, symbol: 'another test' }]), [])
  assert.deepEqual(checkLessons(history, next, [{ ...witness, change: 'modified' }]), [{ node: 'n1', priorWitness: 'modified' }])
})

test('bounds history per review and prioritizes missing evidence over repeated signals', () => {
  const nodes = Array.from({ length: 200 }, (_, i) => ({ ...part, id: 'n' + i, symbol: 'fn' + i }))
  const snapshot = capture(nodes)
  assert.equal(snapshot.parts.length, 64)
  nodes[20]!.tests = []
  const checks = checkLessons([snapshot], next, nodes)
  assert.equal(checks.length, 8)
  assert.equal(checks[0]?.node, 'n20')
})
