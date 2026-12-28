import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepBar } from '../src/cli/work/bar.mjs';
import { updateItem } from '../src/cli/work/store.mjs';
import { holdOf, holdsOf, whoseTurn } from '../src/cli/work/yolo-pass.mjs';
import { holdProject, readinessOf, recordReadiness } from '../src/cli/work/yolo.mjs';
import { RULE_DEFAULTS, setYoloRules } from '../src/cli/work/yolo-rules.mjs';
import { allReady, brokenRun, makeReady, NOW, readinessItem, scored, SPEC, survey, withSpec, workspace, writeRun } from './helpers/yolo-fixture.mjs';
import { git } from './helpers/work-fixture.mjs';

const HOUR = 3600000;
const [HEAD, BASE, BEFORE] = ['a', 'b', 'c'].map(letter => letter.repeat(40));
// A score a rule gave, since nobody looked at the project's monitoring.
const BY_RULE = { score: 3, evidence: 'Nothing is known of its project\'s monitoring.', byRule: true };

/** What the pass reads of a finished change on a ready project that nothing holds, with what a test changes of it. `review: null` is one nobody rated. */
const askedWith = ({ review, item, unit, ...change } = {}) => ({
  yolo: { on: true, rate: 8 },
  on: true,
  project: {},
  readiness: { ready: true, holds: [] },
  landable: true,
  row: { holds: 0, head: HEAD },
  unit: { kind: 'branch', sha: HEAD, diffBase: BASE, paths: ['src/app.mjs'], size: { files: 1, additions: 5, deletions: 0 }, conflict: false, area: 'src', ...unit },
  item: { state: 'branch', kind: 'fix', review: review === null ? null : { by: 'change-review', kind: 'bug-fix', head: HEAD, base: BASE, scores: scored(), ...review }, ...item },
  rules: { ...RULE_DEFAULTS },
  now: NOW,
  ...change,
});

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

