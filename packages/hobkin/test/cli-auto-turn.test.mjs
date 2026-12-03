import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { poolFolder, readJobs, writePrivate } from '../src/cli/pool/jobs.mjs';
import { poolMachines } from '../src/cli/pool/machines.mjs';
import { fingerprint } from '../src/cli/pool/profile-wire.mjs';
import { removeAfterTests } from './helpers/fixture-home.mjs';

async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-auto-turn-')));
  removeAfterTests(base);
  const root = join(base, 'data'), cwd = join(base, 'repo');
  mkdirSync(cwd);
  const config = initialize(root, { cwd });
  config.tiers = { fast: { model: 'fixture/fast', effort: 'low' }, mid: { model: 'fixture/work', effort: 'medium' } };
  const save = () => atomicJson(join(root, 'config.json'), config);
  save();
  const calls = [];
  let runtime;
  const open = async () => {
    await runtime?.close();
    runtime = await HobkinRuntime.open(root, config, {});
    const runner = {
      inboxes: new Map(),
      startTracked: (request, effect) => ({ work: runtime.dispatch(request, effect) }),
      runHarness(request) {
        const session = SessionManager.open(request.sessionFile, join(root, 'hobkins'), request.cwd);
        calls.push({ request, history: session.buildSessionContext().messages });
        session.appendMessage({ role: 'user', content: request.prompt, timestamp: Date.now() });
        session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Done' }], timestamp: Date.now() });
        return { status: 'completed', text: 'Done' };
      },
    };
    const h = new Hobkins({ root, runtime, config: () => config, runner });
    await h.open();
    return h;
  };
  t.after(() => runtime?.close());
  const args = { requestId: randomUUID(), text: '  The original words.\nExactly.', allowExternal: false, cwd, engine: { kind: 'tier', tier: 'mid' } };
  return { root, args, calls, config, save, open, h: await open() };
}

const wordsOf = messages => messages.map(({ role, content }) => [role, typeof content === 'string' ? content : content[0].text]);

test('a direct answer commits one completed chat with model-visible history, even after close and a lost reply', async t => {
  const f = await fixture(t);
  const args = { ...f.args, engine: { kind: 'tier', tier: 'fast' }, answer: 'The Fast answer.' };
  assert.equal(await f.h.findAutoTurn(args), null);
  const [receipt, retry] = await Promise.all([f.h.startAutoTurn(args), f.h.startAutoTurn(args)]);
  assert.deepEqual(retry, receipt);
  assert.equal(receipt.run, `hobkin:${receipt.id}:1`);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(readJobs(f.root), []);
  const { hobkin, turns } = await f.h.read(receipt.id);
  assert.equal(hobkin.state, 'waiting');
  assert.deepEqual(turns.map(({ run, asked, reply, status }) => ({ run, asked, reply, status })),
    [{ run: receipt.run, asked: args.text, reply: args.answer, status: 'completed' }]);
  await f.h.end(receipt.id);
  const h = await f.open();
  assert.deepEqual(await h.findAutoTurn(args), receipt);
  assert.deepEqual(await h.startAutoTurn(args), receipt);
  assert.equal((await h.runtime.state()).hobkins[receipt.id].state, 'ended');
  for (const changed of [{ text: args.text.trim() }, { allowExternal: true }]) {
    await assert.rejects(h.findAutoTurn({ ...args, ...changed }), /request|original/i);
    await assert.rejects(h.startAutoTurn({ ...args, ...changed }), /request|original/i);
  }
  await assert.rejects(h.startAutoTurn({ ...args, answer: 'A different reply' }), /request|original/i);
  await h.reopen(receipt.id);
  await h.say(receipt.id, { text: 'Explain your answer.' });
  await h.idle();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(wordsOf(f.calls[0].history), [['user', args.text], ['assistant', args.answer]]);
  assert.equal(f.calls[0].request.prompt, 'Explain your answer.');
  assert.equal((await h.read(receipt.id)).turns.length, 2);
});

test('an interrupted Fast transcript write recovers from its completed receipt without another answer', async t => {
  const f = await fixture(t);
  const args = { ...f.args, engine: { kind: 'tier', tier: 'fast' }, answer: 'One answer.' };
  const folder = join(f.root, 'hobkins');
  writeFileSync(folder, 'fixture blocks the session write');
  await assert.rejects(f.h.startAutoTurn(args), /EEXIST|ENOTDIR/);
  const first = await f.h.findAutoTurn(args);
  unlinkSync(folder);
  const h = await f.open();
  assert.deepEqual(await h.startAutoTurn(args), first);
  const session = SessionManager.open(join(folder, `${first.id}.jsonl`), folder, f.args.cwd);
  assert.deepEqual(wordsOf(session.buildSessionContext().messages), [['user', args.text], ['assistant', args.answer]]);
  assert.deepEqual(f.calls, []);
});

