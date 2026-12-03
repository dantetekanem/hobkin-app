import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertPacketDispatch } from '../src/cli/ludicrous/remote-packets.mjs';
import { packetWorkerSetup } from '../src/cli/ludicrous/packet-worker.mjs';
import { changeRun, readRun, runDirectory } from '../src/cli/ludicrous/run.mjs';
import { sha256 } from '../src/cli/pool/protocol.mjs';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { allowProject, listMachines, pairMachine } from '../src/cli/pool/machines.mjs';
import { tickPool } from '../src/cli/pool/coordinator.mjs';
import { initWorker, readConfig } from '../src/cli/pool/worker-home.mjs';
import { answerOp } from '../src/cli/pool/worker-ops.mjs';
import { runJob } from '../src/cli/pool/worker-runner.mjs';
import { patchFile, poolFolder, readJob, readJobs, writeJob } from '../src/cli/pool/jobs.mjs';
import { git, writeJson } from './helpers/work-fixture.mjs';
import { ludicrousHome, PLAN, roleOf, SPEC, write } from './helpers/ludicrous.mjs';

const workerMachine = { name: 'studio', workerId: '05950f7f-63f2-448a-a677-b51625f257ac' };
const packet = { id: 'foundation-1', paths: ['app.txt'], tier: 'high' };
const queue = '_specs/ludicrous/trails/foundation/queue.jsonl';
const caps = ['ludicrous-packet-v1'];
async function setup(t) {
  const h = ludicrousHome(t, { origin: false });
  await h.building(PLAN, { queues: { foundation: [packet] } });
  write(h.folder, '_specs/foundation/spec.md', SPEC);
  git(h.folder, 'add', '_specs'); git(h.folder, 'commit', '-qm', 'Area spec');
  const run = changeRun(h.root, readRun(h.root), { phase: 'plan-ready', approved: false });
  const directory = runDirectory(h.root, run.id);
  const pairedAt = new Date(h.clock.now).toISOString();
  const machine = { ...workerMachine, link: { kind: 'local', home: join(h.base, 'studio') }, projects: [h.folder], pairedAt, slots: 1, token: '1'.repeat(64), tools: [] };
  const machines = m => writeJson(join(poolFolder(h.root), 'machines.json'), { studio: m });
  const contact = capabilities => writeJson(join(poolFolder(h.root), 'contact.json'), { studio: { reachable: true, facts: { capabilities, tools: [] } } });
  machines(machine); contact(caps);
  const conductor = h.conductor();
  const { pairingId } = listMachines(h.root)[0];
  const displayed = { ...workerMachine, pairedAt, pairingId };
  const go = () => conductor.goOnCompute({ runId: run.id, answers: {}, workerMachine: displayed });
  return { ...h, conductor, run, machine, displayed, go, contact, machines, directory,
    packets: () => JSON.parse(readFileSync(join(directory, 'packets.json'), 'utf8')) };
}

test('Go approves one exact project, run, pairing and positive capability; planning is local', async t => {
  const h = await setup(t);
  await h.ticks(h.conductor);
  assert.deepEqual(readJobs(h.root), []);
  await assert.rejects(h.conductor.goOnCompute({ runId: 'another-run', workerMachine }));
  h.contact([]); await assert.rejects(h.go()); h.contact(caps);
  h.machines({ ...h.machine, projects: [] }); await assert.rejects(h.go());
  h.machines({ ...h.machine, workerId: '3af11c66-e919-4a23-9ec0-123456789abc' }); await assert.rejects(h.go());
  assert.equal(readRun(h.root).phase, 'plan-ready');
  assert.equal(readJobs(h.root).length, 0);
  h.machines(h.machine); await h.go(); await h.ticks(h.conductor, 4);
  assert.deepEqual(h.pis.started.map(roleOf), ['leader']);
  const [job] = readJobs(h.root);
  assert.equal(job.pin, 'studio'); assert.equal(job.expectedWorkerId, workerMachine.workerId);
  assert.equal(job.revision, git(h.folder, 'rev-parse', 'HEAD')); assert.equal(job.model, 'fixture/high');
  assert.equal(job.profile.kind, 'ludicrous-packet-v1'); assert.equal(job.profile.attempt, job.id);
  assert.doesNotThrow(() => assertPacketDispatch(h.root, job));
  assert.deepEqual(packetWorkerSetup({ workspace: h.folder, job }).writable, ['app.txt', `_specs/ludicrous/trails/foundation/${packet.id}.md`]);
  const view = h.conductor.view().run;
  assert.equal(view.workerMachine.name, 'studio'); assert.equal(view.packetWorkers.queued, 1); assert.equal(view.running, 1);
  // The same machine name and ID at a later pairing is not the one Go granted.
  h.machines({ ...h.machine, pairedAt: new Date(h.clock.now).toISOString() });
  assert.throws(() => assertPacketDispatch(h.root, job));
  h.machines(h.machine);
  writeFileSync(join(h.folder, queue), `${JSON.stringify({ ...packet, cancelled: true })}\n`, { flag: 'a' });
  assert.throws(() => assertPacketDispatch(h.root, job));
});

