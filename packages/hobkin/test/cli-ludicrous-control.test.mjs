import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { marked } from '../src/cli/ludicrous/agents.mjs';
import { changeRun, folderState, readRun, runDirectory } from '../src/cli/ludicrous/run.mjs';
import { poolFolder, readJobs, writeJob, readJob } from '../src/cli/pool/jobs.mjs';
import { chooseProject, readProject } from '../src/cli/work/store.mjs';
import { CONFIG, ludicrousHome, PLAN, roleOf, valuesOf, write } from './helpers/ludicrous.mjs';
import { commit, git, writeJson } from './helpers/work-fixture.mjs';

const asked = { action: 'plan', slug: 'harbor', idea: 'A harbor for everyone.', tier: 30 };
const owner = () => {};
const refused = (promise, code) => assert.rejects(promise, error => error.code === code && error.message === `Ludicrous control ${code}.`);
function fixture(t) {
  const h = ludicrousHome(t, { origin: false }); // no push, even to a fixture origin
  const config = structuredClone(CONFIG);
  const options = { config, piAgentDir: join(h.base, 'private-fixture-pi'), gh: () => assert.fail('no code host calls') };
  const c = h.conductor(options);
  return { ...h, c, config, restart: () => h.conductor(options) };
}
async function take(c, asked) {
  return c.commitControl((await c.previewControl(asked)).pin, owner);
}
async function ready(h, guarded = true) {
  if (guarded) await take(h.c, asked);
  else await h.plan();
  write(h.folder, '_specs/ludicrous/plan.json', JSON.stringify(PLAN));
  git(h.folder, 'add', '_specs'); git(h.folder, 'commit', '-qm', 'Scripted plan');
  return changeRun(h.root, readRun(h.root), { phase: 'plan-ready', planned: true, step: null });
}
function machine(h) {
  const workerId = '86ab82ae-8ca7-4dda-b01c-6dc537734f18';
  const file = join(poolFolder(h.root), 'machines.json'), contact = join(poolFolder(h.root), 'contact.json');
  const row = { name: 'studio', workerId, link: { kind: 'local', home: join(h.base, 'offline-fixture') }, pairedAt: new Date(h.clock.now).toISOString(),
    slots: 1, tools: [], token: '1'.repeat(64), revokedAt: null };
  const install = (changes = {}) => writeJson(file, { studio: { ...row, ...changes } });
  const reachable = (online, capabilities = ['ludicrous-packet-v1']) => writeJson(contact, { studio: { reachable: online, facts: { capabilities } } });
  install(); reachable(true);
  return { install, reachable, row };
}

test('planning preflight binds source HEAD and the possibly different default-branch revision; only native owner admission changes anything', async t => {
  const h = fixture(t);
  git(h.folder, 'switch', '-qc', 'other'); commit(h.folder, 'extra', 'other branch');
  const q = { ...asked }, { pin, display } = await h.c.previewControl(q);
  assert.equal(display.head, git(h.folder, 'rev-parse', 'other'));
  assert.equal(display.baseCommit, git(h.folder, 'rev-parse', 'main'));
  assert.notEqual(display.head, display.baseCommit);
  assert.deepEqual([display.runId, display.phase, display.approved, display.hasRemote], [null, null, false, false]);
  assert.deepEqual(display.bindings, { max: { model: 'fixture/max', effort: 'max' } });
  assert.equal(readRun(h.root), null); assert.equal(readProject(h.root, 'harbor').ludicrous, undefined);
  assert.equal(git(h.folder, 'branch', '--list', 'ludicrous/*'), ''); assert.equal(h.pis.started.length, 0);
  await refused(h.restart().commitControl(pin, owner), 'stale');
  await refused(h.c.commitControl(structuredClone(pin), owner), 'stale');
  await refused(h.c.commitControl(pin, () => { throw Error('owner changed'); }), 'stale');
  await refused(h.c.commitControl(pin, owner), 'stale');
  const accepted = await h.c.previewControl(q);
  q.idea = 'mutated'; accepted.display.tier = 100;
  const receipt = await h.c.commitControl(accepted.pin, owner), run = readRun(h.root);
  assert.deepEqual(receipt, { runId: run.id, slug: 'harbor', phase: 'planning' });
  assert.deepEqual([run.idea, run.tier, run.approved, run.control.stage], [asked.idea, 30, false, 'plan']);
  assert.equal(git(h.folder, 'rev-parse', 'HEAD'), display.baseCommit);
  assert.equal(run.workerGrant, undefined); assert.deepEqual(readJobs(h.root), []);
  await refused(h.c.commitControl(accepted.pin, owner), 'stale');
  await refused(h.c.previewControl(asked), 'busy'); await refused(h.c.previewControl({ action: 'go', runId: run.id }), 'stale');
  assert.equal(h.pis.started.length, 0);
});

