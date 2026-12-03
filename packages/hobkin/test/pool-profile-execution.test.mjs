import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLink } from '../src/cli/pool/link.mjs';
import { availableWorkspace } from '../src/cli/pool/chat.mjs';
import { initialize } from '../src/cli/config.mjs';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { submitJob, tickPool } from '../src/cli/pool/coordinator.mjs';
import { allowProject, denyProject, pairMachine, readContact, revokeMachine, writeContact } from '../src/cli/pool/machines.mjs';
import { fingerprint, signRequest } from '../src/cli/pool/profile-wire.mjs';
import { JOB_FILES, initWorker, readPairing, readJobs as workerJobs } from '../src/cli/pool/worker-home.mjs';
import { EXISTING_WORKSPACE, UUID, newId, newJobId } from '../src/cli/pool/protocol.mjs';
import { makeBundle } from '../src/cli/pool/source.mjs';
import { readJob, storedJobs } from '../src/cli/pool/jobs.mjs';
import { removeAfterTests } from './helpers/fixture-home.mjs';

const workerMain = fileURLToPath(new URL('./fixtures/pool-profile-worker.mjs', import.meta.url));
async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-worker-process-')));
  removeAfterTests(base);
  const home = join(base, 'worker'), root = join(base, 'mac'), cwd = join(base, 'source'), briefFile = join(base, 'brief');
  mkdirSync(join(cwd, 'sub'), { recursive: true }); writeFileSync(join(cwd, 'sub', 'committed.txt'), 'at R');
  const env = { HOME: base, TMPDIR: base, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', PI_OFFLINE: '1' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '--template='); git('add', '.'); git('-c', 'user.email=worker@test.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const worker = await initWorker(home, { name: 'box' });
  const transport = createLink({ workerMain, env }), sent = [];
  const link = { async call(machine, header, source) {
    if (header.job) sent.push({ op: header.op, source: Boolean(source), job: header.job });
    return transport.call(machine, header, source);
  } };
  const paired = await pairMachine(root, { name: 'box', link: { kind: 'local', home }, code: worker.pairingCode }, { link });
  allowProject(root, 'box', cwd);
  const spec = { pin: 'box', expectedWorkerId: paired.workerId, expectedPairedAt: paired.pairedAt, expectedPairingId: paired.pairingId,
    expectedProject: cwd, briefFile, cwd, revision, model: 'openai/gpt-4.1', effort: 'off' };
  async function execute(brief, profile, options) {
    writeFileSync(briefFile, brief);
    const { job } = submitJob(root, { ...spec, id: newJobId(), profile }, options);
    for (let i = 0; i < 2; i++) {
      const result = await tickPool({ root, link, pollMs: 0, onEnd: () => assert.fail('Unexpected generic report delivery') });
      assert.equal(result.faults, undefined, JSON.stringify(result));
    }
    return readJob(root, job.id);
  }
  return { execute, root, home, cwd, paired, sent, git, link };
}