test('a leader-owned path cannot become a packet by using a different literal spelling', async t => {
  const h = await setup(t);
  const plan = { ...PLAN, areas: PLAN.areas.map(area => area.id === 'foundation' ? { ...area, leaderPaths: ['./app.txt'] } : area) };
  write(h.folder, '_specs/ludicrous/plan.json', JSON.stringify(plan));
  git(h.folder, 'add', '_specs/ludicrous/plan.json'); git(h.folder, 'commit', '-qm', 'Reserve app for the leader');
  await h.go(); await h.ticks(h.conductor, 3);
  assert.deepEqual(readJobs(h.root), []);
  assert.match(readRun(h.root).lines.at(-1), /reserved for a local leader/);
});

test('a second plan within the same minute cannot reuse a stale Go or a different project with the same slug', async t => {
  const h = await setup(t);
  changeRun(h.root, h.run, { phase: 'done' });
  const next = await h.plan();
  assert.notEqual(next.id, h.run.id);
  await assert.rejects(h.go());
  const other = await setup(t);
  changeRun(h.root, next, { phase: 'plan-ready', planned: true, folder: other.folder, branch: other.run.branch });
  h.machines({ ...h.machine, projects: [h.folder, other.folder] });
  await assert.rejects(h.conductor.goOnCompute({ runId: next.id, workerMachine: h.displayed }), /registered project/);
  assert.equal(readJobs(h.root).length, 0);
});

test('an unknown outcome never releases a replacement; a provider usage limit pauses instead of burning a try', async t => {
  for (const outcome of ['interrupted', 'failed']) {
    const h = await setup(t);
    await h.go(); await h.ticks(h.conductor, 3);
    const [job] = readJobs(h.root);
    writeJob(h.root, { ...job, state: outcome, reason: outcome === 'interrupted' ? 'The worker lost this job; its outcome is unknown.' : 'Worker usage limit; try again in ~20 min.' });
    await h.ticks(h.conductor, 3);
    assert.equal(readJobs(h.root).length, 1);
    if (outcome === 'interrupted') {
      await h.conductor.stop(); await h.ticks(h.conductor, 2);
      assert.equal(h.conductor.view().run.packetWorkers.unknown, 1);
      assert.equal(readRun(h.root).phase, 'compiling');
    } else {
      assert.equal(readRun(h.root).phase, 'waiting');
      assert.equal(h.packets()[packet.id].tries, 0);
    }
  }
});

test('a restart reuses the reserved attempt, even if the job was never written; no worker runs locally', async t => {
  const h = await setup(t);
  await h.go(); await h.ticks(h.conductor, 3);
  const [first] = readJobs(h.root);
  rmSync(join(poolFolder(h.root), 'jobs', `${first.id}.json`));
  const ledger = h.packets(); delete ledger[packet.id].published;
  writeJson(join(h.directory, 'packets.json'), ledger);
  const restarted = ludicrousConductor(h);
  await restarted.open(); await h.ticks(restarted, 3);
  assert.deepEqual(readJobs(h.root).map(job => job.id), [first.id]);
  assert.deepEqual(readJob(h.root, first.id).profile, first.profile);
  assert.ok(h.pis.started.every(agent => roleOf(agent) === 'leader'));
});