test('dirty, moved HEAD, changed model/worker/checkout or unprovable Git cannot silently replace a planning pin', async t => {
  const h = fixture(t), dest = machine(h);
  let preview = await h.c.previewControl(asked);
  write(h.folder, 'dirty', 'not committed'); await refused(h.c.commitControl(preview.pin, owner), 'stale');
  assert.equal((await folderState(h.root, 'harbor')).clean, false);
  git(h.folder, 'add', 'dirty'); git(h.folder, 'commit', '-qm', 'Keep work');
  preview = await h.c.previewControl(asked); commit(h.folder, 'app.txt', 'new revision');
  await refused(h.c.commitControl(preview.pin, owner), 'stale');
  preview = await h.c.previewControl(asked); h.config.tiers.max.model = 'fixture/replaced';
  await refused(h.c.commitControl(preview.pin, owner), 'stale');
  preview = await h.c.previewControl({ ...asked, machine: 'studio' });
  assert.equal(preview.display.workerMachine.name, 'studio'); dest.install({ link: { kind: 'local', home: join(h.base, 'replacement') } });
  await refused(h.c.commitControl(preview.pin, owner), 'stale');
  dest.reachable(false); await refused(h.c.previewControl({ ...asked, machine: 'studio' }), 'unavailable');
  preview = await h.c.previewControl(asked);
  const moved = join(h.base, 'nested', 'harbor'); mkdirSync(moved, { recursive: true }); chooseProject(h.root, moved, 'important', h.clock.now);
  await refused(h.c.commitControl(preview.pin, owner), 'stale');
  const state = await folderState(h.root, 'harbor'); assert.equal(state.clean, false); assert.match(state.reason, /could not verify/);
  assert.equal(readRun(h.root), null); assert.deepEqual(readJobs(h.root), []); assert.equal(h.pis.started.length, 0);
});

test('native window and guarded Stop after planning but before Go never start compile/publication, including unknown legacy approval', async t => {
  for (const path of ['guarded', 'window', 'legacy']) {
    const h = fixture(t), run = await ready(h, path === 'guarded');
    if (path === 'legacy') { const { approved, ...legacy } = run; writeJson(join(runDirectory(h.root, run.id), 'run.json'), legacy); }
    const stopped = path === 'guarded' ? await take(h.c, { action: 'stop', runId: run.id }) : await h.c.stop();
    assert.equal(stopped.phase, 'stopped');
    const restarted = h.restart(); await restarted.open(); await restarted.tick();
    const after = readRun(h.root); assert.equal(after.phase, 'stopped'); assert.equal(after.compile, null); assert.equal(after.pr, null);
    assert.equal(h.pis.started.length, 0); assert.equal(existsSync(join(runDirectory(h.root, run.id), 'report.md')), false);
    assert.deepEqual(readJobs(h.root), []);
  }
});

test('Go validates stable IDs/defaults, pins the entire plan revision and consumes each override once; no answer implies no build', async t => {
  const h = fixture(t), run = await ready(h), go = { action: 'go', runId: run.id };
  await refused(h.c.previewControl({ ...go, answers: { mystery: 'a' } }), 'invalid');
  await refused(h.c.previewControl({ ...go, answers: { q1: 'mystery' } }), 'invalid');
  const defaults = await h.c.previewControl(go);
  assert.deepEqual(defaults.display.answers, {}); assert.equal(defaults.display.plan.questions[0].pick, 'b');
  const q = { ...go, answers: { q1: 'a' } }, reviewed = await h.c.previewControl(q);
  q.answers.q1 = 'b'; reviewed.display.answers.q1 = 'b';
  commit(h.folder, 'unrelated', 'branch moved'); await refused(h.c.commitControl(reviewed.pin, owner), 'stale');
  assert.deepEqual(readRun(h.root).answers, {}); assert.equal(readRun(h.root).approved, false);
  const accepted = await h.c.previewControl({ ...go, answers: { q1: 'a' } });
  accepted.display.plan.questions[0].options.length = 0;
  const receipt = await h.c.commitControl(accepted.pin, owner);
  assert.equal(receipt.phase, 'planning');
  assert.deepEqual([readRun(h.root).approved, readRun(h.root).step, readRun(h.root).control.stage, readRun(h.root).answers], [true, 'answers', 'build', { q1: 'a' }]);
  await refused(h.c.commitControl(accepted.pin, owner), 'stale');
  const restarted = h.restart(); await restarted.open(); assert.equal(readRun(h.root).step, 'answers');
  assert.equal(h.pis.started.length, 0); assert.deepEqual(readJobs(h.root), []);
});

