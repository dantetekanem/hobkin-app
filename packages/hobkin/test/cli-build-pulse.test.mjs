import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandFacts } from '../src/cli/work/build-facts.mjs';
import { COLD_AT, cardOf, measuresOf, observe, startPulse } from '../src/cli/work/build-pulse.mjs';

const SKILLS = ['tla-plus', 'react-engineer', 'rust-engineer', 'typescript-bun-engineer'];
const CODE = 'packages/hobkin/src/cli/work/store.mjs';
const TEST = 'packages/hobkin/test/cli-work-store.test.mjs';
const LANE = 'packages/hobkin/src/cli/work/proof-lane.mjs';
const LANE_MODEL = '_specs/tla/work/ProofLane.tla';

const context = (more = {}) => ({
  speaks: true,
  specs: true,
  hosted: true,
  skills: SKILLS,
  models: { [LANE]: [LANE_MODEL] },
  machines: {},
  others: {},
  label: () => 'JavaScript on Bun 1.4.5',
  ...more,
});

/** A run as the pulse sees it: each step is one tool call, and what was said comes back by signal. */
function run(steps, given = context(), from = startPulse()) {
  let state = from;
  const said = [];
  for (const step of steps) {
    const seen = observe(state, { at: `2026-12-11T12:00:${String(said.length).padStart(2, '0')}.000Z`, ...step }, given);
    state = seen.state;
    said.push(seen.lines);
  }
  return { state, said, signals: said.map(lines => lines.map(line => line.signal)) };
}

const edit = (path, more = {}) => ({ type: 'edit', path, added: 3, removed: 1, ...more });
const skill = name => ({ type: 'skill', name });
const read = path => ({ type: 'read', path });
const command = (text, outcome = 'passed', more = {}) => ({ type: 'command', command: text, facts: commandFacts(text), outcome, ...more });

test('know is said once, at the first edit, and never after the skill was read', () => {
  const cold = run([edit(TEST), edit(TEST), edit(CODE)], context({ specs: false }));
  assert.deepEqual(cold.signals[0], ['know']);
  assert.deepEqual(cold.said[0][0].values, { language: 'JavaScript on Bun 1.4.5', skill: 'typescript-bun-engineer', path: TEST });
  assert.equal(cold.signals[1].includes('know'), false);
  assert.equal(cold.signals[2].includes('know'), false);

  const ready = run([skill('typescript-bun-engineer'), edit(TEST)], context({ specs: false }));
  assert.deepEqual(ready.signals, [[], []]);

  // Another language is another thing to know, and one with no skill to load is never asked for.
  const two = run([skill('typescript-bun-engineer'), edit(TEST), edit('src-tauri/src/main.rs'), edit('app/models/user.rb')], context({ specs: false }));
  assert.deepEqual(two.signals[2].filter(signal => signal === 'know'), ['know']);
  assert.equal(two.said[2].find(line => line.signal === 'know').values.skill, 'rust-engineer');
  assert.equal(two.signals[3].includes('know'), false);

  // The line was followed when the skill is read after it.
  const followed = run([edit(TEST), skill('typescript-bun-engineer')], context({ specs: false }));
  assert.deepEqual(Object.keys(followed.state.followed), ['know:javascript']);
  assert.deepEqual(Object.keys(ready.state.followed), []);
});

test('any skill that covers the language counts as knowing it, before the first edit or after the line', () => {
  const skills = [...SKILLS, 'node-vanilla-web'];
  // A Node project's run that read its Node skill first is told nothing about JavaScript.
  const ready = run([skill('node-vanilla-web'), edit('src/server.js')], context({ specs: false, skills }));
  assert.equal(ready.signals[1].includes('know'), false);
  assert.equal(ready.state.languages.javascript.had, true);
  // The line names the closest skill, and reading another one that covers the language follows it.
  const after = run([edit('src/server.js'), skill('node-vanilla-web')], context({ specs: false, skills }));
  assert.equal(after.said[0].find(line => line.signal === 'know').values.skill, 'typescript-bun-engineer');
  assert.deepEqual(Object.keys(after.state.followed), ['know:javascript']);
});

