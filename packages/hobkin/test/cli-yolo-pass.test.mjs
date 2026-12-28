import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { setYoloRules } from '../src/cli/work/yolo-rules.mjs';
import { setYolo, yoloOnProject } from '../src/cli/work/yolo.mjs';
import { updateItem, writeMode } from '../src/cli/work/store.mjs';
import { surveyUnmerged } from '../src/cli/work/unmerged.mjs';
import { codeHost } from './helpers/code-host.mjs';
import { git } from './helpers/work-fixture.mjs';
import { finished, makeReady, NOW, stateOf, survey, workspace } from './helpers/yolo-fixture.mjs';

const onMain = (h, { head }) => git(h.checkouts.api, 'branch', '--contains', head, '--format=%(refname:short)').split('\n').includes('main');

test('two merges on one project in one pass when the user set two, each pinned to its commit, and one by default', async t => {
  const h = workspace(t);
  makeReady(h);
  const first = finished(h, 'Fix login');
  const second = finished(h, 'Fix logout', { kind: 'performance' });
  await survey(h);

  const byDefault = await yoloPass(h.root, { now: NOW });
  assert.equal(byDefault.length, 1, 'one change a project in a pass at the default');
  const [merged] = byDefault;
  assert.ok([first, second].some(change => change.head === merged.head));

  setYoloRules(h.root, null, { mergesAPass: 2 });
  const third = finished(h, 'Fix totals');
  const fourth = finished(h, 'Fix tax');
  await survey(h);
  const twice = await yoloPass(h.root, { now: NOW });

  assert.equal(twice.length, 2, 'two on the project in one pass');
  for (const report of twice) {
    const change = [first, second, third, fourth].find(({ head }) => head === report.head);
    assert.ok(change, 'each merge is at the head its change was rated at');
    assert.equal(onMain(h, change), true);
  }
  const merges = [first, second, third, fourth].filter(change => stateOf(h, change) === 'merged');
  assert.equal(merges.length, 3);
});

for (const stop of ['YOLO mode', 'Work mode', null]) {
  test(`two enabled projects: ${stop ? `turning off ${stop} stops the next merge` : 'both merge while settings stay on'}`, async t => {
    const h = workspace(t, ['api', 'web']);
    setYoloRules(h.root, null, { mergePulls: true });
    const hosts = new Map();
    for (const [index, slug] of ['api', 'web'].entries()) {
      makeReady(h, slug);
      const { id, head, branch } = finished(h, `Fix ${slug}`, { slug });
      const repo = h.checkouts[slug];
      const host = codeHost({ number: index + 1, branch, head, baseRefOid: git(repo, 'rev-parse', 'main') });
      hosts.set(repo, host);
      updateItem(h.root, slug, id, { state: 'pr', pr: host.url }, NOW);
    }
    const gh = (args, repo) => (hosts.get(repo) ?? hosts.values().next().value).gh(args);
    await surveyUnmerged(h.root, { now: NOW, gh, reviews: `${h.base}/no-reviews` });

    const firstCall = Promise.withResolvers();
    const release = Promise.withResolvers();
    const calls = [];
    const pass = yoloPass(h.root, { now: NOW, gh: async (args, repo) => {
      if (args[0] === 'pr' && args[1] === 'merge') {
        calls.push(repo);
        if (calls.length === 1) {
          firstCall.resolve(true);
          await release.promise;
        }
      }
      return gh(args, repo);
    } });
    try {
      assert.equal(await Promise.race([firstCall.promise, pass.then(() => false)]), true, 'first merge is outstanding');
      if (stop === 'YOLO mode') setYolo(h.root, { on: false }, NOW);
      if (stop === 'Work mode') writeMode(h.root, { enabled: false });
      for (const slug of ['api', 'web']) assert.equal(yoloOnProject(h.root, slug), true);
    } finally {
      release.resolve();
    }
    const reports = await pass;
    assert.equal(calls.length, stop ? 1 : 2, 'no second merge call after either switch is turned off');
    assert.equal(reports.length, calls.length, 'the in-flight merge still settles and is reported');
  });
}

test('turning YOLO off during hosted checks prevents the merge call', async t => {
  const h = workspace(t);
  makeReady(h);
  setYoloRules(h.root, null, { mergePulls: true });
  const { id, branch, head } = finished(h, 'Fix login');
  const host = codeHost({ number: 1, branch, head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  updateItem(h.root, 'api', id, { state: 'pr', pr: host.url }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });

  const reports = await yoloPass(h.root, { now: NOW, gh: async args => {
    if (args[0] === 'pr' && args[1] === 'checks') setYolo(h.root, { on: false }, NOW);
    return host.gh(args);
  } });
  assert.equal(host.merges().length, 0);
  assert.deepEqual(reports, []);
  assert.equal(stateOf(h, { id }), 'pr');
});

test('turning YOLO off at the first local merge handoff leaves the other project unchanged', async t => {
  const h = workspace(t, ['api', 'web']);
  for (const slug of ['api', 'web']) makeReady(h, slug);
  const changes = ['api', 'web'].map(slug => ({ slug, ...finished(h, `Fix ${slug}`, { slug }) }));
  await survey(h);

  const reports = await yoloPass(h.root, { now: NOW, handOff: () => setYolo(h.root, { on: false }, NOW) });
  assert.equal(reports.length, 1);
  const waiting = changes.find(({ slug }) => slug !== reports[0].slug);
  assert.equal(stateOf(h, waiting, waiting.slug), 'branch');
  assert.equal(git(h.checkouts[waiting.slug], 'branch', '--contains', waiting.head, '--format=%(refname:short)'), waiting.branch);
});
