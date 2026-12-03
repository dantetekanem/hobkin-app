import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { newId, newJobId, checkRequest } from '../src/cli/pool/protocol.mjs';
import { submitJob, tickPool, requestCancel, refreshMachines } from '../src/cli/pool/coordinator.mjs';
import { readJob } from '../src/cli/pool/jobs.mjs';
import { allowProject, denyProject, pairMachine, poolMachines, removeMachine, setSlots } from '../src/cli/pool/machines.mjs';
import { projectOf } from '../src/cli/pool/source.mjs';
import { initWorker, readConfig, readPairing, withJobStore } from '../src/cli/pool/worker-home.mjs';
import { runWorkerCommand } from '../src/cli/pool/worker-command.mjs';
import { answerOp } from '../src/cli/pool/worker-ops.mjs';

async function fixture(t, custom = false) {
  const base = mkdtempSync(join(tmpdir(), 'hobkin-roles-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'worker'), root = join(base, 'mac'), cwd = join(base, 'project');
  mkdirSync(cwd);
  const briefFile = join(base, 'private-title.md');
  writeFileSync(briefFile, 'Words typed for this worker');
  const init = await initWorker(home, { name: 'paired', ...(custom ? { agent: ['custom'] } : {}) });
  const calls = [], hooks = {};
  const link = { async call(machine, header, source) {
    calls.push({ header, source });
    if (hooks.drop === header.op) { delete hooks.drop; return { ok: false, unreachable: true, message: 'did not arrive' }; }
    const config = readConfig(home);
    assert.equal(checkRequest(header), null);
    const reply = await answerOp(header, source, { home, config, uid: 1000, env: { PATH: '' },
      // The worker accepts without starting a model process; its job record and its slot are real.
      launchRunner: () => process.pid, checkModel: async () => true });
    await hooks[header.op]?.(header, reply);
    if (hooks.lose === header.op) { delete hooks.lose; return { ok: false, unreachable: true, message: 'reply lost' }; }
    return { ok: true, reply: { ...reply, worker: { id: config.workerId, name: config.name } } };
  } };
  const paired = await pairMachine(root, { name: 'paired', link: { kind: 'local', home }, code: init.pairingCode }, { link });
  const grant = () => allowProject(root, 'paired', projectOf(cwd).key);
  grant();
  const spec = { id: newJobId(), pin: 'paired', expectedWorkerId: init.config.workerId, expectedPairedAt: paired.pairedAt,
    expectedProject: projectOf(cwd).key, expectedPairingId: paired.pairingId,
    profile: { kind: 'durable-chat-v1', turn: 1, thread: newId(), relativeCwd: '.' }, model: 'openai/gpt-4.1', effort: 'off',
    cwd, briefFile, caller: { kind: 'chat', private: 'MAC_ONLY' } };
  const tick = () => tickPool({ root, link, pollMs: 0, onEnd: () => { throw Error('profile job reached generic session delivery'); } });
  return { home, root, spec, hooks, calls, grant, tick, link, submit: (more, options) => submitJob(root, { ...spec, ...more }, options).job };
}

test('repeat admission binds the brief, destination, role and private caller to the same id without rewriting its state', async t => {
  const f = await fixture(t);
  const first = f.submit();
  assert.equal(first.id, f.spec.id);
  assert.equal(f.submit().id, first.id);
  for (const changes of [{ caller: {} }, { expectedWorkerId: newId() }, { profile: { ...f.spec.profile, turn: 2 } }]) {
    assert.throws(() => f.submit(changes), /changed|match|different|identity/i);
  }
  writeFileSync(f.spec.briefFile, 'replacement');
  assert.throws(() => f.submit(), /changed|match|different/i);
  await f.tick();
  assert.equal(readJob(f.root, first.id).state, 'failed');
  assert.equal(f.calls.some(x => x.header.job), false);
});

test('a protected job requires the exact project and pairing generation chosen at launch', async t => {
  const f = await fixture(t);
  for (const changes of [{ expectedPairingId: undefined }, { expectedPairingId: null }, { expectedProject: undefined }, { expectedProject: '/other' }]) {
    assert.throws(() => f.submit(changes), /project|pairing/i);
  }
  assert.equal(f.calls.some(call => call.header.job), false);
});

test('a worker with an arbitrary agent receives no protected job or brief', async t => {
  const f = await fixture(t, true);
  assert.deepEqual(poolMachines(f.root).paired.contact.facts.capabilities, []);
  assert.equal(f.submit().state, 'refused');
  await f.tick();
  assert.equal(f.calls.some(x => x.header.job || x.source), false);
});

test('an already-paired custom Pi command can opt into the separate SDK profile and back out without changing its ordinary agent or pairing', async t => {
  const f = await fixture(t, true), agent = { command: ['/opt/example/bin/pi', '--print'], model: f.spec.model };
  await initWorker(f.home, { agent: agent.command, model: agent.model });
  const pairing = readPairing(f.home), refresh = () => refreshMachines(f.root, { link: f.link });
  const configure = async mode => {
    const sink = { write() {} };
    assert.equal(await runWorkerCommand(['init', '--home', f.home, '--profiles', mode], { output: sink, errors: sink, uid: 1000 }), 0);
    assert.deepEqual(readConfig(f.home).agent, agent); assert.deepEqual(readPairing(f.home), pairing);
    assert.equal(readConfig(f.home).workerId, f.spec.expectedWorkerId);
    await refresh();
  };
  await refresh();
  assert.deepEqual(poolMachines(f.root).paired.contact.facts.capabilities, []);
  await configure('sdk');
  assert.ok(poolMachines(f.root).paired.contact.facts.capabilities.includes(f.spec.profile.kind));
  const mismatch = f.submit({ model: 'different/model' }); await f.tick();
  assert.equal(readJob(f.root, mismatch.id).state, 'refused'); assert.equal(f.calls.some(call => call.header.job), false);
  const allowed = f.submit({ id: newJobId() }); await f.tick(); assert.equal(readJob(f.root, allowed.id).state, 'accepted');
  await configure('off');
  assert.equal(f.submit({ id: newJobId() }).state, 'refused');
  assert.equal(f.calls.filter(call => call.header.job).length, 1);
});

test('a changed grant after the model probe prevents the bundled source and words from leaving', async t => {
  const f = await fixture(t), { cwd } = f.spec;
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q', '--template='); git('-c', 'user.email=a@test.invalid', '-c', 'user.name=test', 'commit', '-q', '--allow-empty', '-m', 'base');
  const job = f.submit({ revision: git('rev-parse', 'HEAD') });
  f.hooks['profile-probe'] = () => denyProject(f.root, 'paired', projectOf(cwd).key);
  await f.tick();
  assert.equal(readJob(f.root, job.id).state, 'refused');
  assert.equal(f.calls.some(x => x.header.job || x.source), false);
});

test('a never-arrived protected accept is not sent again to a worker that lost the capability', async t => {
  const f = await fixture(t), first = f.submit();
  f.hooks.drop = 'accept-profile';
  await f.tick();
  assert.equal(readJob(f.root, first.id).state, 'sending');
  await initWorker(f.home, { agent: ['unvetted'] });
  await f.tick();
  assert.equal(readJob(f.root, first.id).state, 'refused');
  assert.equal(f.calls.filter(x => x.header.job).length, 1);
});

test('a queued grant does not survive removal and re-pair even with the same worker UUID and timestamp', async t => {
  const f = await fixture(t), before = f.submit();
  await removeMachine(f.root, 'paired', { link: f.link });
  const renewed = await initWorker(f.home, { newCode: true });
  const now = Date.parse(f.spec.expectedPairedAt);
  const rebound = await pairMachine(f.root, { name: 'paired', link: { kind: 'local', home: f.home }, code: renewed.pairingCode }, { link: f.link, now });
  assert.equal(rebound.workerId, f.spec.expectedWorkerId);
  assert.notEqual(rebound.pairingId, before.pairingId);
  f.grant(); await f.tick();
  assert.equal(readJob(f.root, before.id).state, 'refused');
  assert.equal(f.calls.some(call => call.header.job), false);
});

test('losing a worker receipt after an unacknowledged accept does not replay into the existing job workspace', async t => {
  const f = await fixture(t), job = f.submit();
  f.hooks.lose = 'accept-profile'; await f.tick();
  await withJobStore(f.home, store => store.change(doc => { delete doc.jobs[job.id]; }));
  await f.tick();
  assert.equal(f.calls.filter(call => call.header.job).length, 1);
  assert.equal(readJob(f.root, job.id).contact.lost, true);
});

test('a conversation cannot overlap, skip a turn or accept a second job for the same turn even with a spare slot', async t => {
  const f = await fixture(t);
  await initWorker(f.home, { slots: 2 }); setSlots(f.root, 'paired', 2);
  const first = f.submit(); await f.tick();
  for (const turn of [1, 2, 3]) {
    const other = f.submit({ id: newJobId(), profile: { ...f.spec.profile, turn } });
    await f.tick();
    assert.equal(readJob(f.root, other.id).state, 'refused');
  }
  assert.equal(readJob(f.root, first.id).state, 'accepted');
});

test('a caller cannot append unapproved role data to a signed wire operation', async t => {
  const f = await fixture(t); f.submit(); await f.tick();
  const { header } = f.calls.find(call => call.header.op === 'accept-profile');
  assert.equal(checkRequest({ ...header, environment: {} })?.code, 'bad-request');
  assert.equal(checkRequest({ ...header, job: { ...header.job, localHome: '/private' } })?.code, 'bad-request');
  assert.equal(checkRequest({ ...header, job: { ...header.job, profile: { ...header.job.profile, childGrant: true } } })?.code, 'bad-request');
});

test('lost protected accept reconciles the signed receipt without another execution or a generic fallback', async t => {
  const f = await fixture(t);
  const job = f.submit();
  f.hooks.lose = 'accept-profile';
  await f.tick(); await f.tick();
  assert.equal(readJob(f.root, job.id).state, 'accepted');
  assert.equal(f.submit().state, 'accepted');
  const sent = f.calls.filter(x => x.header.job);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].header.op, 'accept-profile');
  assert.equal(sent[0].header.job.brief, 'Words typed for this worker');
  assert.doesNotMatch(JSON.stringify(sent[0].header), /MAC_ONLY|private-title|\.md|\/Users\/|\/project"/);
  f.hooks['status-profile'] = (_, reply) => { reply.job.state = 'running'; };
  await f.tick();
  assert.equal(readJob(f.root, job.id).state, 'accepted');
  assert.equal(readJob(f.root, job.id).contact.lost, true);
});

test('child requires the active owner and checks a cancel again after its asynchronous final-send guard', async t => {
  const f = await fixture(t);
  const child = { profile: { kind: 'owned-subagent-v1' } };
  const job = f.submit(child);
  await f.tick();
  assert.equal(readJob(f.root, job.id).state, 'queued');
  f.submit(child, { authorizeDispatch: async () => { requestCancel(f.root, job.id); return true; } });
  await f.tick();
  assert.equal(readJob(f.root, job.id).state, 'cancelled');
  assert.equal(f.calls.some(x => x.header.job), false);
});
