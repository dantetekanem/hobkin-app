import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { scoresOf } from '../src/cli/work/classified.mjs';
import { fileItem, readItems, updateItem } from '../src/cli/work/store.mjs';
import { recordGrades } from '../src/cli/work/review-grades.mjs';
import { branched, git } from './helpers/work-fixture.mjs';
import { NOW, scored, survey, workspace } from './helpers/yolo-fixture.mjs';

/** Finished work with no grades yet, on a branch of its own. */
function ungraded(h, title, state = 'branch') {
  const branch = `hobkin/${title.toLowerCase().replaceAll(' ', '-')}`;
  branched(h.checkouts.api, branch);
  const head = git(h.checkouts.api, 'rev-parse', branch);
  const { id } = fileItem(h.root, 'api', { key: title, kind: 'fix', title, brief: 'Evidence and first change.' }, NOW);
  updateItem(h.root, 'api', id, { state, branch, proof: 'The spec passes.' }, NOW);
  return { id, head, base: git(h.checkouts.api, 'rev-parse', 'main') };
}
const grades = (head, change = {}) => ({ kind: 'bug-fix', scores: scored({ safety: 9 }), head, ...change });
const itemOf = (h, id) => readItems(h.root, 'api').find(item => item.id === id);

test('recordGrades refuses fewer than five scores, an unknown or unfinished item and a head that is not the current one, and accepts a complete record', async t => {
  const h = workspace(t);
  const change = ungraded(h, 'Fix login');
  const { coverage, ...four } = scored();

  assert.throws(() => recordGrades(h.root, 'api', change.id, grades(change.head, { scores: four })), /coverage needs a whole score from 1 to 10/);
  assert.throws(() => recordGrades(h.root, 'api', change.id, grades(change.head, { kind: 'refactor' })), /kind must be one of/);
  assert.throws(() => recordGrades(h.root, 'api', change.id, grades('abc')), /head/);
  assert.throws(() => recordGrades(h.root, 'api', change.id, grades(change.head, { rate: 10 })), /sends no rate/);
  assert.throws(() => recordGrades(h.root, 'api', 'nope', grades(change.head)), /no item nope/);
  const open = ungraded(h, 'Fix logout', 'open');
  assert.throws(() => recordGrades(h.root, 'api', open.id, grades(open.head)), /is open, not finished work/);
  assert.equal(itemOf(h, change.id).review, undefined, 'nothing was written');

  // The survey read the branch at its head: ratings for another commit are refused.
  await survey(h);
  assert.throws(() => recordGrades(h.root, 'api', change.id, grades('b'.repeat(40))), /are for bbbbbbb, and "Fix login" is at/);

  const kept = recordGrades(h.root, 'api', change.id, grades(change.head, { base: change.base, missing: 'A request test.' }), NOW);
  assert.deepEqual(Object.keys(kept).toSorted(), ['at', 'base', 'by', 'head', 'kind', 'missing', 'scores']);
  assert.deepEqual([kept.by, kept.at, kept.kind, kept.head, kept.scores.safety.score], ['change-review', new Date(NOW).toISOString(), 'bug-fix', change.head, 9]);
  assert.deepEqual(itemOf(h, change.id).review, kept);
});

test('the same rating sent again keeps the time it was made, and a new one gets its own', async t => {
  const h = workspace(t);
  const change = ungraded(h, 'Fix login');
  const sent = grades(change.head, { base: change.base, missing: 'A request test.' });
  const first = recordGrades(h.root, 'api', change.id, sent, NOW);
  const before = itemOf(h, change.id);

  // Hobkin sends every rating again after it starts: the change was not rated anew by that.
  assert.deepEqual(recordGrades(h.root, 'api', change.id, sent, NOW + 3_600_000), first);
  assert.deepEqual(itemOf(h, change.id), before, 'nothing about the change moved');

  const other = recordGrades(h.root, 'api', change.id, { ...sent, scores: scored({ safety: 8 }) }, NOW + 7_200_000);
  assert.equal(other.at, new Date(NOW + 7_200_000).toISOString());
  assert.deepEqual(itemOf(h, change.id).review, other);
});

