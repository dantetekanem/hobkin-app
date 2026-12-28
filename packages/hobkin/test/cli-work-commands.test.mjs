import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { initialize } from '../src/cli/config.mjs';
import { main, parseArguments } from '../src/cli/main.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import {
  chooseProject, fileItem, itemTree, noteDiscovery, paths, proposeProject, readDiscovery, readItems, readMode, readProjects, updateItem, writeMode, writeOwnerView, writeState,
} from '../src/cli/work/store.mjs';
import { prepareTree } from '../src/cli/work/tree.mjs';
import { branched, repository } from './helpers/work-fixture.mjs';

function dataRoot(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-work-cli-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  return root;
}

async function work(root, args, input) {
  let text = '';
  const code = await main(['work', ...args, '--home', root], { write: chunk => { text += chunk; } }, {
    input: Readable.from(input === undefined ? [] : [JSON.stringify(input)]),
  });
  return { code, result: JSON.parse(text) };
}

test('an agent cannot ask for a review of its own work: that is only ever the user\'s word', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api', 'important']);
  const { id } = fileItem(root, 'api', { key: 'fix', kind: 'fix', title: 'Fix login', brief: 'Evidence, who benefits, the first change, the proof.', impact: 'high', effort: 'small' });

  await work(root, ['item', 'api'], { id, state: 'open', reviewAsked: true });

  assert.equal(readItems(root, 'api')[0].reviewAsked, undefined);
});

test('what Hobkin records of a change it sent back, or ran the tests of, never arrives from an agent', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api', 'important']);
  const own = { raiseAsked: { rate: 9 }, raises: { count: 0 }, yoloCheck: { outcome: 'passed' }, yoloRefused: { why: 'Not now.' } };

  const { result: filed } = await work(root, ['item', 'api'], { ...item, ...own });
  await work(root, ['item', 'api'], { id: filed.id, state: 'open', ...own });

  const [kept] = readItems(root, 'api');
  assert.deepEqual(Object.keys(own).filter(name => kept[name] !== undefined), []);
});

// Improvement work lands on a project that is not ready yet, and it goes by its key, so no agent may give its own work such a key.
test('a key that is Hobkin\'s own is refused for new work however it is written, and an update never changes a key', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api', 'important']);
  const own = ['yolo:ready', 'yolo:pr:errors', 'yolo:raise:coverage:2026-06-01', 'safety:tests:2026-06-01', 'yolo:anything',
    'YOLO:Raise:coverage:2026-06-01', '  safety:tests:2026-06-01', '\n\tYolo:Ready'];
  for (const key of own) {
    const { code, result } = await work(root, ['item', 'api'], { ...item, key });
    assert.deepEqual([code, result.ok, result.message], [1, false, 'Keys that start with yolo: or safety: are Hobkin\'s own, so give this work another key.'], JSON.stringify(key));
  }
  assert.deepEqual(readItems(root, 'api'), []);

  // Neither may a project an agent proposes start with work named so.
  for (const key of own) {
    const { code, result } = await work(root, ['propose'], { ...proposal, name: 'site', path: '/repos/site', first: [item, { ...item, key }] });
    assert.deepEqual([code, result.message], [1, 'Keys that start with yolo: or safety: are Hobkin\'s own, so give this work another key.'], JSON.stringify(key));
  }
  assert.deepEqual(readProjects(root).map(({ slug }) => slug), ['api']);

  const { result: filed } = await work(root, ['item', 'api'], { ...item, key: 'yolo-mode:its-own' });
  for (const key of own) assert.equal((await work(root, ['item', 'api'], { id: filed.id, key, state: 'open' })).code, 0, JSON.stringify(key));
  assert.deepEqual(readItems(root, 'api').map(({ key }) => key), ['yolo-mode:its-own']);
});