test('spec is said when code comes before the item\'s spec', () => {
  assert.deepEqual(run([skill('typescript-bun-engineer'), edit(TEST)]).signals[1], ['spec']);
  // A spec read or written first, or already on the branch, is the spec.
  assert.deepEqual(run([skill('typescript-bun-engineer'), read('_specs/098-check-evidence/spec.md'), edit(TEST)]).signals[2], []);
  assert.deepEqual(run([skill('typescript-bun-engineer'), edit('_specs/099-new/spec.md'), edit(TEST)]).signals, [[], [], []]);
  assert.deepEqual(run([skill('typescript-bun-engineer'), edit(TEST)], context(), startPulse({ specOnBranch: true })).signals[1], []);
  // A project that keeps no specs, or an item whose kind needs none, is not asked.
  assert.deepEqual(run([skill('typescript-bun-engineer'), edit(TEST)], context({ specs: false })).signals[1], []);
  // Prose and data are not code.
  assert.deepEqual(run([edit('README.md'), edit('package.json')]).signals, [[], []]);
  // Said once.
  assert.deepEqual(run([skill('typescript-bun-engineer'), edit(TEST), edit(TEST), edit(CODE)]).signals.flat().filter(signal => signal === 'spec'), ['spec']);
});

test('model is said when a governed file is edited before its model', () => {
  const quiet = [skill('typescript-bun-engineer'), read('_specs/050-tla-proofs/spec.md'), command('bun test a.test.mjs', 'failed')];
  const cold = run([...quiet, edit(LANE), edit(LANE)]);
  assert.deepEqual(cold.signals[3], ['model']);
  assert.deepEqual(cold.said[3][0].values, { path: LANE, model: LANE_MODEL });
  assert.deepEqual(cold.signals[4], []);
  // The model read, edited or checked first is enough.
  assert.deepEqual(run([...quiet, read(LANE_MODEL), edit(LANE)]).signals[4], []);
  assert.deepEqual(run([...quiet, edit('_specs/tla/work/ProofLane.cfg'), edit(LANE)]).signals[4], []);
  assert.deepEqual(run([...quiet, command(`hobkin proof check ${LANE_MODEL} --head abc`, 'passed', { counts: true }), edit(LANE)]).signals[4], []);
  // A file no model names is not governed.
  assert.deepEqual(run([...quiet, edit(CODE)]).signals[3], []);
  // A state machine the weekly look found with no model is named once.
  const found = run([...quiet, edit(CODE), edit(CODE)], context({ machines: { [CODE]: 'the item lifecycle' } }));
  assert.deepEqual(found.signals[3], ['machine']);
  assert.deepEqual(found.said[3][0].values, { path: CODE, machine: 'the item lifecycle' });
  assert.deepEqual(found.signals[4], []);
});

test('red is asked for once, and red and green are each confirmed once', () => {
  const before = [skill('typescript-bun-engineer'), read('_specs/050-tla-proofs/spec.md')];
  // Code before any failing test.
  const codeFirst = run([...before, edit(CODE), edit(CODE), command('bun test test/a.test.mjs', 'failed'), command('bun test test/a.test.mjs', 'failed'), command('bun test test/a.test.mjs'), command('bun test test/a.test.mjs')]);
  assert.deepEqual(codeFirst.signals.slice(2), [['red'], [], ['red-seen'], [], ['green-seen'], []]);
  assert.deepEqual(Object.keys(codeFirst.state.followed), ['red']);

  // The test first: editing a test asks for nothing, the failing run is seen, and then code needs no line.
  const testFirst = run([...before, edit(TEST), command('bun test test/a.test.mjs', 'failed'), edit(CODE), command('bun test test/a.test.mjs')]);
  assert.deepEqual(testFirst.signals.slice(2), [[], ['red-seen'], [], ['green-seen']]);
  assert.equal(testFirst.state.facts.red.command, 'bun test test/a.test.mjs');

  // A pass with no failing run before it is not green.
  const noRed = run([...before, edit(TEST), command('bun test test/a.test.mjs')]);
  assert.deepEqual(noRed.signals.slice(2), [[], []]);
  assert.equal(noRed.state.facts.green, undefined);
  assert.ok(noRed.state.facts.passed);
  // A type check or a lint is a check, and is not red or green.
  const typed = run([...before, edit(TEST), command('bun run typecheck', 'failed'), command('bun run typecheck')]);
  assert.deepEqual(typed.signals.slice(2), [[], [], []]);
  assert.equal(typed.state.facts.red, undefined);
  // A check that never ran, or whose outcome cannot be told, is neither.
  assert.equal(run([...before, command('bun test test/a.test.mjs', null)]).state.facts.red, undefined);
});