test('a regression holds a project until every part Hobkin does not check itself was recorded again since, however many runs that takes', t => {
  const h = workspace(t);
  makeReady(h);
  const at = new Date(NOW).toISOString();
  keepBar(h.root, 'api', { tests: { commit: HEAD, outcome: 'passed', line: '40 tests pass.', suites: [] }, rollback: { at, head: HEAD, line: 'Rehearsed.' } }, NOW);
  holdProject(h.root, 'api', { item: 'x', title: 'Fix login' }, NOW + HOUR);
  assert.match(readinessOf(h.root, 'api').needs[0], /^A regression showed after "Fix login" deployed\. Retry its readiness work once that is fixed\.$/);

  const { tests, ...rest } = allReady();
  const again = (names, hours) => {
    updateItem(h.root, 'api', readinessItem(h).id, { state: 'doing' }, NOW);
    recordReadiness(h.root, 'api', Object.fromEntries(names.map(name => [name, rest[name]])), NOW + hours * HOUR);
    return readinessOf(h.root, 'api');
  };
  const { needs } = again(['logs', 'errors'], 2);
  assert.deepEqual([holding(h), needs], [[false, ['holdAfterRegression']], [
    'A regression showed after "Fix login" deployed. These parts are still to be checked again since: slow queries, performance metrics, alerts, rollback and deploy.',
  ]]);
  again(['slowQueries', 'performance', 'alerts', 'rollback'], 3);
  assert.deepEqual(holding(h), [false, ['holdAfterRegression']]);
  // Hobkin's own check of the tests speaks for them, so no run has to.
  assert.deepEqual([again(['deploy'], 4).ready, holding(h)], [true, [true, []]]);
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

test('each reason a rated change waits says whose it is: its own agent\'s to put right, Hobkin\'s own work, or the user\'s to decide', () => {
  const decision = { policyVersion: 1, candidate: { base: BASE, head: HEAD }, risk: 'safe', proof: 'missing', eligibility: 'held', requirements: [], evidenceIds: [], blockingReasons: [], nextAction: '' };
  const whose = review => [...holdsOf(askedWith({ review }))].map(({ raise, hobkin }) => (raise ? 'its agent' : hobkin ? 'Hobkin' : 'the user'));

  const cases = [
    ['a proof its review says is missing', { missing: 'Test empty input.' }, 'its agent'],
    ['the same in its decision', { decision }, 'its agent'],
    ['a proof a run contradicts, which makes a change risky', { decision: { ...decision, proof: 'contradicted', risk: 'risky' } }, 'its agent'],
    ['a risky change with no proof yet', { decision: { ...decision, risk: 'risky' } }, 'the user'],
    ['a change that is risky for what it touches', { decision: { ...decision, proof: 'demonstrated', risk: 'risky' } }, 'the user'],
    ['a change its review holds with nothing missing', { decision: { ...decision, proof: 'demonstrated' } }, 'the user'],
    ['a score its review gave', { scores: scored({ coverage: 3 }) }, 'its agent'],
    ['a score a rule gave while nobody looked at the monitoring', { scores: { ...scored(), visibility: BY_RULE } }, 'Hobkin'],
  ];
  for (const [what, review, expected] of cases) assert.deepEqual(whose(review), [expected], what);
});

test('whose a finished change is now goes by everything that holds it: Hobkin\'s own work first, then what the user keeps, then its agent', () => {
  const low = { scores: scored({ coverage: 3 }) };
  const machine = { unmodeled: [{ name: 'Checkout', files: ['src/app.mjs'] }] };
  const model = state => ({ models: [{ spec: SPEC, state }] });
  const back = (count, change = {}) => ({ raises: { count, head: BEFORE, rate: 5, ...change } });
  const tooLarge = { unit: { size: { files: 1, additions: 900, deletions: 0 } } };
  const lane = whose => ({ review: null, proof: { why: 'as the proof lane says', whose } });
  const cases = [
    ['nothing holds it, so it merges on the next pass', {}, null],

    ['nobody rated it', { review: null }, 'hobkin'],
    ['nobody rated it, and it changes a machine no model covers, which is asked for once it is rated', { review: null, ...machine }, 'hobkin'],
    ['nobody rated it, and it is larger than the user lets land', { review: null, ...tooLarge }, 'user'],
    ['nobody rated it, and its model breaks', { review: null, ...model('broken') }, 'agent'],
    ['the same, back once and still not rated', { review: null, ...model('broken'), item: back(1, { rate: null }) }, 'user'],
    ['the same, rated the last time it went back', { review: null, ...model('broken'), item: back(1) }, 'agent'],

    ['its review scored it low', { review: low }, 'agent'],
    ['the same, back once and rated higher', { review: low, item: back(1) }, 'agent'],
    ['the same, back once and rated no higher', { review: low, item: back(1, { rate: 9 }) }, 'user'],
    ['the same, back once and left at the same commit', { review: low, item: back(1, { head: HEAD }) }, 'user'],
    ['the same, back twice', { review: low, item: back(2) }, 'user'],
    ['the same, larger than the user lets land too', { review: low, ...tooLarge }, 'user'],

    ['it only lacks the model of a machine', machine, 'agent'],
    ['the same, asked for at this review', { ...machine, item: { modelAskedFor: HEAD } }, 'user'],
    ['the same, asked for twice', { ...machine, item: { modelAskedFor: BEFORE, modelAsks: 2 } }, 'user'],
    ['the same, with a low score its agent puts right first', { ...machine, review: low }, 'agent'],
    ['its model was not checked at this commit yet', model('unchecked'), 'hobkin'],
    ['its model did not hold there, and breaks nothing', model('unproven'), 'user'],
    ['its model breaks, back once, and only the commit before was rated since', { review: { ...low, head: BEFORE }, ...model('broken'), item: back(1, { rate: 9 }) }, 'agent'],
    ['it violates a property', { properties: [{ id: 'P1', state: 'violated' }] }, 'agent'],

    ['a kind the user keeps', { review: { kind: 'feature' } }, 'user'],
    ['the same, on a branch Hobkin rebases first', { review: { kind: 'feature' }, landable: false, leftOut: 'it conflicts', row: { holds: 0, head: HEAD, gap: 'rebase' } }, 'hobkin'],
    ['a branch the last survey could not read', { landable: false, leftOut: 'it could not be read', row: { holds: 0, head: null } }, 'hobkin'],
    ['a visibility scored before anything was known of the monitoring', { review: { scores: { ...scored(), visibility: BY_RULE } }, monitored: true }, 'hobkin'],
    ['the same with a low score too, where the user asks little of visibility', { review: { scores: { ...low.scores, visibility: BY_RULE } }, monitored: true, rules: { ...RULE_DEFAULTS, floorVisibility: 1 } }, 'hobkin'],

    ['proof work the lane checks on its next pass', lane('hobkin'), 'hobkin'],
    ['proof work whose own check failed', lane('raise'), 'agent'],
    ['the same, back once already', { ...lane('raise'), item: back(1, { rate: null }) }, 'user'],
    ['proof work the lane leaves to the user', lane(null), 'user'],
  ];
  for (const [what, { models = [], ...change }, expected] of cases) assert.equal(whoseTurn({ asked: askedWith(change), models }), expected, what);
});

test('high numeric scores never override missing proof, contradicted proof, risky or held decisions; only an unexpired matching exception waives it', () => {
  const [head, base] = [HEAD, BASE];
  const baseAsked = (review, now = NOW) => askedWith({ review, now });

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