test('the selected worker process keeps real Pi history and uncommitted edits across turns on the original checkout', async t => {
  const f = await fixture(t), profile = { kind: 'durable-chat-v1', thread: newId(), turn: 1, relativeCwd: 'sub' };
  const nonce = `n${newId().replaceAll('-', '')}`;
  const first = await f.execute(`Please remember ${nonce}`, profile);
  assert.equal(first.state, 'finished', JSON.stringify(first.result ?? first.reason));
  assert.match(first.result.text, new RegExp(`Saved ${nonce} on worker pid`));
  assert.match(first.profileReceipt.sessionId, UUID); assert.equal(first.patch, null);
  writeFileSync(join(f.cwd, 'mac-only'), 'not committed or sent');
  const next = await f.execute('Recall my first answer and check the saved file.', { ...profile, turn: 2 });
  assert.equal(next.state, 'finished', JSON.stringify(next.result ?? next.reason));
  assert.match(next.result.text, new RegExp(`recalled ${nonce} and read it`));
  assert.equal(first.profileReceipt.sessionId, next.profileReceipt.sessionId);
  assert.notEqual(first.result.text.match(/pid (\d+)/)[1], next.result.text.match(/pid (\d+)/)[1]);
  assert.equal(next.profileReceipt.workerId, f.paired.workerId); assert.equal(next.executions, 1);
  assert.deepEqual(f.sent.map(({ op, source }) => [op, source]), [['accept-profile', true], ['accept-profile', false]]);
  assert.doesNotMatch(f.sent[1].job.brief, new RegExp(nonce));
  assert.equal(f.git('status', '--porcelain'), '?? mac-only');
  const prior = (await workerJobs(f.home))[first.id];
  const thread = join(f.home, 'threads', prior.coordinator, prior.pairingId, profile.thread);
  assert.equal(existsSync(join(thread, 'workspace', 'mac-only')), false);
  assert.equal(readFileSync(join(thread, 'workspace', 'sub', 'kept.txt'), 'utf8'), nonce);
  rmSync(join(thread, JOB_FILES.session));
  const missing = await f.execute('Try one more turn.', { ...profile, turn: 3 });
  assert.equal(missing.state, 'failed'); assert.equal(existsSync(join(thread, JOB_FILES.session)), false);
  const stale = await f.execute('Never restart a missing session.', { ...profile, turn: 2 });
  assert.equal(stale.state, 'refused');
});

