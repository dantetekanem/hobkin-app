import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateItem } from '../src/cli/work/store.mjs';
import { holdOf, holdsOf } from '../src/cli/work/yolo-pass.mjs';
import { holdProject, readinessOf, recordReadiness } from '../src/cli/work/yolo.mjs';
import { setYoloRules } from '../src/cli/work/yolo-rules.mjs';
import { allReady, brokenRun, makeReady, NOW, readinessItem, scored, survey, withSpec, workspace, writeRun } from './helpers/yolo-fixture.mjs';
import { git } from './helpers/work-fixture.mjs';

const stepOf = name => ({ user: { title: `Take the ${name} step`, step: `Do what the ${name} part needs, in the project's own files.` } });
const record = (h, parts) => {
  const { id } = readinessItem(h);
  updateItem(h.root, 'api', id, { state: 'doing' }, NOW);
  recordReadiness(h.root, 'api', parts, NOW);
  updateItem(h.root, 'api', id, { state: 'merged' }, NOW);
};
const holding = h => {
  const { ready, holds } = readinessOf(h.root, 'api');
  return [ready, holds];
};

test('each project switch lets go of its own hold only, and a held change names the setting that holds it', async t => {
  const h = workspace(t);
  makeReady(h, 'api', allReady({ tests: stepOf('tests'), rollback: stepOf('rollback') }));
  assert.deepEqual(holding(h), [false, ['testsPass', 'wayBackKnown']]);

  const asked = () => {
    const { ready, holds } = readinessOf(h.root, 'api');
    const yolo = { on: true, rate: 8 };
    return holdOf({ yolo, on: true, project: {}, readiness: { ready, holds }, landable: true, row: { holds: 0 }, item: { state: 'branch' } });
  };
  assert.deepEqual(asked(), { why: 'its project is not ready for YOLO mode', setting: 'testsPass' });

  setYoloRules(h.root, null, { testsPass: false });
  assert.deepEqual(holding(h), [false, ['wayBackKnown']]);
  assert.equal(asked().setting, 'wayBackKnown');
  setYoloRules(h.root, null, { wayBackKnown: false });
  assert.deepEqual(holding(h), [true, []]);
  setYoloRules(h.root, null, { testsPass: true, wayBackKnown: true });
  assert.deepEqual(holding(h), [false, ['testsPass', 'wayBackKnown']]);
  setYoloRules(h.root, 'api', { wayBackKnown: false });
  assert.deepEqual(holding(h), [false, ['testsPass']], 'a project\'s own switch lets go of its own hold');

  record(h, allReady());
  assert.deepEqual(holding(h), [true, []]);
  holdProject(h.root, 'api', { item: 'x', title: 'Fix login' }, NOW);
  assert.deepEqual(holding(h), [false, ['holdAfterRegression']]);
  assert.match(readinessOf(h.root, 'api').needs[0], /A regression showed after "Fix login"/);
  setYoloRules(h.root, null, { testsPass: false, noModelBreaks: false });
  assert.deepEqual(holding(h), [false, ['holdAfterRegression']], 'the other switches do not lift a regression hold');
  setYoloRules(h.root, null, { holdAfterRegression: false });
  assert.deepEqual(holding(h), [true, []]);
});

test('a model broken on the default branch is held by its own switch alone', async t => {
  const h = workspace(t);
  makeReady(h);
  withSpec(h);
  await survey(h);
  writeRun(h, 'main-broke', { head: git(h.checkouts.api, 'rev-parse', 'main'), ...brokenRun });
  assert.deepEqual(holding(h), [false, ['noModelBreaks']]);
  setYoloRules(h.root, null, { testsPass: false, wayBackKnown: false, holdAfterRegression: false });
  assert.deepEqual(holding(h), [false, ['noModelBreaks']]);
  setYoloRules(h.root, null, { noModelBreaks: false });
  assert.deepEqual(holding(h), [true, []]);
  assert.equal(readinessOf(h.root, 'api').parts.models.blocks, true, 'the part still says it breaks, and the switch is what lets go');
});

