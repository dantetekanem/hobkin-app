import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordGrades } from '../src/cli/work/review-grades.mjs';
import { takeProofWakes } from '../src/cli/work/proof-routing.mjs';
import { landBranch } from '../src/cli/work/tree.mjs';
import { git } from './helpers/work-fixture.mjs';
import { WorkDirector } from '../src/cli/work/director.mjs';
import { readUnmerged } from '../src/cli/work/unmerged.mjs';
import { workspace, finished, scored, survey, NOW } from './helpers/yolo-fixture.mjs';
import { holdsOf } from '../src/cli/work/yolo-pass.mjs';

const head = 'a'.repeat(40);
const spec = '_specs/010-routines/spec.md';
const tla = '_specs/tla/routines/RoutineSchedule.tla';
const testPath = 'host/test/routine-conformance.test.mjs';
const paths = [spec, spec.replace('spec.md', 'proof-coverage.json'), tla, tla.replace('.tla', '.cfg'), testPath];
const proofCoverage = { spec, models: [tla], tests: [testPath] };

function candidate() {
  const scores = Object.fromEntries(['proof', 'safety', 'rollback', 'coverage', 'visibility'].map(name => [name, { score: 10, evidence: name }]));
  return {
    yolo: { on: true, rate: 8 }, on: true, readiness: { ready: true }, landable: true, row: {},
    unit: { kind: 'branch', sha: head, behind: 0, area: '_specs/tla', size: { files: paths.length, additions: 85 }, conflict: false, paths: [...paths] },
    item: { state: 'branch', kind: 'improvement', review: { by: 'change-review', head, kind: 'state-machine', scores, proofCoverage } },
    models: [{ spec: tla, changed: true, state: 'holds', formal: true }],
  };
}
const reasons = asked => [...holdsOf(asked)].map(({ why }) => why);

test('native grades request one owner decision at the exact head, not another work item', t => {
  const h = workspace(t);
  const change = finished(h, 'Model scheduling');
  const grades = { kind: 'state-machine', head: change.head, scores: scored() };
  recordGrades(h.root, 'api', change.id, grades);
  assert.deepEqual(takeProofWakes(h.root), []);
  for (let n = 0; n < 2; n++) recordGrades(h.root, 'api', change.id, { ...grades, proofCoverage });
  assert.deepEqual(takeProofWakes(h.root), [{ slug: 'api', item: change.id, head: change.head }]);
  assert.deepEqual(takeProofWakes(h.root), []);
});

test('the owner rechecks native proof grades on its next tick without waiting for the half-hour survey', async t => {
  const h = workspace(t);
  const change = finished(h, 'Reviewable proof');
  await survey(h);
  const now = NOW + 1000;
  const owner = new WorkDirector({ root: h.root, now: () => now, gh: async () => '[]' });
  owner.surveyWork();
  assert.ok(!owner.surveying, 'the ordinary survey is not due');
  recordGrades(h.root, 'api', change.id, { kind: 'state-machine', head: change.head, scores: scored(), proofCoverage });
  owner.surveyWork();
  assert.ok(owner.surveying);
  await owner.surveying;
  assert.equal(readUnmerged(h.root).at, new Date(now).toISOString());
  owner.surveyWork();
  assert.ok(!owner.surveying, 'the notification was consumed once');
});

test('local landing refuses a branch ref moved after the decision without touching main', async t => {
  const h = workspace(t);
  const change = finished(h, 'Changed proof');
  const repo = h.checkouts.api;
  const tip = git(repo, 'rev-parse', 'main');
  await assert.rejects(landBranch({ repo, base: 'main', tip, branch: change.branch, expectedHead: tip, message: 'never merged' }), /moved/);
  assert.equal(git(repo, 'rev-parse', 'main'), tip);
});

test('only complete native evidence for this proof-only diff reaches the ordinary merge decision', () => {
  assert.deepEqual(reasons(candidate()), []);
  for (const [why, change] of Object.entries({
    'TLC alone': a => { delete a.models[0].formal; },
    'no executed conformance': a => { delete a.item.review.proofCoverage; },
    'other model': a => { a.models[0].spec = '_specs/tla/Other.tla'; },
    'mixed production diff': a => { a.unit.paths.push('host/src/routines.ts'); a.unit.size.files++; },
    'incomplete survey': a => { a.unit.readFailed = true; },
    'renamed or absent module': a => { a.unit.paths[2] = '_specs/tla/routines/Other.tla'; },
    'implementation on main moved': a => { a.unit.behind = 1; },
    'stale model-only carry': a => { a.item.review.head = 'b'.repeat(40); a.unit.sameCode = [a.item.review.head]; },
    'unresolved proof': a => { a.item.review.missing = 'joint invariant'; },
    'project publishes finished work as a PR': a => { a.project = { prMode: 'published' }; },
    'unreadable PR survey': a => { a.unit.pullsUnknown = true; },
    'branch has an open PR': a => { a.unit.kind = 'pr'; },
    'unsafe rating': a => { a.item.review.scores.safety.score = 4; },
    'not ready': a => { a.readiness.ready = false; },
    'project switch off': a => { a.on = false; },
    'global switch off': a => { a.yolo.on = false; },
  })) {
    const asked = candidate();
    change(asked);
    assert.notDeepEqual(reasons(asked), [], why);
  }
});

test('an otherwise eligible proof can obtain its first native receipt without bypassing any merge hold', () => {
  const asked = candidate();
  delete asked.item.review;
  const holds = [...holdsOf(asked)];
  assert.ok(holds.length > 0);
  assert.ok(holds.every(hold => hold.needsReview));
  asked.unit.behind = 1;
  assert.ok([...holdsOf(asked)].some(hold => !hold.needsReview));
});

test('a complete proof on a PR still obeys the PR switch and host protections', () => {
  const asked = candidate();
  Object.assign(asked.item, { state: 'pr', branch: 'hobkin/proof', pr: 'https://example.invalid/pull/1' });
  Object.assign(asked.unit, { kind: 'pr', url: asked.item.pr, review: 'REVIEW_REQUIRED', ci: 'pending' });
  assert.deepEqual(reasons(asked), ['automatic PR merges are off', 'its pull request needs a review approval', "its pull request's checks have not all passed at this commit: they are pending"]);
});

test('a proof request with a green partial report and no review receipt stays held, even without a manifest', () => {
  const asked = candidate();
  asked.item.title = 'Prove 010-routines with TLAPS and check code conformance';
  asked.item.proof = 'SANY, TLC, strict TLAPS and conformance all passed';
  delete asked.item.review.proofCoverage;
  asked.unit.paths = [spec, tla, tla.replace('.tla', '.cfg')];
  asked.unit.size.files = 3;
  assert.match(reasons(asked).join('; '), /conformance/);
});