test('a loop gone cold is said once per stretch', () => {
  const before = [skill('typescript-bun-engineer'), read('_specs/050-tla-proofs/spec.md'), command('bun test test/a.test.mjs', 'failed')];
  const edits = count => Array.from({ length: count }, () => edit(CODE));
  const cold = run([...before, ...edits(COLD_AT + 5)]);
  const loops = cold.signals.slice(before.length).map(signals => signals.includes('loop'));
  assert.equal(loops.indexOf(true), COLD_AT - 1);
  assert.equal(loops.filter(Boolean).length, 1);
  assert.deepEqual(cold.said[before.length + COLD_AT - 1].find(line => line.signal === 'loop').values, { edits: COLD_AT });

  // A check starts a new stretch, and the line can come again only after that many more edits.
  const again = run([...before, ...edits(COLD_AT), command('bun run typecheck'), ...edits(COLD_AT - 1), edit(CODE)]);
  const said = again.signals.map(signals => signals.includes('loop'));
  assert.equal(said.filter(Boolean).length, 2);
  assert.equal(said.at(-1), true);
  assert.equal(said.at(-2), false);
  // Edits of prose do not count.
  assert.equal(run([...before, ...Array.from({ length: COLD_AT + 2 }, () => edit('README.md'))]).signals.flat().includes('loop'), false);
  // The silent arm counts the stretch and says nothing.
  const silent = run([...before, ...edits(COLD_AT + 1)], context({ speaks: false }));
  assert.deepEqual(silent.signals.flat(), []);
  assert.equal(silent.state.cold, 1);
});

test('another item\'s change in the same file is named once', () => {
  const before = [skill('typescript-bun-engineer'), read('_specs/050-tla-proofs/spec.md'), command('bun test test/a.test.mjs', 'failed')];
  const others = { [CODE]: { id: 'ab12cd', title: 'Keep a project\'s level' }, 'host/src/work-control.ts': { id: 'ab12cd', title: 'Keep a project\'s level' } };
  const seen = run([...before, edit(CODE), edit(CODE), edit('host/src/work-control.ts')], context({ others, label: () => 'x' }));
  assert.deepEqual(seen.signals[3], ['whole']);
  assert.deepEqual(seen.said[3][0].values, { path: CODE, item: 'Keep a project\'s level', id: 'ab12cd' });
  assert.deepEqual(seen.signals[4], []);
  // The same item in another file is the same thing to know.
  assert.equal(seen.signals[5].includes('whole'), false);
  assert.deepEqual(run([...before, edit(TEST)], context({ others })).signals[3], []);
});

test('a commit past the size, a change nobody looked at, and a push each get one line', () => {
  const before = [skill('typescript-bun-engineer'), read('_specs/050-tla-proofs/spec.md'), command('bun test test/a.test.mjs', 'failed')];
  const big = run([...before, edit(CODE, { added: 180, removed: 30 }), edit(TEST, { added: 400 }), command('git commit -qm one'), command('git commit -qm two')]);
  assert.deepEqual(big.signals.slice(3), [[], [], ['size'], []]);
  assert.deepEqual(big.said[5][0].values, { lines: 210 });
  // Tests do not count towards the size, and git's own count wins when it is given.
  assert.deepEqual(run([...before, edit(CODE, { added: 100 }), edit(TEST, { added: 900 }), command('git commit -qm one')]).signals[5], []);
  assert.deepEqual(run([...before, edit(CODE, { added: 10 }), command('git commit -qm one', 'passed', { changed: 320 })]).said[4][0].values, { lines: 320 });

  const page = 'client/src/Home.tsx';
  const unseen = run([...before, skill('react-engineer'), edit(page), command('git commit -qm page'), command('bun run dev'), command('git commit -qm more')]);
  assert.deepEqual(unseen.signals.slice(4), [[], ['seen'], [], []]);
  assert.deepEqual(unseen.said[5][0].values, { path: page });
  assert.deepEqual(Object.keys(unseen.state.followed), ['seen']);
  assert.deepEqual(run([...before, skill('react-engineer'), edit(page), command('bun run dev'), command('git commit -qm page')]).signals.slice(4), [[], [], []]);

  // Once the work is pushed where checks run, they are the suite's run.
  const pushed = run([...before, command('git push -u origin hobkin/x'), command('git push')]);
  assert.deepEqual(pushed.signals.slice(3), [['checks'], []]);
  assert.deepEqual(run([...before, command('git push')], context({ hosted: false })).signals[3], []);
});