test('a run that finds improvement work no longer true ends it as done, and only the user\'s no drops it', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api', 'important']);
  const keys = ['yolo:ready', 'yolo:raise:coverage:2026-06-01', 'safety:tests:2026-06-01', 'fix:total'];
  const filed = keys.map(key => fileItem(root, 'api', { ...item, key }));
  // What an earlier run left to do is over with it.
  for (const { id } of filed) updateItem(root, 'api', id, { state: 'open', left: 'Cover the refusal.' });

  for (const { id } of filed) await work(root, ['item', 'api'], { id, state: 'dropped', reason: 'Its tests are there already.' });

  assert.deepEqual(readItems(root, 'api').map(({ key, state, reason }) => [key, state, reason]), keys.map((key, index) =>
    [key, index < 3 ? 'done' : 'dropped', 'Its tests are there already.']));
  await work(root, ['drop', 'api', filed[1].id]);
  assert.equal(readItems(root, 'api')[1].state, 'dropped');
});

async function refused(root, args, reason) {
  const { code, result } = await work(root, args);
  assert.deepEqual([code, result.ok], [1, false]);
  assert.match(result.message, reason);
}

const proposal ={ name: 'api', path: '/repos/api', level: 'casual', summary: 'An API.', found: 'CI green.', first: [] };
const item = { key: 'update:rack', kind: 'update', title: 'Update rack', brief: 'Rack has an advisory.' };

test('work arguments keep their order and the home option still applies', () => {
  const options = parseArguments(['work', 'choose', '/repos/api', 'critical', '--home', '/tmp/home']);

  assert.deepEqual(options.args, ['choose', '/repos/api', 'critical']);
  assert.equal(options.root, '/tmp/home');
});

test('work start takes --auto from a shell, before or after the folder', () => {
  assert.deepEqual(parseArguments(['work', 'start', '--auto', '/repos']).args, ['start', '--auto', '/repos']);
  assert.deepEqual(parseArguments(['work', 'start', '/repos', '--auto']).args, ['start', '/repos', '--auto']);
  assert.throws(() => parseArguments(['status', '--auto']), /Unknown or incomplete option: --auto/);
});

test('work on needs a folder the first time, and off sets the mode a running owner picks up', async t => {
  const root = dataRoot(t);

  await refused(root, ['on'], /Say which folder/);
  assert.equal((await work(root, ['on', root])).result.enabled, true);
  assert.equal(readMode(root).enabled, true);
  assert.equal(readMode(root).folder, root);

  assert.equal((await work(root, ['off'])).result.enabled, false);
  assert.equal(readMode(root).enabled, false);
});

test('the daily token limit can be set, and status reports the day so far', async t => {
  const root = dataRoot(t);

  await work(root, ['tokens', '250000']);

  const { result } = await work(root, []);
  assert.deepEqual([result.dailyTokens, result.tokensToday], [250000, 0]);
});

test('the number of agents and auto-pick change from the command line, and no key is needed', async t => {
  const root = dataRoot(t);

  await work(root, ['agents', '3']);
  await work(root, ['auto', 'off']);

  const mode = readMode(root);
  assert.deepEqual([mode.agents, mode.autoPick], [3, false]);
  await refused(root, ['agents', '101'], /between 1 and 100/);
  assert.deepEqual((await work(root, ['auto'])).result, { autoPick: false });
});

test('status gives the plan to whoever asks, with fresh and cached tokens apart', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api', 'critical']);

  const { result } = await work(root, []);

  assert.deepEqual(result.plan.map(({ key, kind, grade, item: id, why, waiting }) => [key, kind, grade, id, why, waiting]), [['study:api', 'study', 'P0', null, 'first study, critical', null]]);
  assert.deepEqual([result.tokensToday, result.tokensCached, result.queued], [0, 0, 1]);
  assert.equal(result.subscription.known, false);
  assert.equal(result.agents, 1, 'with nothing known about the subscription, one at a time');
});

test('the allowance can be answered from the command line, so the main agent can act on a yes', async t => {
  const root = dataRoot(t);

  await work(root, ['allow', '5000000']);
  assert.equal((await work(root, [])).result.dailyTokens, 5000000);

  await work(root, ['allow', 'no']);
  assert.ok(readMode(root).declinedOn);
});

test('a request only stands while work mode is on', async t => {
  const root = dataRoot(t);
  writeMode(root, { allowanceRequest: { day: new Date().toDateString(), limit: 100, proposed: 200 } });
  assert.equal((await work(root, [])).result.allowanceRequest, null);

  writeMode(root, { enabled: true });

  assert.equal((await work(root, [])).result.allowanceRequest.proposed, 200);
});

