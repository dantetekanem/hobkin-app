import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { runWorkCommand, workStatus } from '../src/cli/work/commands.mjs';
import { declineItem, pauseWork, resumeWork } from '../src/cli/work/controls.mjs';
import { recordMachines } from '../src/cli/work/machines.mjs';
import { chooseProject, fileItem, readItems, readMode, setProjectPrMode, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { surveyUnmerged } from '../src/cli/work/unmerged.mjs';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { openReadinessPulls } from '../src/cli/work/yolo-parts.mjs';
import { writeYoloReports } from '../src/cli/work/yolo-report.mjs';
import { recordReadiness, runReadiness, setYolo, setYoloProject, yoloOnProject, yoloView } from '../src/cli/work/yolo.mjs';
import { branched, git, repository, withOrigin } from './helpers/work-fixture.mjs';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const READY_KEY = 'yolo:ready';

const scored = () => Object.fromEntries(['coverage', 'proof', 'safety', 'visibility', 'rollback']
  .map(name => [name, { score: 10, evidence: `What the review saw of ${name}.` }]));

const allReady = () => Object.fromEntries(['tests', 'errors', 'slowQueries', 'performance', 'logs', 'alerts', 'rollback']
  .map(name => [name, { ready: true, how: `${name} is in place.` }])
  .concat([['deploy', { ready: true, how: 'Nothing deploys: it runs from source.', deploys: false }]]));

function workspace(t, projects) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-yolo-projects-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const h = { base, root, checkouts: {} };
  for (const name of projects) choose(h, name);
  writeMode(root, { enabled: true });
  return h;
}

/** A project the user takes for work mode, whose state machines look found none. */
function choose(h, name) {
  h.checkouts[name] = repository(h.base, name);
  chooseProject(h.root, h.checkouts[name], 'important', NOW);
  recordMachines(h.root, name, { machines: [] }, { tlc: true, now: NOW });
}

const readinessItem = (h, slug) => readItems(h.root, slug).find(({ key }) => key === READY_KEY);
const switches = h => Object.fromEntries(yoloView(h.root).projects.map(({ slug, on }) => [slug, on]));

/** A project whose readiness run recorded every part in place and whose readiness work landed. */
function ready(h, slug) {
  const { id } = readinessItem(h, slug);
  updateItem(h.root, slug, id, { state: 'doing' }, NOW);
  recordReadiness(h.root, slug, allReady(), NOW);
  updateItem(h.root, slug, id, { state: 'merged' }, NOW);
}

function finished(h, slug, title) {
  const branch = `hobkin/${title.toLowerCase().replaceAll(' ', '-')}`;
  branched(h.checkouts[slug], branch);
  const head = git(h.checkouts[slug], 'rev-parse', branch);
  const { id } = fileItem(h.root, slug, { key: title, kind: 'fix', title, brief: 'Evidence and first change.' }, NOW);
  updateItem(h.root, slug, id, { state: 'branch', branch, proof: 'The spec passes.', review: { kind: 'bug-fix', scores: scored(), head, base: git(h.checkouts[slug], 'merge-base', 'main', head), by: 'change-review' } }, NOW);
  return { slug, id };
}

const survey = h => surveyUnmerged(h.root, { now: NOW, gh: async () => '[]', reviews: join(h.base, 'no-reviews') });
const stateOf = (h, { slug, id }) => readItems(h.root, slug).find(item => item.id === id).state;

test('a home that never set a project\'s switch keeps every project as before, and a project chosen once the switches are set starts off', t => {
  const h = workspace(t, ['api', 'web']);
  assert.deepEqual(switches(h), { api: true, web: true }, 'with YOLO mode never on, every project is as it was');
  assert.equal(readMode(h.root).yoloProjects, undefined, 'reading writes nothing');

  const turned = setYolo(h.root, { on: true }, NOW);

  assert.deepEqual(turned.filed.map(({ slug }) => slug), ['api', 'web'], 'turning it on takes on every project, as before');
  assert.deepEqual(readMode(h.root).yoloProjects, { api: true, web: true });
  choose(h, 'docs');
  assert.deepEqual(switches(h), { api: true, web: true, docs: false }, 'a project chosen since starts off');
  assert.equal(yoloOnProject(h.root, 'docs'), false);
});

test('a home where YOLO mode was on before projects had switches keeps it on where it took a project on, and one chosen since starts off', async t => {
  const h = workspace(t, ['api', 'web']);
  // As the pass before this change left it: the switch on and each chosen project's readiness work filed, with no project switches.
  writeMode(h.root, { yolo: { on: true, rate: 8 } });
  for (const slug of ['api', 'web']) fileItem(h.root, slug, { key: READY_KEY, kind: 'feature', title: `Get ${slug} ready for YOLO mode`, brief: 'Make it ready.' }, NOW);
  choose(h, 'docs');

  assert.deepEqual(switches(h), { api: true, web: true, docs: false });
  await yoloPass(h.root, { now: NOW });

  assert.equal(readinessItem(h, 'docs'), undefined, 'the pass never takes a project on by itself');
  assert.deepEqual(readMode(h.root).yoloProjects, { api: true, web: true, docs: false }, 'and writes each switch down as it stood');
});