test('recording the outcome shows the card with its blanks', () => {
  const record = state => command(`hobkin work item api <<'JSON'\n{"id":"ab12cd","state":"${state}"}\nJSON`);
  const bare = run([skill('typescript-bun-engineer'), edit(CODE), record('branch')], context({ specs: true }));
  const card = bare.said[2].find(line => line.signal === 'card').values.card;
  assert.deepEqual(card, {
    seen: { filled: false, why: 'nothing-looked-at' },
    tested: { filled: false, why: 'no-check' },
    proved: { filled: false, why: 'nothing-governed' },
    felt: { filled: false, why: 'no-guide-run' },
    understood: { filled: false, why: 'no-spec' },
  });
  assert.deepEqual(bare.state.outcome.state, 'branch');
  assert.deepEqual(bare.state.card, card);

  const full = run([
    skill('typescript-bun-engineer'), edit('_specs/099-x/spec.md'), read(LANE_MODEL),
    edit(TEST), command('bun test test/a.test.mjs', 'failed'), edit(LANE), command('bun test test/a.test.mjs'),
    command(`hobkin proof check ${LANE_MODEL} --head abc`, 'passed', { counts: true }),
    command('bun run dev'), command('echo \'{"worked":true,"item":"ab12cd"}\' | hobkin work guide api run'),
    record('pr'),
  ]);
  assert.deepEqual(full.signals.at(-1), ['card']);
  assert.deepEqual(full.said.at(-1)[0].values.card, {
    seen: { filled: true, by: 'bun run dev' },
    tested: { filled: true, red: 'bun test test/a.test.mjs', green: 'bun test test/a.test.mjs' },
    proved: { filled: true, models: [LANE_MODEL] },
    felt: { filled: true },
    understood: { filled: true, spec: '_specs/099-x/spec.md', skills: ['typescript-bun-engineer'] },
  });
  assert.deepEqual(full.signals.flat().filter(signal => !['red-seen', 'green-seen', 'model-counts', 'card'].includes(signal)), []);

  // Each blank says why: a governed file with no model check, a pass with no red, and a last run that failed.
  const gaps = run([skill('typescript-bun-engineer'), read('_specs/050-tla-proofs/spec.md'), read(LANE_MODEL), edit(LANE), command('bun test test/a.test.mjs'), record('branch')]);
  assert.deepEqual(cardOf(gaps.state).proved, { filled: false, why: 'model-not-checked', models: [LANE_MODEL] });
  assert.deepEqual(cardOf(gaps.state).tested, { filled: false, why: 'no-red' });
  const failing = run([skill('typescript-bun-engineer'), edit(TEST), command('bun test test/a.test.mjs', 'failed'), edit(CODE), command('bun test test/a.test.mjs'), command('bun test test/a.test.mjs', 'failed'), record('branch')]);
  assert.deepEqual(cardOf(failing.state).tested, { filled: false, why: 'last-run-failed', command: 'bun test test/a.test.mjs' });

  // An outcome that is not finished work shows no card, and the silent arm keeps the card without showing it.
  assert.deepEqual(run([edit('README.md'), record('open')]).signals[1], []);
  const silent = run([skill('typescript-bun-engineer'), edit(CODE), record('branch')], context({ speaks: false }));
  assert.deepEqual(silent.signals, [[], [], []]);
  assert.equal(silent.state.card.tested.why, 'no-check');
});

test('what a run did is measured the same in both arms', () => {
  const steps = [edit(TEST), command('bun test test/a.test.mjs', 'failed'), edit(LANE), skill('typescript-bun-engineer'), command('bun test test/a.test.mjs'), edit('client/src/Home.tsx'), command('git commit -qm x'), command(`hobkin work item api <<'JSON'\n{"state":"branch"}\nJSON`)];
  const speaking = measuresOf(run(steps).state);
  const silent = measuresOf(run(steps, context({ speaks: false })).state);
  assert.deepEqual(silent, speaking);
  assert.deepEqual(speaking, {
    skillBeforeEdit: false,
    specBeforeCode: false,
    redBeforeCode: true,
    redThenGreen: true,
    modelBeforeGoverned: false,
    modelChecked: false,
    lookBeforeOutcome: false,
    coldStretches: 0,
    finished: true,
  });
  // What does not apply is left out as null, so it is not counted for or against an arm.
  assert.deepEqual(measuresOf(run([edit('README.md')]).state), {
    skillBeforeEdit: null, specBeforeCode: null, redBeforeCode: null, redThenGreen: null, modelBeforeGoverned: null, modelChecked: null, lookBeforeOutcome: null, coldStretches: 0, finished: false,
  });
});