for (const source of ['empty', 'project']) test(`a signed ${source} workspace chat creates and resumes only its named folder`, async t => {
  const { home, paired, link, cwd, git } = await fixture(t);
  const revision = source === 'project' ? git('rev-parse', 'HEAD') : null;
  const bundle = revision && await makeBundle({ top: cwd, revision });
  if (bundle) t.after(bundle.cleanup);
  const relativeCwd = revision ? 'sub' : '.';
  const { id, tokenHash } = readPairing(home).coordinator;
  const thread = newId(), name = 'My_Project-2';
  const base = { kind: 'workspace-chat-v1', thread, relativeCwd, workspaceName: name, source };
  async function turn(number, brief, changes = {}) {
    const job = { id: newJobId(), title: 'workspace', brief, tools: [], model: 'openai/gpt-4.1', effort: 'off', revision,
      projectId: 'f'.repeat(64), profile: { ...base, turn: number, ...changes } };
    const send = number === 1 && bundle;
    const header = signRequest(tokenHash, { op: 'accept-profile', coordinator: { id }, workerId: paired.workerId, job, fingerprint: fingerprint(job),
      ...(send ? { source: { bytes: bundle.bytes, sha256: bundle.sha256 } } : {}) });
    const result = await link.call(paired, header, send ? readFileSync(bundle.file) : null);
    return { reply: result.reply, job };
  }
  const first = await turn(1, 'Please remember amber');
  assert.equal(first.reply.ok, true, JSON.stringify(first.reply));
  const record = (await workerJobs(home))[first.job.id];
  assert.equal(record.state, 'finished', record.error);
  const folder = join(home, 'threads', id, record.pairingId, thread);
  const named = join(folder, 'workspace', name), working = join(named, relativeCwd);
  assert.equal(readFileSync(join(working, 'kept.txt'), 'utf8'), 'amber');
  assert.equal(existsSync(join(named, '.git')), Boolean(revision));
  if (revision) assert.equal(readFileSync(join(working, 'committed.txt'), 'utf8'), 'at R');
  const lines = readFileSync(join(folder, JOB_FILES.session), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(lines[0].cwd, working);
  assert.deepEqual(lines.flatMap(line => line.message?.toolsAdded?.map(tool => tool.name) ?? []).sort(), ['workspace_list', 'workspace_read', 'workspace_write']);
  assert.equal((await turn(2, 'different folder', { workspaceName: 'other' })).reply.code, 'wrong-turn');
  assert.equal((await turn(2, 'need tests', { kind: 'test-chat-v1' })).reply.code, 'unsupported-profile');
  const second = await turn(2, 'Recall the first answer.');
  assert.equal(second.reply.ok, true);
  const resumed = (await workerJobs(home))[second.job.id];
  assert.equal(resumed.state, 'finished', resumed.error);
  assert.equal(resumed.sessionId, record.sessionId);
  const moved = join(folder, 'relocated');
  renameSync(named, moved); symlinkSync(moved, named);
  const changed = await turn(3, 'Recall the first answer.');
  assert.equal((await workerJobs(home))[changed.job.id].state, 'failed');
  assert.equal(readFileSync(join(moved, relativeCwd, 'kept.txt'), 'utf8'), 'amber');
});

async function seededProject(t) {
  const { root, home, cwd, git, paired, link, sent } = await fixture(t);
  const hooks = {};
  const recording = { async call(machine, header, source) {
    if (header.op === 'profile-probe' && header.workspace) {
      assert.equal(source ?? null, null); assert.equal(header.job, undefined);
      const answer = await link.call(machine, header);
      await hooks.onProbe?.();
      return hooks.replaceReply?.(answer) ?? answer;
    }
    return link.call(machine, header, source);
  } };
  const revision = git('rev-parse', 'HEAD');
  const config = initialize(root, { cwd }), runtime = await HobkinRuntime.open(root, config, {});
  t.after(() => runtime.close());
  const chats = new Hobkins({ root, runtime, config: () => config, runner: {} });
  await chats.open();
  const engine = { kind: 'pi', model: 'openai/gpt-4.1', effort: 'off' };
  const args = { cwd, engine, machine: paired };
  const query = { machine: paired, project: cwd, revision, testing: false };
  const discover = (changes = {}, transport = recording) => availableWorkspace(root, { ...query, ...changes }, { link: transport });
  const tick = () => tickPool({ root, link: recording, pollMs: 0 });
  async function finish() {
    await chats.tick();
    const { sent } = await tick();
    assert.equal(sent.length, 1);
    assert.deepEqual((await tick()).ended, sent);
    await chats.tick();
    return (await workerJobs(home))[sent[0]];
  }
  assert.equal(await discover(), null, 'a grant alone is not a copy of this commit');
  const workspace = { name: 'Library', source: 'project', testing: false };
  await chats.startWorkspaceOnCompute({ ...args, text: 'Please remember oldprivateword', workspace });
  const original = await finish();
  const existing = await discover();
  assert.deepEqual(existing, { ...workspace, source: 'existing' });
  return { root, home, cwd, git, paired, link, sent, hooks, revision, chats, args, finish, discover, tick, original, existing };
}

test('reuse checks out only the paired project’s original commit, without another transfer or another chat’s state', async t => {
  const { original, existing, args, paired, home, chats, sent, finish } = await seededProject(t);
  const thread = record => join(home, 'threads', record.coordinator, record.pairingId, record.profile.thread);
  const folder = record => join(thread(record), JOB_FILES.workspace, existing.name);
  writeFileSync(join(folder(original), 'sub', 'committed.txt'), 'private edits');
  writeFileSync(join(folder(original), 'previous-chat.txt'), 'private');
  const { id } = await chats.startWorkspaceOnCompute({ ...args, text: 'Please remember newword', workspace: existing });
  const fresh = await finish();
  assert.equal(readFileSync(join(folder(fresh), 'sub', 'committed.txt'), 'utf8'), 'at R');
  assert.equal(existsSync(join(folder(fresh), 'previous-chat.txt')), false);
  assert.equal(readFileSync(join(folder(original), 'kept.txt'), 'utf8'), 'oldprivateword');
  assert.notEqual(fresh.sessionId, original.sessionId);
  assert.doesNotMatch(readFileSync(join(thread(fresh), JOB_FILES.session), 'utf8'), /oldprivateword/);
  await chats.sayOnCompute(id, { text: 'Recall my first answer.' }, paired);
  const follow = await finish();
  assert.equal(follow.sessionId, fresh.sessionId);
  assert.match((await chats.read(id)).turns.at(-1).reply, /recalled newword/);
  assert.deepEqual(sent.map(each => each.source), [true, false, false]);

});

test('discovery refuses unsupported, revoked and mismatched worker snapshots', async t => {
  const { root, home, hooks, paired, revision, discover, link } = await seededProject(t);
  let forbiddenCalls = 0;
  const forbidden = { call() { forbiddenCalls++; throw Error('Unexpected probe'); } };
  assert.equal(await discover({ testing: true }, forbidden), null, 'a file-only worker cannot run tests');
  const contact = readContact(root);
  writeContact(root, { box: { ...contact.box, facts: { ...contact.box.facts, capabilities: contact.box.facts.capabilities.filter(cap => cap !== EXISTING_WORKSPACE) } } });
  assert.equal(await discover({}, forbidden), null, 'an older worker must not even be probed for reuse');
  writeContact(root, contact);
  assert.equal(await discover({ revision: '1'.repeat(40) }, forbidden), null);
  hooks.replaceReply = answer => ({ ...answer, reply: { ...answer.reply, workspaceName: 'changed' } });
  assert.equal(await discover(), null, 'the project name is signed');
  const { id: coordinator, tokenHash } = readPairing(home).coordinator;
  const wrong = signRequest(tokenHash, { op: 'profile-probe', kind: 'workspace-chat-v1', coordinator: { id: coordinator }, workerId: paired.workerId,
    workspace: { projectId: '0'.repeat(64), revision } });
  assert.equal((await link.call(paired, wrong)).reply.ok, false, 'a matching commit does not cross project identities');
  revokeMachine(root, paired.name);
  assert.equal(await discover({}, forbidden), null);
  assert.equal(forbiddenCalls, 0);
});

test('a changed grant, HEAD or damaged seed refuses worker reuse before the brief leaves', async t => {
  const { root, home, cwd, git, paired, sent, hooks, revision, chats, args, discover, tick, original, existing } = await seededProject(t);
  async function refusedAfterProbe(change, reason) {
    await chats.startWorkspaceOnCompute({ ...args, text: 'Must not leave', workspace: existing });
    await chats.tick();
    const job = storedJobs(root).find(job => job.state === 'queued');
    hooks.onProbe = change;
    assert.deepEqual((await tick()).sent, []);
    assert.equal(readJob(root, job.id).state, 'refused'); assert.match(readJob(root, job.id).reason, reason);
    assert.equal(sent.length, 1, 'only the original, explicitly seeded turn reached the worker');
    hooks.onProbe = null;
    await chats.tick();
  }
  await refusedAfterProbe(() => git('-c', 'user.name=test', '-c', 'user.email=test@invalid', 'commit', '-qm', 'changed', '--allow-empty'), /project|commit/i);
  assert.equal(await discover(), null);
  git('checkout', '-q', '--detach', revision);
  await refusedAfterProbe(() => denyProject(root, paired.name, cwd), /allow|project/i);
  assert.equal(await discover(), null);
  allowProject(root, paired.name, cwd);
  // A damaged, deleted, or pre-upgrade seed must never be rebuilt from a private chat or the Mac.
  writeFileSync(join(home, 'jobs', original.id, JOB_FILES.source), 'not its original bundle');
  assert.equal(await discover(), null);
  await refusedAfterProbe(null, /snapshot/i);
});

test('an authorized leaf gets a distinct worker Pi session with a signed parent result and no child-launch tool', async t => {
  const f = await fixture(t);
  const job = await f.execute('Complete the delegated task.', { kind: 'owned-subagent-v1' }, { authorizeDispatch: () => true });
  assert.equal(job.state, 'finished', JSON.stringify(job));
  assert.equal(job.profileReceipt.workerId, f.paired.workerId); assert.equal(job.profileReceipt.fingerprint, job.fingerprint);
  assert.match(job.profileReceipt.sessionId, UUID); assert.match(job.result.text, /Leaf runner \d+ completed/);
  const transcript = readFileSync(join(f.home, 'jobs', job.id, JOB_FILES.session), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(transcript.flatMap(line => line.message?.toolsAdded?.map(tool => tool.name) ?? []).sort(), ['workspace_list', 'workspace_read', 'workspace_write']);
});
