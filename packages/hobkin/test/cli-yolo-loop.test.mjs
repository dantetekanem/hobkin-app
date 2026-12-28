import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readBar } from '../src/cli/work/bar.mjs';
import { WorkDirector } from '../src/cli/work/director.mjs';
import { recordGrades } from '../src/cli/work/review-grades.mjs';
import { fileItem, updateItem } from '../src/cli/work/store.mjs';
import { readLedger } from '../src/cli/work/yolo-pass.mjs';
import { yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { readinessOf, recordReadiness, setYolo } from '../src/cli/work/yolo.mjs';
import { git } from './helpers/work-fixture.mjs';
import { describe, itemsOf, NOW, readinessItem, scored, workspace } from './helpers/yolo-fixture.mjs';

/**
 * The whole loop of 106-self-improvement on one small project: real git, the owner's own survey, and the project's own tests run for real by
 * Hobkin on each commit that would land. Only two are played here, since both are models: the agent, which leaves commits on its item's branch, and
 * the reviewer, which leaves scores on the commit it read.
 */

const MINUTE = 60000;
const FAILS_ON_NOTHING = 'export const total = numbers => numbers.reduce((sum, number) => sum + number);\n';
const testOf = (name, from, body) => `import { expect, test } from 'bun:test';\nimport { ${from} } from '../${from}.js';\ntest('${name}', () => ${body});\n`;
const PROJECT = {
  'package.json': `${JSON.stringify({ name: 'api', type: 'module', packageManager: 'bun@1.4.5', scripts: { test: 'bun test' } }, null, 2)}\n`,
  'total.js': FAILS_ON_NOTHING,
  'test/total.test.js': `import { expect, test } from 'bun:test';\nimport { total } from '../total.js';\n`
    + "test('adds', () => expect(total([1, 2])).toBe(3));\ntest('nothing is zero', () => expect(total([])).toBe(0));\n",
};

function factory(t) {
  const h = workspace(t);
  const repo = h.checkouts.api;
  let now = NOW;
  const save = files => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', `Change ${Object.keys(files).join(', ')}`);
  };
  save(PROJECT);
  const director = new WorkDirector({ root: h.root, now: () => now, gh: async () => '[]' });
  const item = id => itemsOf(h).find(entry => entry.id === id);
  const keyed = start => itemsOf(h).filter(({ key }) => key?.startsWith(start));

  return {
    ...h,
    item,
    keyed,
    main: () => git(repo, 'rev-parse', 'main'),
    /** The next survey of the open app, half an hour on. */
    async survey() {
      now += 31 * MINUTE;
      director.surveyWork();
      await director.surveying;
    },
    /** What a run of an agent leaves: commits on its item's own branch, and the item finished there. */
    async agentLeaves(id, files) {
      const { branch } = item(id);
      const its = branch ?? `hobkin/${id}`;
      git(repo, 'switch', '-q', ...(branch ? [its] : ['-c', its]));
      save(files);
      git(repo, 'switch', '-q', 'main');
      updateItem(h.root, 'api', id, { state: 'branch', branch: its, proof: 'Its tests pass.' }, now);
      describe(h, { id });
      await director.itemFinished('api', item(id));
    },
    /** What Change Review leaves on finished work once a survey named the commit to read. */
    async reviewed(ids, numbers = {}, kind = 'bug-fix') {
      await this.survey();
      for (const id of ids) {
        const head = git(repo, 'rev-parse', item(id).branch);
        recordGrades(h.root, 'api', id, { kind, head, base: git(repo, 'merge-base', 'main', head), scores: scored(numbers) }, now);
      }
    },
    /** Work of the user's own, or of a look at the project. */
    filed: title => fileItem(h.root, 'api', { key: title, kind: 'fix', title, brief: 'Evidence and first change.' }, now).id,
    /** What the readiness run records, which is only what Hobkin cannot check itself. */
    readinessRun() {
      const { id } = readinessItem(h);
      updateItem(h.root, 'api', id, { state: 'doing' }, now);
      const nothing = { notApplicable: 'It is a library, so nothing of it runs anywhere.' };
      recordReadiness(h.root, 'api', { errors: nothing, slowQueries: nothing, performance: nothing, logs: nothing, alerts: nothing }, now);
      updateItem(h.root, 'api', id, { state: 'done' }, now);
    },
  };
}