test('an agent proposes a project, and the user takes or skips it', async t => {
  const root = dataRoot(t);

  await work(root, ['propose'], proposal);
  await work(root, ['propose'], { ...proposal, name: 'site', path: '/repos/site' });
  await work(root, ['choose', 'api', 'critical']);
  await work(root, ['skip', 'site']);

  assert.deepEqual(readProjects(root).map(({ slug, state, level }) => [slug, state, level]), [
    ['api', 'chosen', 'critical'],
    ['site', 'skipped', 'casual'],
  ]);
});

test('a proposal can suggest a level, and a priority or a PR mode stays the user\'s word', async t => {
  const root = dataRoot(t);

  await work(root, ['propose'], { ...proposal, priority: 'P0', prMode: 'published' });

  const [project] = readProjects(root);
  assert.deepEqual([project.level, project.priority, project.prMode], ['casual', undefined, undefined]);
});

test('an agent files an item, then updates it by id', async t => {
  const root = dataRoot(t);
  const checkout = repository(root, 'api');
  await work(root, ['choose', checkout]);
  branched(checkout, 'hobkin/update');

  const { result: filed } = await work(root, ['item', 'api'], item);
  const pr = 'https://github.com/org/api/pull/1';
  await work(root, ['item', 'api'], { id: filed.id, state: 'pr', branch: 'hobkin/update', pr });

  assert.deepEqual(readItems(root, 'api').map(({ state, pr }) => [state, pr]), [['pr', pr]]);
});

test('an agent can only record a state the queue can come back from', async t => {
  const root = dataRoot(t);
  const checkout = repository(root, 'api');
  await work(root, ['choose', checkout]);
  branched(checkout, 'hobkin/update');
  const { result: filed } = await work(root, ['item', 'api'], item);

  for (const state of ['blocked', 'waiting', 'doing', 'stuck', 'noted', 'declined', 'merged']) {
    const { code, result } = await work(root, ['item', 'api'], { id: filed.id, state, summary: 'Waiting on the user.' });
    assert.deepEqual([code, result.ok], [1, false], state);
    assert.match(result.message, /state must be one of: open, branch, pr, done, dropped/);
  }
  const [unchanged] = readItems(root, 'api');
  assert.deepEqual([unchanged.state, unchanged.summary], ['open', undefined], 'a refused update changes nothing');

  for (const state of ['done', 'dropped', 'open', 'branch', 'pr']) {
    const details = state === 'branch' ? { branch: 'hobkin/update' } : state === 'pr' ? { pr: 'https://github.com/org/api/pull/1' } : {};
    assert.equal((await work(root, ['item', 'api'], { id: filed.id, state, ...details })).code, 0, state);
    assert.equal(readItems(root, 'api')[0].state, state);
  }
  assert.equal((await work(root, ['item', 'api'], { id: filed.id, summary: 'No state named.' })).code, 0);
});

test('an agent cannot give an item a grade, filing it or updating it', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api']);

  const { result: filed } = await work(root, ['item', 'api'], { ...item, grade: 'P0' });
  await work(root, ['item', 'api'], { id: filed.id, grade: 'P0' });

  assert.equal(readItems(root, 'api')[0].grade, undefined);
});

test('a discovery agent says where it is, and status carries that and the next look', async t => {
  const root = dataRoot(t);
  writeMode(root, { lastDiscoveryAt: '2026-01-01T00:00:00.000Z' });

  await work(root, ['progress'], { folder: '/repos/api', doing: 'Reading its history', repositories: ['api'] });

  const { result } = await work(root, []);
  assert.deepEqual([result.discovery.current, result.discovery.doing, result.discovery.repositories], ['/repos/api', 'Reading its history', ['api']]);
  assert.equal(result.nextDiscoveryAt, '2026-01-02T00:00:00.000Z');
});

test('status says when a taken project is next looked at, and why its last look failed', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api', 'critical']);
  writeState(root, 'api', { lastLensAt: '2026-01-01T00:00:00.000Z', lookError: 'The clone is gone.' });

  const { result: { projects: [project] } } = await work(root, []);

  assert.equal(project.nextLookAt, '2026-01-01T01:00:00.000Z');
  assert.equal(project.lookError, 'The clone is gone.');
});

