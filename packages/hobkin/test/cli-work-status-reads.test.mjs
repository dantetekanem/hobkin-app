import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HobkinApplication } from '../src/cli/application.mjs';
import { workStatus } from '../src/cli/work/commands.mjs';
import { initialize, setLearning } from '../src/cli/config.mjs';
import { LandOffers, offerDecisions, offersView } from '../src/cli/work/land-offer.mjs';
import { readPending, readWaiting } from '../src/cli/pending-read.mjs';
import { landingList, pullRequestRows, weighedRows } from '../src/cli/work/reads.mjs';
import { writeYoloReports, yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { setYolo, yoloView } from '../src/cli/work/yolo.mjs';
import { oneRead } from '../src/cli/work/one-read.mjs';
import { planWork } from '../src/cli/work/plan.mjs';
import { fileItem, readItems } from '../src/cli/work/store.mjs';
import { writeJson } from './helpers/work-fixture.mjs';

const SPEC = '_specs/tla/Door.tla';
const HASH = 'a'.repeat(64);

/**
 * A home with many projects, as a real one has: three chosen, the rest skipped or dropped, one with a model on its default branch, and runs
 * of that model. Every read of the survey and every listing of the runs is counted.
 */
function home(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'hobkin-status-reads-'));
  const projects = ['api', 'web', 'cli', 'old-1', 'old-2', 'old-3', 'old-4', 'old-5'].map((slug, index) => (
    { slug, name: slug, path: join(root, 'repos', slug), level: 'important', state: index < 3 ? 'chosen' : 'skipped', at: '2026-11-01T00:00:00Z' }
  ));
  fs.mkdirSync(join(root, 'work'), { recursive: true });
  fs.writeFileSync(join(root, 'work', 'projects.jsonl'), projects.map(project => JSON.stringify(project)).join('\n') + '\n');
  const survey = join(root, 'work', 'unmerged.json');
  writeJson(survey, { at: '2026-11-20T10:00:00Z', projects: { api: { open: [], models: { head: 'b'.repeat(40), specs: [{ spec: SPEC, sha256: HASH, models: ['door.rb'] }] } } } });
  const run = (id, outcome, finished) => writeJson(join(root, 'proofs', id, 'result.json'), {
    id, project: 'api', head: 'b'.repeat(40), spec: SPEC, specHash: HASH, outcome, finished, rules: [], actions: [{ name: 'Open', count: 2 }],
  });
  run('older', 'holds', '2026-11-20T09:00:00Z');
  // Finished work waiting on a branch, with the description its run wrote: each ready row reads it.
  fs.mkdirSync(join(root, 'work', 'api', 'prs'), { recursive: true });
  fs.writeFileSync(join(root, 'work', 'api', 'items.jsonl'), `${JSON.stringify({ id: 'abc123', key: 'fix:door', kind: 'fix', title: 'Fix the door', state: 'branch', branch: 'hobkin/abc123-fix-the-door', attempts: 0 })}\n`);
  const described = join(root, 'work', 'api', 'prs', 'abc123.md');
  fs.writeFileSync(described, '# Fix the door\n\nThe door closes again.\n');

  const counted = { survey: 0, runs: 0, ready: 0, items: 0 };
  const items = join(root, 'work', 'api', 'items.jsonl');
  const { readFileSync, readdirSync, lstatSync } = fs;
  let descriptionChecks = 0;
  // Each read of a project's items looks at its file first, to tell whether the copy it keeps is still true.
  t.mock.method(fs, 'lstatSync', (...args) => {
    if (String(args[0]) === items) counted.items += 1;
    if (String(args[0]) === described) descriptionChecks += 1;
    return lstatSync(...args);
  });
  t.mock.method(fs, 'readFileSync', (...args) => {
    if (String(args[0]) === survey) counted.survey += 1;
    if (String(args[0]) === described) counted.ready += 1;
    return readFileSync(...args);
  });
  t.mock.method(fs, 'readdirSync', (...args) => {
    if (String(args[0]) === join(root, 'proofs')) counted.runs += 1;
    return readdirSync(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const reads = () => {
    const now = { ...counted };
    counted.survey = 0;
    counted.runs = 0;
    counted.ready = 0;
    counted.items = 0;
    return now;
  };
  return { root, run, reads, descriptionChecks: () => descriptionChecks };
}

const modelsOf = (status, slug) => status.projects.find(project => project.slug === slug).models?.map(({ spec, state, run }) => [spec, state, run]);

function coveredChanges(t) {
  const h = home(t);
  initialize(h.root, { cwd: h.root });
  setLearning(h.root, true);
  const items = ['abc123', 'def456', 'aaa111', 'bbb222'].map((id, index) => ({
    id, key: `fix:${id}`, kind: 'fix', title: `Fix ${id}`, state: index < 2 ? 'branch' : 'pr',
    branch: `hobkin/${id}`, attempts: 0, ...(index < 2 ? {} : { pr: `https://example.org/${id}` }),
  }));
  fs.writeFileSync(join(h.root, 'work', 'api', 'items.jsonl'), items.map(item => JSON.stringify(item)).join('\n') + '\n');
  const open = items.map(({ branch, state, pr }) => ({ branch, kind: state, url: pr, sha: 'b'.repeat(40), models: [{ spec: SPEC, sha256: HASH }] }));
  writeJson(join(h.root, 'work', 'unmerged.json'), { projects: { api: { open } } });
  h.reads();
  return h;
}

test('merge suggestions rank covered branches without loading proof history or branch descriptions, even on repeated empty ticks', t => {
  const h = coveredChanges(t);
  const offers = new LandOffers({ file: () => assert.fail('no precedent'), offers: () => offerDecisions(h.root) });
  offers.next();
  offers.next();
  assert.deepEqual(offersView(h.root).rest.map(row => row.item), ['abc123', 'def456']);
  assert.deepEqual([h.reads().runs, h.descriptionChecks()], [0, 0]);
  assert.deepEqual(workStatus(h.root).ready.map(row => row.models[0].spec), [SPEC, SPEC]);
  assert.ok(h.descriptionChecks() > 0);
  assert.equal(h.reads().runs, 1, 'the full status still includes the evidence');
});

test('one Work status looks at the survey, each project\'s items and the proof runs once each, and reads no file that did not change', t => {
  const h = home(t);
  // The first read of a file in this process also checks it did not change while it was read.
  workStatus(h.root);
  h.reads();
  const status = workStatus(h.root);

  assert.deepEqual(h.reads(), { survey: 0, runs: 1, ready: 0, items: 1 });
  assert.deepEqual(status.ready.map(({ item, about }) => [item, about]), [['abc123', 'The door closes again.']]);
  assert.deepEqual(modelsOf(status, 'api'), [[SPEC, 'holds', 'older']]);
  assert.deepEqual(status.yolo.projects.find(project => project.slug === 'api').models, status.projects.find(project => project.slug === 'api').models);
  assert.equal(modelsOf(status, 'web'), undefined, 'a project with no model has none');
});

test('the next Work status reads again, so a run that ended since shows', t => {
  const h = home(t);
  workStatus(h.root);
  h.reads();
  h.run('newer', 'broken', '2026-11-20T11:00:00Z');

  assert.deepEqual(modelsOf(workStatus(h.root), 'api'), [[SPEC, 'broken', 'newer']]);
  assert.deepEqual(h.reads(), { survey: 0, runs: 1, ready: 0, items: 1 });
});

test('one dashboard builds Work and Waiting from the same proof scan, fresh again at the next push', t => {
  const h = coveredChanges(t);
  const app = new HobkinApplication();
  app.runtime = { directory: h.root };
  app.director = { running: () => [], outlook: () => ({}) };
  app.now = Date.now;
  for (const id of ['older', 'newer']) {
    if (id === 'newer') h.run(id, 'broken', '2026-11-20T11:00:00Z');
    const { work, waiting } = app.workPanel();
    assert.equal(work.ready[0].models[0].run, id);
    assert.equal(waiting.branches[0].models[0].run, id);
    assert.equal(h.reads().runs, 1);
  }
});

test('a standalone list shares one proof scan across all its branches and PRs, never across requests', t => {
  const h = coveredChanges(t);
  for (const view of [weighedRows, pullRequestRows, landingList, readPending, readWaiting, yoloStatus]) {
    view(h.root);
    assert.equal(h.reads().runs, 1, view.name);
  }
  setYolo(h.root, { on: true });
  h.reads();
  assert.ok(writeYoloReports(h.root).length > 0);
  assert.equal(h.reads().runs, 1, 'reports share the proof scan before writing');
});

test('readiness skips proof history without models and shares a fresh scan across projects with models', t => {
  const h = coveredChanges(t);
  assert.ok(yoloView(h.root).projects.every(project => !project.models));
  assert.equal(h.reads().runs, 0);
  const models = { specs: [{ spec: SPEC, sha256: HASH }] };
  writeJson(join(h.root, 'work', 'unmerged.json'), { projects: { api: { open: [], models }, web: { open: [], models } } });
  assert.deepEqual(modelsOf(yoloView(h.root), 'api'), [[SPEC, 'holds', 'older']]);
  assert.equal(h.reads().runs, 1);
  h.run('latest', 'broken', '2026-11-20T12:00:00Z');
  assert.deepEqual(modelsOf(yoloStatus(h.root), 'api'), [[SPEC, 'broken', 'latest']]);
  assert.equal(h.reads().runs, 1);
});

test('an item filed during one look at work mode shows in the rest of that look', t => {
  const h = home(t);
  const titles = oneRead(() => {
    const before = readItems(h.root, 'api').map(({ title }) => title);
    fileItem(h.root, 'api', { key: 'fix:hinge', kind: 'fix', title: 'Fix the hinge', brief: 'It squeaks.' });
    return [before, readItems(h.root, 'api').map(({ title }) => title)];
  });
  assert.deepEqual(titles, [['Fix the door'], ['Fix the door', 'Fix the hinge']]);
});

test('the plan the director makes each tick, and the Action Items rows, each look at the survey and each project\'s items once', t => {
  const h = home(t);
  initialize(h.root, { cwd: h.root });
  planWork(h.root);
  readWaiting(h.root);
  h.reads();

  assert.equal(planWork(h.root).entries.some(({ item }) => item?.id === 'abc123'), false, 'finished work is not planned again');
  assert.deepEqual(h.reads(), { survey: 0, runs: 0, ready: 0, items: 1 });
  assert.deepEqual(readWaiting(h.root).branches.map(({ item }) => item), ['abc123']);
  assert.deepEqual(h.reads(), { survey: 0, runs: 0, ready: 0, items: 1 }, 'waiting rows do not need report history');
});