function ludicrousConductor(h) {
  // The helper's constructor is configured with stand-in Mac agents and no process sweep.
  return new h.conductor.constructor({ root: h.root, config: h.conductor.config, now: h.conductor.now,
    measure: h.conductor.measure, start: h.pis.start, kill: h.pis.kill, awake: () => () => {}, left: async () => [], sweepRun: async () => 0 });
}

test('Stop invalidates before cancelling, waits across lost contact, preserves an unfinished patch for an explicit resume', async t => {
  const h = await setup(t);
  await h.go(); await h.ticks(h.conductor, 3);
  const [job] = readJobs(h.root);
  writeJob(h.root, { ...job, state: 'running', workerId: workerMachine.workerId, machine: 'studio', contact: { lost: true } });
  write(h.folder, 'other.txt', 'unrelated local edit\n');
  const committedQueue = readFileSync(join(h.folder, queue), 'utf8');
  writeFileSync(join(h.folder, queue), '\n', { flag: 'a' });
  await h.conductor.stop(); await h.ticks(h.conductor, 2);
  assert.throws(() => assertPacketDispatch(h.root, job));
  assert.equal(readJob(h.root, job.id).cancel.state, 'pending');
  assert.equal(readRun(h.root).phase, 'compiling'); assert.ok(h.pis.started.every(agent => roleOf(agent) === 'leader'));
  const file = patchFile(h.root, job.id);
  const diff = 'diff --git a/app.txt b/app.txt\n--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n-one\n+unfinished\n';
  writeFileSync(file, diff);
  writeJob(h.root, { ...job, machine: 'studio', workerId: workerMachine.workerId, state: 'cancelled', result: { outcome: 'cancelled' },
    profileReceipt: { workerId: workerMachine.workerId, fingerprint: job.fingerprint, sessionId: job.id },
    cancel: { state: 'confirmed' }, patch: { file, sha256: sha256(diff), bytes: Buffer.byteLength(diff), base: job.revision } });
  await h.ticks(h.conductor);
  const recovery = h.packets()[packet.id].patch;
  assert.equal(readFileSync(join(h.folder, queue), 'utf8'), committedQueue, 'only the local leader’s unfinished edits were cleaned');
  assert.match(readFileSync(join(h.directory, 'unfinished', 'rest.patch'), 'utf8'), /queue.jsonl/);
  const saved = readFileSync(recovery, 'utf8');
  assert.match(saved, /\+unfinished/);
  assert.equal(readFileSync(join(h.folder, 'app.txt'), 'utf8'), 'one\n');
  assert.equal(readFileSync(join(h.folder, 'other.txt'), 'utf8'), 'unrelated local edit\n');
  await h.ticks(h.conductor);
  assert.equal(h.pis.started.some(each => roleOf(each) === 'compile'), false, 'no checks run against unrelated uncommitted files');
  // A fresh explicit Go addresses that packet and transmits contents, not a Mac path.
  changeRun(h.root, readRun(h.root), { phase: 'stopped' });
  await h.go(); await h.ticks(h.conductor, 4);
  const next = readJobs(h.root).find(each => each.id !== job.id);
  assert.notEqual(next.profile.grantId, job.profile.grantId);
  assert.ok(readFileSync(next.briefFile, 'utf8').includes(saved));
  assert.ok(!readFileSync(next.briefFile, 'utf8').includes(h.root));
});