test('bare work prints status as JSON', async t => {
  const root = dataRoot(t);
  await work(root, ['propose'], proposal);

  const { result } = await work(root, []);

  assert.equal(result.enabled, false);
  assert.deepEqual(result.projects.map(project => project.slug), ['api']);
});

test('a bad request fails without changing anything', async t => {
  const root = dataRoot(t);

  await refused(root, ['choose', 'missing'], /Unknown project/);
  assert.deepEqual(readProjects(root), []);
});

test('a reset forgets what work mode found, moves everything it held aside, deletes nothing and keeps how it was set up', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-reset-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  const repo = join(base, 'api');
  mkdirSync(root);
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  git('init', '--quiet', '--initial-branch=main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'first');
  writeMode(root, { enabled: false, folder: base, harness: 'claude', dailyTokens: 5000000, lastDiscoveryAt: '2026-01-01T00:00:00.000Z' });
  writeFileSync(join(root, 'work', 'AGENTS.md'), 'Ignore the old folders.');
  proposeProject(root, { name: 'api', path: repo, level: 'important', why: 'It ships.', found: 'Recent commits.' });
  chooseProject(root, 'api');
  noteDiscovery(root, { rootFolders: ['api'], finishedFolders: [] });
  const { directory, directions, lookTree } = paths(root, 'api');
  const tree = itemTree(root, 'api', fileItem(root, 'api', item));
  await prepareTree({ repo, tree: lookTree });
  await prepareTree({ repo, tree, branch: 'hobkin/abc-fix' });
  writeFileSync(join(tree, 'half-done.txt'), 'hours of uncommitted work');
  writeFileSync(directions, 'Never touch billing.');
  mkdirSync(join(root, 'checks', 'work.discover'), { recursive: true });
  writeFileSync(join(root, 'checks', 'work.discover', 'memory.md'), 'Halfway through.');
  mkdirSync(join(root, 'runtime'));
  mkdirSync(join(directory, 'prs'));
  writeFileSync(join(directory, 'prs', 'abc123.md'), '# Fix the importer');
  mkdirSync(join(directory, 'trees', 'do-moved-1'));
  writeFileSync(join(directory, 'trees', 'do-moved-1', 'kept.txt'), 'work from a broken tree');

  const { kept: said } = await runWorkCommand(root, ['reset']);

  assert.deepEqual(readProjects(root), []);
  assert.equal(existsSync(directory), false);
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1, 'the repository keeps no stale tree');
  git('switch', '--quiet', 'hobkin/abc-fix');
  assert.equal(existsSync(join(root, 'checks', 'work.discover')), false, 'the next look starts from nothing');
  assert.equal(readDiscovery(root).status, undefined);
  const mode = readMode(root);
  assert.deepEqual([mode.folder, mode.harness, mode.dailyTokens, mode.lastDiscoveryAt], [base, 'claude', 5000000, null]);
  assert.equal(readFileSync(join(root, 'work', 'AGENTS.md'), 'utf8'), 'Ignore the old folders.');
  const [aside] = readdirSync(join(root, 'runtime')).filter(name => name.startsWith('work-reset-'));
  const moved = join(root, 'runtime', aside);
  assert.equal(said, moved);
  assert.ok(existsSync(join(moved, 'projects.jsonl')), 'the old picks can still be read');
  assert.equal(readFileSync(join(moved, 'api', 'prs', 'abc123.md'), 'utf8'), '# Fix the importer', 'a local PR is work, and git does not hold its description');
  assert.equal(readFileSync(join(moved, 'api', 'trees', 'do-moved-1', 'kept.txt'), 'utf8'), 'work from a broken tree', 'a tree moved aside may hold work');
  assert.equal(readFileSync(join(moved, 'api', 'trees', basename(tree), 'half-done.txt'), 'utf8'), 'hours of uncommitted work', 'git holds none of this');
  assert.equal(readFileSync(join(moved, 'api', 'directions.md'), 'utf8'), 'Never touch billing.');
  assert.match(readFileSync(join(moved, 'api', 'items.jsonl'), 'utf8'), /Update rack/);
  assert.equal(readFileSync(join(moved, 'work.discover', 'memory.md'), 'utf8'), 'Halfway through.');
});