test('a project whose own tests fail gets itself ready, lands what passes, sends back what does not, and files what raises it next', async t => {
  const h = factory(t);
  setYolo(h.root, { on: true }, NOW);
  const landed = () => readLedger(h.root).map(({ title }) => title);

  // 1. Hobkin finds out by itself that the tests fail, and files the work that makes them pass.
  await h.survey();
  assert.deepEqual([readinessOf(h.root, 'api').ready, readBar(h.root, 'api').tests.failing], [false, ['nothing is zero']]);
  const [fix] = h.keyed('yolo:raise:suite:');
  assert.equal(fix.title, 'Fix the failing tests on api');
  assert.match(fix.brief, /"nothing is zero"/);

  // 2. It lands on a project that is not ready, and that makes it ready. No agent vouched for the tests or the way back.
  h.readinessRun();
  await h.agentLeaves(fix.id, { 'total.js': FAILS_ON_NOTHING.replace('sum + number)', 'sum + number, 0)') });
  await h.reviewed([fix.id]);
  assert.deepEqual([h.item(fix.id).state, landed()], ['branch', []], 'the survey before its rating left it');
  await h.survey();
  assert.deepEqual([h.item(fix.id).state, landed()], ['merged', ['Fix the failing tests on api']]);
  const { ready, parts } = readinessOf(h.root, 'api');
  assert.deepEqual([ready, parts.tests.by, parts.rollback.by], [true, 'hobkin', 'hobkin']);
  assert.equal(readBar(h.root, 'api').tests.head, h.main(), 'the commit that landed is the one that was checked');

  // 3. Two changes that are sound by themselves and not together: each was rated on its own branch, and only the merged commit shows it.
  const [average, rename] = [h.filed('Average the totals'), h.filed('Call it sum')];
  await h.agentLeaves(average, {
    'average.js': "import { total } from './total.js';\nexport const average = numbers => total(numbers) / numbers.length;\n",
    'test/average.test.js': testOf('averages', 'average', 'expect(average([1, 3])).toBe(2)'),
  });
  await h.agentLeaves(rename, {
    'sum.js': 'export const sum = numbers => numbers.reduce((so, number) => so + number, 0);\n',
    'total.js': "export const total = () => { throw Error('Use sum.'); };\n",
    // Every test there was is still there. With one fewer it would wait for the user.
    'test/total.test.js': PROJECT['test/total.test.js'].replaceAll('total', 'sum'),
  });
  await h.reviewed([average, rename]);
  await h.survey();
  await h.survey();
  assert.deepEqual([h.item(average).state, landed().at(-1)], ['merged', 'Average the totals']);
  const back = h.item(rename);
  assert.deepEqual([back.state, back.raises.count, back.raiseAsked.failing], ['open', 1, ['averages']]);
  assert.match(back.raiseAsked.needs[0], /^its project's tests fail on the commit that would land: /);

  // 4. Its agent puts it right on the same branch, and it lands the same day.
  await h.agentLeaves(rename, { 'total.js': "export { sum as total } from './sum.js';\n" });
  await h.reviewed([rename]);
  await h.survey();
  assert.deepEqual([h.item(rename).state, h.item(rename).raises.count, landed().at(-1)], ['merged', 1, 'Call it sum']);

  // 5. Three changes miss the same score. What their reviews found becomes the next work, and what it adds is tests alone.
  const untested = ['least', 'most', 'middle'].map(name => ({ name, id: h.filed(`Add ${name}`) }));
  for (const { name, id } of untested) {
    await h.agentLeaves(id, { [`${name}.js`]: `export const ${name} = numbers => numbers.toSorted((left, right) => left - right)[0];\n` });
  }
  await h.reviewed(untested.map(({ id }) => id), { coverage: 3 }, 'small-change');
  await h.survey();
  const [more] = h.keyed('yolo:raise:coverage:');
  assert.equal(more.title, 'Cover more of api with tests');
  assert.deepEqual(h.keyed('yolo:raise:').map(({ state }) => state), ['merged', 'open'], 'one at a time');
  const status = yoloStatus(h.root, NOW).projects.find(({ slug }) => slug === 'api');
  assert.deepEqual(status.ratings.criteria.map(({ name, missed }) => [name, missed]), [['coverage', 3]]);
  await h.agentLeaves(more.id, { 'test/sum.test.js': testOf('sums nothing', 'sum', 'expect(sum([])).toBe(0)') });
  await h.survey();
  await h.survey();
  assert.equal(h.item(more.id).state, 'merged', 'tests alone land on Hobkin\'s own checks, with no rating');

  assert.equal(git(h.checkouts.api, 'status', '--porcelain'), '', 'the user\'s folder is as clean as it was');
});