test('the item command takes no review from a run', async t => {
  const h = workspace(t);
  const change = ungraded(h, 'Fix login');
  updateItem(h.root, 'api', change.id, { reviewAsked: true }, NOW);

  await runWorkCommand(h.root, ['item', 'api'], Readable.from([JSON.stringify({ id: change.id, state: 'branch', review: grades(change.head) })]));

  assert.equal(itemOf(h, change.id).review, undefined);
  assert.equal(itemOf(h, change.id).state, 'branch', 'the rest of what the run said is kept');
});

test('recordGrades persists score facts, missing, and validated decision, and rejects invalid decision payloads', async t => {
  const h = workspace(t);
  const change = ungraded(h, 'Fix empty input');
  await survey(h);
  const scoresWithFacts = {
    ...scored({ coverage: 7, proof: 7, safety: 9, visibility: 9, rollback: 9 }),
    coverage: { score: 7, evidence: 'Unit test covers non-empty input.', facts: ['n1:proof', 't1:test'] },
    proof: { score: 7, evidence: 'CI ran lint only; empty input untested.', facts: ['n1:missing-test'] },
  };
  const decision = {
    policyVersion: 1,
    candidate: { base: change.base, head: change.head, effectiveTree: 'c'.repeat(40) },
    risk: 'safe',
    proof: 'missing',
    eligibility: 'held',
    requirements: [{
      id: 'A1',
      summary: 'Empty input returns zero.',
      mandatory: true,
      state: 'missing',
      evidenceIds: ['ev-1'],
      expected: 'Returns 0 on empty input',
      observed: 'No test covers empty input',
    }],
    evidenceIds: ['ev-1'],
    blockingReasons: ['A1 has no demonstrated test for empty input'],
    nextAction: 'Add a test verifying empty input returns 0.',
  };

  // Invalid decision shapes fail closed before writing.
  assert.throws(() => recordGrades(h.root, 'api', change.id, {
    base: change.base, kind: 'bug-fix', head: change.head, scores: scoresWithFacts,
    decision: { ...decision, policyVersion: 2 },
  }, NOW), /policyVersion/);
  assert.throws(() => recordGrades(h.root, 'api', change.id, {
    base: change.base, kind: 'bug-fix', head: change.head, scores: scoresWithFacts,
    decision: { ...decision, candidate: { ...decision.candidate, head: 'e'.repeat(40) } },
  }, NOW), /candidate\.head/);
  assert.throws(() => recordGrades(h.root, 'api', change.id, {
    base: change.base, kind: 'bug-fix', head: change.head, scores: scoresWithFacts,
    decision: { ...decision, candidate: { ...decision.candidate, base: 'd'.repeat(40) } },
  }, NOW), /decision base/);
  assert.throws(() => recordGrades(h.root, 'api', change.id, {
    base: change.base, kind: 'bug-fix', head: change.head, scores: scoresWithFacts,
    decision: { ...decision, requirements: [{ ...decision.requirements[0], state: 'bogus' }] },
  }, NOW), /requirement state/);
  assert.throws(() => recordGrades(h.root, 'api', change.id, {
    base: change.base, kind: 'bug-fix', head: change.head,
    scores: { ...scoresWithFacts, coverage: { score: 7, evidence: 'ok', facts: [''] } },
  }, NOW), /coverage facts/);
  assert.equal(itemOf(h, change.id).review, undefined);

  const kept = recordGrades(h.root, 'api', change.id, {
    base: change.base,
    kind: 'bug-fix',
    head: change.head,
    scores: scoresWithFacts,
    missing: 'Test empty input.',
    decision,
  }, NOW);

  assert.deepEqual(kept.scores.coverage.facts, ['n1:proof', 't1:test']);
  assert.deepEqual(kept.scores.proof.facts, ['n1:missing-test']);
  assert.equal(kept.missing, 'Test empty input.');
  assert.deepEqual(kept.decision, decision);
  assert.deepEqual(itemOf(h, change.id).review, kept);

  const derived = scoresOf(kept);
  assert.deepEqual(derived.decision, decision);
  assert.equal(derived.missing, 'Test empty input.');
  assert.deepEqual(derived.scores.coverage.facts, ['n1:proof', 't1:test']);
});