test('only the exact native packet pairing receives a Go grant; stopped build cannot replay or retarget a changed pairing', async t => {
  const h = fixture(t), m = machine(h), run = await ready(h), go = { action: 'go', runId: run.id, machine: 'studio' };
  const preview = await h.c.previewControl(go); m.install({ token: '2'.repeat(64) });
  await refused(h.c.commitControl(preview.pin, owner), 'stale'); assert.equal(readRun(h.root).approved, false);
  m.install(); await take(h.c, go);
  const approved = readRun(h.root); assert.equal(approved.phase, 'building'); assert.equal(approved.workerGrant.workerId, m.row.workerId);
  assert.equal(approved.workerGrant.project, h.folder); assert.equal(approved.workerGrant.pairingId, preview.display.workerMachine.pairingId);
  const stopped = await take(h.c, { action: 'stop', runId: run.id }); assert.equal(stopped.phase, 'compiling');
  await refused(h.c.previewControl({ action: 'stop', runId: run.id }), 'stale');
  // Script completion of the native compile, without running a compiler, push or PR.
  changeRun(h.root, readRun(h.root), { phase: 'stopped', compile: null, pr: { url: 'https://fixture.invalid/pull/12', draft: true } });
  const resume = { action: 'resume', runId: run.id };
  const held = await h.c.previewControl(resume); assert.deepEqual(held.display.workerMachine, preview.display.workerMachine);
  m.reachable(false); await refused(h.c.commitControl(held.pin, owner), 'stale');
  m.reachable(true); m.install({ pairedAt: '2026-12-01T00:00:00.000Z' });
  await assert.rejects(h.c.previewControl(resume)); // not local or a fresh pairing in its place
  m.install(); await take(h.c, resume); assert.equal(readRun(h.root).workerGrant.workerId, m.row.workerId);
  assert.deepEqual(readJobs(h.root), []); assert.equal(h.pis.started.length, 0);
});

test('scripted lost-contact packet Stop remains compiling across recovery; no fallback dispatch and no claimed stop receipt', async t => {
  const h = fixture(t), m = machine(h), run = await ready(h);
  await take(h.c, { action: 'go', runId: run.id, machine: 'studio' });
  const grant = readRun(h.root).workerGrant, id = 'job-123456789abc', packet = 'foundation-1', revision = git(h.folder, 'rev-parse', 'HEAD');
  const profile = { kind: 'ludicrous-packet-v1', runId: run.id, grantId: grant.id, area: 'foundation', packet, attempt: id, packetHash: 'a'.repeat(64) };
  const record = { area: 'foundation', state: 'remote', agent: id, tries: 1, startedAt: new Date(h.clock.now).toISOString(), published: true,
    remote: { id, profile, revision, paths: ['app.txt'] } };
  writeJson(join(runDirectory(h.root, run.id), 'packets.json'), { [packet]: record });
  writeJob(h.root, { id, profile, revision, project: grant.project, pin: grant.name, machine: grant.name, expectedWorkerId: grant.workerId,
    expectedPairedAt: grant.pairedAt, pairingId: grant.pairingId, endpointId: grant.endpointId, executions: 1, state: 'running', contact: { lost: true } });
  m.reachable(false);
  const receipt = await take(h.c, { action: 'stop', runId: run.id }); assert.equal(receipt.phase, 'compiling');
  assert.equal(readJob(h.root, id).cancel.state, 'pending');
  const restarted = h.restart(); await restarted.open(); await restarted.tick();
  assert.equal(readRun(h.root).phase, 'compiling'); assert.equal(restarted.view().run.packetWorkers.unknown, 1);
  await refused(restarted.previewControl({ action: 'resume', runId: run.id }), 'stale');
  assert.deepEqual(readJobs(h.root).map(row => row.id), [id]); assert.equal(h.pis.started.length, 0);
});

test('native recovery refuses a different checked-out branch and keeps the approved planner model across settings changes', async t => {
  const h = fixture(t); await take(h.c, asked);
  git(h.folder, 'switch', '-q', 'main'); const c = h.restart(); await c.open(); await c.tick();
  assert.equal(h.pis.started.length, 0); assert.equal(readRun(h.root).phase, 'planning');
  git(h.folder, 'switch', '-q', readRun(h.root).branch);
  h.config.tiers.max.model = 'fixture/not-reviewed'; await c.tick();
  assert.deepEqual(h.pis.started.map(roleOf), ['planner']);
  assert.deepEqual(valuesOf(h.pis.started[0].args, '--model'), ['fixture/max']);
  await c.close(); // only scripted process groups
});

test('the process sweep matches the complete run marker and home directory, without inspecting or killing live processes', async () => {
  const rows = async () => ['101 pi HOBKIN_LUDICROUS=abc-2 LUDICROUS_RUN=/one/abc-2', '102 pi HOBKIN_LUDICROUS=abc LUDICROUS_RUN=/two/abc',
    '103 pi HOBKIN_LUDICROUS=abc LUDICROUS_RUN=/one/abc-2 OTHER=yes', '104 pi HOBKIN_LUDICROUS=abc LUDICROUS_RUN=/one/abc OTHER=yes'];
  assert.deepEqual(await marked('abc', { self: 999, directory: '/one/abc', rows }), [104]);
});