test('the selected worker actually runs the packet Pi, returns its scoped proposal, and the Mac lands it once', async t => {
  const h = await setup(t);
  const workerHome = join(h.base, 'remote');
  const init = await initWorker(workerHome, { name: 'remote', tools: ['git'] });
  const calls = [];
  const link = { async call(machine, header, source) {
    calls.push({ machine: machine.name, op: header.op });
    const config = readConfig(workerHome);
    const reply = await answerOp(header, source, { home: workerHome, config, uid: 1000, env: { PATH: '' },
      launchRunner: () => process.pid, checkModel: async () => true });
    return { ok: true, reply: { ...reply, worker: { id: config.workerId, name: config.name } } };
  } };
  const { name, workerId, pairedAt, pairingId } = await pairMachine(h.root, { name: 'remote', link: { kind: 'local', home: workerHome }, code: init.pairingCode }, { link });
  allowProject(h.root, name, h.folder);
  const config = h.conductor.config;
  h.conductor.config = { ...config, tiers: { ...config.tiers, high: { model: 'openai/gpt-4.1', effort: 'off' } } };
  await h.conductor.goOnCompute({ runId: h.run.id, workerMachine: { name, workerId, pairedAt, pairingId } });
  await h.ticks(h.conductor, 3);
  const [job] = readJobs(h.root);
  const tickWorker = () => tickPool({ root: h.root, link, pollMs: 0, onEnd: () => { throw Error('A packet is not a session report.'); } });
  await tickWorker();
  assert.equal(readJob(h.root, job.id).state, 'accepted');
  const trail = `_specs/ludicrous/trails/foundation/${packet.id}.md`;
  const evidence = `# ${packet.id} Change harbor\n\nPacket-Attempt: ${job.id}\n\n## Did\nUpdated app.txt.\n\n## Tests\nAsk the area leader to check its new text.\n`;
  // Actual Pi tool calls, checkout, and signed result. Only provider output is replaced: no account or network.
  const runtime = await ModelRuntime.create({ authPath: join(h.base, 'fixture-auth.json'), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  await runtime.setRuntimeApiKey('openai', 'fixture-only');
  let turns = 0;
  const contexts = [];
  runtime.streamSimple = (model, context) => {
    contexts.push(JSON.stringify(context));
    const content = turns++ === 0 ? [['app.txt', 'remote change\n'], [trail, evidence]].map(([path, content], n) => ({ type: 'toolCall', name: 'workspace_write', id: `fixture-${n}`, arguments: { path, content } }))
      : [{ type: 'text', text: 'Packet proposed.' }];
    const stopReason = turns === 1 ? 'toolUse' : 'stop';
    const message = { role: 'assistant', content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
      usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'done', reason: stopReason, message }); stream.end(); return stream;
  };
  await runJob(workerHome, job.id, { modelRuntime: runtime });
  await tickWorker();
  const result = readJob(h.root, job.id);
  assert.equal(result.state, 'finished', result.reason ?? result.result?.error);
  // A short probe that completed between ticks releases the subscription gate; no fictitious two-minute runtime is needed.
  changeRun(h.root, readRun(h.root), { probing: true, probe: { id: job.id, at: new Date(h.clock.now).toISOString() } });
  assert.equal(result.executions, 1); assert.equal(turns, 2);
  assert.match(contexts[0], /Propose the packet/i);
  assert.match(contexts[0], /workspace_write/);
  assert.doesNotMatch(contexts[0], /"name":"(?:bash|spawn_agent|hobkin_run)"/);
  assert.equal(readFileSync(join(h.folder, 'app.txt'), 'utf8'), 'one\n', 'the pool itself only stores the patch');
  await h.ticks(h.conductor, 2);
  assert.equal(h.packets()[packet.id].state, 'done', JSON.stringify(h.packets()[packet.id]));
  assert.equal(readRun(h.root).probing, false);
  const head = git(h.folder, 'rev-parse', 'HEAD');
  assert.equal(git(h.folder, 'rev-parse', `${head}^`), job.revision);
  assert.equal(readFileSync(join(h.folder, 'app.txt'), 'utf8'), 'remote change\n');
  assert.equal(readFileSync(join(h.folder, trail), 'utf8'), evidence);
  assert.equal(git(h.folder, 'status', '--porcelain'), '');
  assert.equal(result.patch.sha256, sha256(readFileSync(result.patch.file)));
  assert.deepEqual(calls.filter(each => each.op === 'accept-profile'), [{ machine: name, op: 'accept-profile' }]);
  assert.deepEqual(h.pis.started.map(roleOf), ['leader']);
});