test('a project turned off is never made ready, reviewed or merged by YOLO mode, and its changes wait for the user', async t => {
  const h = workspace(t, ['api', 'web']);
  setYolo(h.root, { on: true }, NOW);
  ready(h, 'api');
  ready(h, 'web');
  const onApi = finished(h, 'api', 'Fix login');
  const onWeb = finished(h, 'web', 'Fix signup');
  await survey(h);

  assert.deepEqual(setYoloProject(h.root, 'web', false, NOW), { slug: 'web', on: false, filed: [] });

  assert.deepEqual(switches(h), { api: true, web: false });
  assert.throws(() => runReadiness(h.root, 'web', NOW), /YOLO mode is off on web/);
  const reports = await yoloPass(h.root, { now: NOW, handOff: () => {} });
  assert.deepEqual(reports.map(({ slug }) => slug), ['api']);
  assert.deepEqual([stateOf(h, onApi), stateOf(h, onWeb)], ['merged', 'branch']);
  const web = workStatus(h.root).yolo.projects.find(({ slug }) => slug === 'web');
  assert.deepEqual([web.on, web.changes.map(({ why }) => why)], [false, ['YOLO mode is off on its project']]);
  assert.deepEqual(writeYoloReports(h.root, { now: NOW }).map(({ slug }) => slug), ['api'], 'and it has no report');

  // On again, the next pass takes its change. The main switch still decides first.
  setYoloProject(h.root, 'web', true, NOW);
  setYolo(h.root, { on: false }, NOW);
  assert.deepEqual(await yoloPass(h.root, { now: NOW }), []);
  setYolo(h.root, { on: true }, NOW);
  await survey(h);
  assert.deepEqual((await yoloPass(h.root, { now: NOW, handOff: () => {} })).map(({ slug }) => slug), ['web']);
});

test('turning a project off sets its queued readiness work aside and on puts it back, and turning one on files its readiness work', async t => {
  const h = workspace(t, ['api']);
  setYolo(h.root, { on: true }, NOW);
  const key = `item:api:${readinessItem(h, 'api').id}`;

  setYoloProject(h.root, 'api', false, NOW);
  assert.ok(readMode(h.root).queueSkipped.includes(key), 'its readiness work does not start by itself');
  setYoloProject(h.root, 'api', true, NOW);
  assert.ok(!readMode(h.root).queueSkipped.includes(key));

  // The same goes for what Hobkin filed to raise the project and nobody began, and for nothing else.
  const file = (itsKey, change = {}) => {
    const { id } = fileItem(h.root, 'api', { key: itsKey, kind: 'fix', title: itsKey, brief: 'What to raise.' }, NOW);
    updateItem(h.root, 'api', id, change, NOW);
    return `item:api:${id}`;
  };
  const queued = file('yolo:raise:suite:1e451a3c7000:2026-06-01');
  file('yolo:raise:proof:2026-06-01', { state: 'doing' });
  file('yolo:raise:coverage:2026-06-01', { state: 'branch', branch: 'hobkin/coverage' });
  file('Fix login');
  setYoloProject(h.root, 'api', false, NOW);
  assert.deepEqual(readMode(h.root).queueSkipped.toSorted(), [key, queued].toSorted());
  setYoloProject(h.root, 'api', true, NOW);
  assert.deepEqual(readMode(h.root).queueSkipped, []);

  choose(h, 'docs');
  const { filed } = setYoloProject(h.root, 'docs', true, NOW);
  assert.deepEqual([filed.length, readinessItem(h, 'docs')?.title], [1, 'Get docs ready for YOLO mode']);

  // With YOLO mode off, turning a project on files nothing: turning YOLO mode on does that.
  choose(h, 'lib');
  setYolo(h.root, { on: false }, NOW);
  assert.deepEqual(setYoloProject(h.root, 'lib', true, NOW).filed, []);
  assert.equal(readinessItem(h, 'lib'), undefined);

  assert.throws(() => setYoloProject(h.root, 'api', 'yes', NOW), /on or off/);
  assert.throws(() => setYoloProject(h.root, 'nowhere', true, NOW), /not a project work mode works on/);
  await assert.rejects(runWorkCommand(h.root, ['yolo', 'api', 'off']), /Pipe what the monitoring showed/, 'no hobkin work command sets a project\'s switch');
  assert.equal(yoloOnProject(h.root, 'api'), true);
});