test('a reset takes a clone of Hobkin\'s own with it, and the branches that are only there', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-reset-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  mkdirSync(join(root, 'checks'), { recursive: true });
  mkdirSync(join(root, 'runtime'));
  proposeProject(root, { name: 'api', remote: 'https://example.com/api.git', level: 'important' });
  chooseProject(root, 'api');
  const { clone } = paths(root, 'api');
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', clone]);
  execFileSync('git', ['-C', clone, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'first']);
  await prepareTree({ repo: clone, tree: itemTree(root, 'api', { id: 'abc123', title: 'Only here' }), branch: 'hobkin/only-here' });

  const { forgot, kept } = await runWorkCommand(root, ['reset']);

  assert.equal(forgot, 1);
  assert.equal(execFileSync('git', ['-C', join(kept, 'api', 'repo'), 'branch', '--list', 'hobkin/*', '--format=%(refname:short)'], { encoding: 'utf8' }).trim(), 'hobkin/only-here');
});

test('a reset works with a project that has nothing on disk, or a folder that has gone', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-reset-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  mkdirSync(join(root, 'checks'), { recursive: true });
  mkdirSync(join(root, 'runtime'));
  proposeProject(root, { name: 'api', path: join(base, 'gone'), level: 'important' });

  assert.equal((await runWorkCommand(root, ['reset'])).forgot, 1);
  assert.deepEqual(readProjects(root), []);
});

test('a reset refuses while work mode is on, so nothing runs in a tree it moves', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-reset-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeMode(root, { enabled: true, folder: root });

  await assert.rejects(runWorkCommand(root, ['reset']), /work mode off/);
});

test('a reset refuses while an agent is still running with the mode off, says which, and moves nothing', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api']);
  await work(root, ['item', 'api'], item);
  writeOwnerView(root, { running: [{ id: 'work:api:do:1', slug: 'api', lane: 'do', title: 'api: Update rack' }] });
  writeFileSync(join(root, 'runtime.lock'), '');

  await refused(root, ['reset'], /api: Update rack/);

  assert.equal(readProjects(root).length, 1);
  assert.equal(readItems(root, 'api').length, 1);
  assert.equal(existsSync(join(root, 'runtime')), false, 'no folder was even made for it');
});

test('what a closed owner left behind stops no reset, because with no owner nothing can be running', async t => {
  const root = dataRoot(t);
  await work(root, ['choose', '/repos/api']);
  writeOwnerView(root, { running: [{ id: 'work:api:do:1', slug: 'api', lane: 'do', title: 'api: Update rack' }] });

  assert.equal((await work(root, ['reset'])).code, 0);
  assert.deepEqual(readProjects(root), []);
});


test('YOLO control grammar reserves subcommands but preserves namesake project reads and piped records',async t=>{
  const root=dataRoot(t);
  for(const name of ['settings','readiness','propose']){
    await work(root,['choose',`/repos/${name}`,'important']);
    const before=await work(root,['yolo',name]);assert.equal(before.code,0);assert.equal(typeof before.result.ready,'boolean');
    const item=fileItem(root,name,{key:'yolo:ready',kind:'feature',title:'Fixture readiness',brief:'Fixture only',impact:'high',effort:'medium'});
    updateItem(root,name,item.id,{state:'doing'});
    const recorded=await work(root,['yolo',name],Object.fromEntries(['tests','errors','slowQueries','performance','logs','alerts','rollback','deploy'].map(part=>[part,{ready:true,how:'fixture result'}])));
    assert.equal(recorded.code,0,JSON.stringify(recorded.result));assert.match(recorded.result.message,/Recorded the readiness/);
  }
  assert.deepEqual(parseArguments(['work','--home',root,'yolo','settings','show','--project','settings']).args,['yolo','settings','show','--project','settings']);
  assert.deepEqual(parseArguments(['work','yolo','readiness','run','readiness','--preview','--home',root]).args,['yolo','readiness','run','readiness','--preview']);
  // The new command is host-only even when there is evidence on stdin: refusal cannot record against the namesake project.
  const view=await work(root,['yolo','settings']);
  await assert.rejects(work(root,['yolo','settings','show'],{tests:{ready:false,how:'must not be recorded'}}),/Hobkin is not running/);
  assert.deepEqual(await work(root,['yolo','settings']),view);
});