test('high numeric scores never override missing proof, contradicted proof, risky or held decisions; only an unexpired matching exception waives it', () => {
  const head = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  const baseAsked = (review, now = NOW) => ({
    yolo: { on: true, rate: 8 },
    on: true,
    project: {},
    readiness: { ready: true, holds: [] },
    landable: true,
    row: { holds: 0 },
    unit: { kind: 'branch', sha: head, diffBase: base, paths: ['src/app.mjs'], size: { files: 1, additions: 5, deletions: 0 }, conflict: false, area: 'src' },
    item: { state: 'branch', kind: 'fix', review: { by: 'change-review', kind: 'bug-fix', head, base, scores: scored(), ...review } },
    now,
  });

  // 10/10 scores with missing proof alone (no decision) still holds.
  const onlyMissing = [...holdsOf(baseAsked({ missing: 'Test empty input.' }))];
  assert.deepEqual(onlyMissing.map(h => h.why), ['its review says proof is still missing: Test empty input.']);

  // Held decision with missing proof and 10/10 scores surfaces blockingReasons.
  const heldDecision = {
    policyVersion: 1,
    candidate: { base, head },
    risk: 'safe',
    proof: 'missing',
    eligibility: 'held',
    requirements: [{ id: 'A1', summary: 'Empty input returns 0', mandatory: true, state: 'missing', evidenceIds: [] }],
    evidenceIds: [],
    blockingReasons: ['A1 has no demonstrated test'],
    nextAction: 'Run a test covering empty input.',
  };
  assert.deepEqual([...holdsOf(baseAsked({ missing: 'Test empty input.', decision: heldDecision }))].map(h => h.why), ['A1 has no demonstrated test']);

  // Contradicted proof with 10/10 scores holds even if eligibility were erroneously set to eligible.
  const contradicted = { ...heldDecision, proof: 'contradicted', eligibility: 'eligible', blockingReasons: ['A1 observed output contradicts expected 0'] };
  assert.deepEqual([...holdsOf(baseAsked({ decision: contradicted }))].map(h => h.why), ['A1 observed output contradicts expected 0']);

  // Risky decision with 10/10 scores holds.
  const risky = { ...heldDecision, risk: 'risky', proof: 'demonstrated', eligibility: 'eligible', blockingReasons: ['Destructive migration without guard'] };
  assert.deepEqual([...holdsOf(baseAsked({ decision: risky }))].map(h => h.why), ['Destructive migration without guard']);

  // Active unexpired exception matching scope waives the held missing-proof decision.
  const withException = {
    ...heldDecision,
    exception: { by: 'leo', scope: 'A1', reason: 'Temporary waiver for A1', expiresAt: new Date(NOW + 3600000).toISOString() },
  };
  assert.deepEqual([...holdsOf(baseAsked({ missing: 'Test empty input.', decision: withException }, NOW))], []);

  // Expired exception fails closed and holds again!
  assert.deepEqual([...holdsOf(baseAsked({ missing: 'Test empty input.', decision: withException }, NOW + 7200000))].map(h => h.why), ['A1 has no demonstrated test']);

  // Non-matching exception scope fails closed.
  const wrongScope = {
    ...heldDecision,
    exception: { by: 'leo', scope: 'A2', reason: 'Only waives A2', expiresAt: new Date(NOW + 3600000).toISOString() },
  };
  assert.deepEqual([...holdsOf(baseAsked({ decision: wrongScope }, NOW))].map(h => h.why), ['A1 has no demonstrated test']);

  // Demonstrated safe eligible decision with no missing proof passes cleanly.
  const demonstrated = {
    policyVersion: 1,
    candidate: { base, head },
    risk: 'safe',
    proof: 'demonstrated',
    eligibility: 'eligible',
    requirements: [{ id: 'A1', summary: 'Empty input returns 0', mandatory: true, state: 'proven', evidenceIds: ['ev-1'] }],
    evidenceIds: ['ev-1'],
    blockingReasons: [],
    nextAction: null,
  };
  assert.deepEqual([...holdsOf(baseAsked({ decision: demonstrated }, NOW))], []);
});