test('once a pass has run, a project taken on Work later starts off, even where YOLO mode was never on, and turning YOLO mode on leaves it off', async t => {
  const h = workspace(t, ['api']);
  assert.equal(yoloOnProject(h.root, 'api'), true, 'before any pass, a home is as it was');

  await yoloPass(h.root, { now: NOW });

  assert.deepEqual(readMode(h.root).yoloProjects, { api: true }, 'the pass writes each project down as it stands');
  choose(h, 'late');
  assert.deepEqual(switches(h), { api: true, late: false });
  const turned = setYolo(h.root, { on: true }, NOW);
  assert.deepEqual([turned.filed.map(({ slug }) => slug), yoloOnProject(h.root, 'late')], [['api'], false]);
});

test('a readiness branch on a project YOLO mode is off on is not pushed or opened as a pull request', async t => {
  const h = workspace(t, ['api']);
  withOrigin(h.base, h.checkouts.api);
  setYolo(h.root, { on: true }, NOW);
  const { id } = readinessItem(h, 'api');
  updateItem(h.root, 'api', id, { state: 'doing' }, NOW);
  branched(h.checkouts.api, 'hobkin/ready-tests');
  recordReadiness(h.root, 'api', { ...allReady(), tests: { branch: 'hobkin/ready-tests', how: 'bin/test runs again.', proof: 'It ran.' } }, NOW);
  updateItem(h.root, 'api', id, { state: 'done' }, NOW);
  const calls = [];
  const gh = async args => {
    calls.push(args);
    return args[1] === 'create' ? 'https://github.invalid/the-user/api/pull/9\n' : '[]';
  };

  assert.deepEqual(await openReadinessPulls(h.root, { gh, now: NOW }), [], 'PR mode off does not publish readiness work');
  assert.deepEqual(calls, []);
  setProjectPrMode(h.root, 'api', 'published');
  setYoloProject(h.root, 'api', false, NOW);
  assert.deepEqual(await openReadinessPulls(h.root, { gh, now: NOW }), []);
  assert.deepEqual(calls, []);

  // On, it is for YOLO mode to land by its rating, so it stays a local branch until it is rated and left to the user (106-self-improvement).
  setYoloProject(h.root, 'api', true, NOW);
  assert.deepEqual(await openReadinessPulls(h.root, { gh, now: NOW }), []);
  assert.deepEqual(calls, []);
  const branch = readItems(h.root, 'api').find(({ key }) => key === 'yolo:pr:hobkin/ready-tests');
  const offer = () => openReadinessPulls(h.root, { gh, waits: new Set([`api:${branch.id}`]), now: NOW });
  // Nothing leaves this Mac by itself while Work mode is off or paused, or the project is.
  for (const [stop, go] of [
    [() => writeMode(h.root, { enabled: false }), () => writeMode(h.root, { enabled: true })],
    [() => writeMode(h.root, { pausedAt: new Date(NOW).toISOString() }), () => writeMode(h.root, { pausedAt: null })],
    [() => pauseWork(h.root, 'api'), () => resumeWork(h.root, 'api')],
  ]) {
    stop();
    assert.deepEqual([await offer(), calls], [[], []]);
    go();
  }
  assert.equal((await offer()).length, 1);
});

test('readiness opens no more pull requests once the user turns a switch off, says no to one or changes the PR setting while it opens the first', async t => {
  for (const [what, change] of Object.entries({
    'Work mode off': h => writeMode(h.root, { enabled: false }),
    'YOLO mode off on the project': h => setYoloProject(h.root, 'api', false, NOW),
    'no more pull requests': h => setProjectPrMode(h.root, 'api', 'off'),
    'a no to the second': h => declineItem(h.root, 'api', readItems(h.root, 'api').find(({ branch }) => branch === 'hobkin/ready-logs').id, NOW),
  })) {
    const h = workspace(t, ['api']);
    withOrigin(h.base, h.checkouts.api);
    setYolo(h.root, { on: true }, NOW);
    setProjectPrMode(h.root, 'api', 'published');
    const { id } = readinessItem(h, 'api');
    updateItem(h.root, 'api', id, { state: 'doing' }, NOW);
    const names = ['errors', 'logs'];
    for (const name of names) branched(h.checkouts.api, `hobkin/ready-${name}`);
    recordReadiness(h.root, 'api', { ...allReady(), ...Object.fromEntries(names.map(name => [name, { branch: `hobkin/ready-${name}`, how: 'It is set up.', proof: 'It ran.' }])) }, NOW);
    updateItem(h.root, 'api', id, { state: 'done' }, NOW);
    let created = 0;
    const gh = async args => {
      if (args[1] !== 'create') return '[]';
      created += 1;
      await change(h);
      return `https://github.invalid/the-user/api/pull/${created}\n`;
    };
    const waits = new Set(readItems(h.root, 'api').map(item => `api:${item.id}`));
    await openReadinessPulls(h.root, { gh, waits, now: NOW });
    assert.equal(created, 1, what);
  }
});