test('simultaneous local handoffs claim one route and one local turn; retry cannot change destination or tier', async t => {
  const { h, args, calls, open } = await fixture(t);
  const submitted = { ...args };
  const starts = [h.startAutoTurn(submitted), ...Array.from({ length: 4 }, () => h.startAutoTurn(args))];
  submitted.cwd = h.root; // The submitted selection is a snapshot, not a reference to mutable host state.
  const copies = await Promise.all(starts);
  assert.deepEqual(copies, Array(5).fill(copies[0]));
  await h.idle();
  assert.deepEqual(calls.map(({ request }) => [request.prompt, request.model, request.cwd]), [[args.text, 'fixture/work', args.cwd]]);
  assert.deepEqual(Object.keys((await h.runtime.state()).runs), [copies[0].run]);
  await assert.rejects(h.startAutoTurn({ ...args, engine: { kind: 'tier', tier: 'high' } }), /request|original/i);
  await assert.rejects(h.startAutoTurn({ ...args, cwd: h.root }), /request|original/i);
  const reopened = await open();
  assert.deepEqual(await reopened.startAutoTurn(args), copies[0]);
  assert.equal(calls.length, 1);
});

test('a restart between local receipt and runner admission starts only the original bound job', async t => {
  const f = await fixture(t);
  // A stopped owner never reached runtime.dispatch, the only place allowed to run the harness.
  f.h.runner.startTracked = () => ({ work: new Promise(() => {}) });
  const first = await f.h.startAutoTurn(f.args);
  assert.deepEqual(f.calls, []);
  f.config.tiers.mid.model = 'fixture/changed';
  f.save();
  const h = await f.open();
  assert.deepEqual(await h.startAutoTurn(f.args), first);
  await h.idle();
  assert.deepEqual(f.calls.map(({ request }) => [request.prompt, request.model]), [[f.args.text, 'fixture/work']]);
  assert.deepEqual((await h.read(first.id)).turns.map(({ run, status }) => [run, status]), [[first.run, 'completed']]);
});

test('local admission before a crash is a one-way boundary, even without a completion receipt', async t => {
  const f = await fixture(t);
  const admitted = Promise.withResolvers();
  f.h.runner.startTracked = request => ({ work: f.h.runtime.admit(request).then(() => {
    admitted.resolve();
    return new Promise(() => {});
  }) });
  const first = await f.h.startAutoTurn(f.args);
  await admitted.promise;
  const h = await f.open();
  assert.deepEqual(await h.startAutoTurn(f.args), first);
  assert.deepEqual((await h.read(first.id)).turns.map(({ run, status }) => [run, status]), [[first.run, 'interrupted']]);
  assert.deepEqual(f.calls, []);
});

test('a worker handoff binds consent, displayed commit and endpoint before it can admit one protected job', async t => {
  const f = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: f.args.cwd, encoding: 'utf8' });
  git('init', '-q'); writeFileSync(join(f.args.cwd, 'readme'), 'fixture'); git('add', 'readme');
  git('-c', 'user.name=fixture', '-c', 'user.email=test@invalid', 'commit', '-qm', 'fixture');
  const revision = git('rev-parse', 'HEAD').trim();
  const machine = { name: 'one', workerId: randomUUID(), pairedAt: '2026-01-01T00:00:00Z', link: { kind: 'local', home: join(f.root, 'fixture-worker') },
    token: 'ab'.repeat(32), projects: [f.args.cwd], slots: 1 };
  const pair = changes => writePrivate(join(poolFolder(f.root), 'machines.json'), JSON.stringify({ one: { ...machine, ...changes } }));
  pair();
  writePrivate(join(poolFolder(f.root), 'contact.json'), JSON.stringify({ one: { reachable: true, facts: { capabilities: ['test-chat-v1'] } } }));
  const target = { name: machine.name, workerId: machine.workerId, pairedAt: machine.pairedAt,
    pairingId: poolMachines(f.root).one.pairingId, endpointId: fingerprint(machine.link) };
  const args = { ...f.args, allowExternal: true, machine: target, workspace: { source: 'project', name: 'tests', testing: true }, expectedRevision: revision };
  for (const change of [{ allowExternal: false }, { expectedRevision: undefined }, { expectedRevision: 'a'.repeat(40) },
    { machine: { ...target, endpointId: 'b'.repeat(64) } }, { workspace: undefined }, { subagentMachine: target }]) {
    await assert.rejects(f.h.startAutoTurn({ ...args, ...change }));
  }
  pair({ revokedAt: Date.now() });
  await assert.rejects(f.h.startAutoTurn(args), /revok|pair/i);
  assert.equal(await f.h.findAutoTurn(args), null);
  assert.deepEqual(readJobs(f.root), []);
  pair();
  const [receipt, retry] = await Promise.all([f.h.startAutoTurn(args), f.h.startAutoTurn(args)]);
  assert.deepEqual(retry, receipt);
  await f.h.tick();
  const [job] = readJobs(f.root);
  assert.deepEqual([job.revision, job.pin, job.profile.source, readFileSync(job.briefFile, 'utf8')], [revision, 'one', 'project', args.text]);
  assert.ok((await f.h.runtime.state()).runs[receipt.run].workspaceGrant);
  await assert.rejects(f.h.startAutoTurn({ ...args, machine: undefined, workspace: undefined, expectedRevision: undefined }), /request|original/i);
  const h = await f.open();
  pair({ projects: [] });
  assert.deepEqual(await h.startAutoTurn(args), receipt, 'replaying a receipt grants nothing, even after revocation');
  await h.stopOnCompute(receipt.id, receipt.run);
  assert.equal(readJobs(f.root).length, 1);
  assert.deepEqual(f.calls, []);
  assert.equal(existsSync(join(f.root, 'hobkins', `${receipt.id}.jsonl`)), false);
});
