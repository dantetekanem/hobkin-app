import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createOwnedLifecycle } from '../src/cli/owned-agent-lifecycle.mjs';
import { HobkinApplication } from '../src/cli/application.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { coordinatorIdentity } from '../src/cli/pool/machines.mjs';
import { ownedParentExtension } from '../src/cli/owned-agent-parent-extension.mjs';
import { createExternalChildAdapter, currentChildGrant, externalChildrenForTurn } from '../src/cli/owned-agent-external.mjs';

const parentId = 'hobkin:deadbeef:1', harnessId = randomUUID();
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'child-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const grant = { name: 'worker', workerId: randomUUID(), pairedAt: new Date().toISOString(), pairingId: 'd'.repeat(64), project: root, revision: 'a'.repeat(40), relativeCwd: '.' };
  const run = { id: parentId, harnessId, status: 'running', subagentCompute: grant, hobkin: { id: 'deadbeef', turn: 1 } };
  const parent = { id: 'deadbeef', run: parentId, state: 'working', cwd: root, compute: { subagentMachine: grant, project: root, revision: grant.revision, relativeCwd: '.' } };
  const document = { runs: { [parentId]: run }, hobkins: { deadbeef: parent } };
  const binding = { cwd: root, model: 'test/model', effort: 'medium', prompt: 'private memory', env: { SECRET: 'private' } };
  const authorize = () => currentChildGrant(document, parentId, harnessId, binding.cwd, grant);
  let job, guard, sent, brief, cancels = 0;
  const external = createExternalChildAdapter({ root, runId: parentId, grant, authorize, ...binding }, {
    submit(_root, spec, options) {
      guard = options.authorizeDispatch; sent = spec; brief = readFileSync(spec.briefFile, 'utf8');
      job = { ...spec, project: spec.expectedProject, fingerprint: 'f'.repeat(64), state: 'running' }; return { job };
    }, read: () => job, cancel: () => { cancels++; }, pollMs: 1, stopMs: 8,
  });
  const life = createOwnedLifecycle({ startProcess: () => assert.fail('No local fallback'), maxRunning: 1 });
  const scope = life.register({ id: parentId, allowHelpers: true, binding, external });
  return { life, scope, grant, parent, run, root, binding, document, authorize, get job() { return job; }, get brief() { return brief; }, get sent() { return sent; }, get cancels() { return cancels; }, guard: () => guard(root, job) };
}
const spawn = (scope, brief = 'Check the parser') => scope.request({ action: 'spawn', name: 'reader', brief });
const next = () => new Promise(resolve => setImmediate(resolve));

test('remote owned leaf sends only its task, rechecks its turn, and joins on the selected worker receipt', async t => {
  const f = fixture(t);
  assert.throws(() => f.scope.request({ action: 'spawn', name: 'no brief' }));
  assert.throws(() => f.scope.request({ action: 'spawn', name: 'bad', brief: 'x', allowHelpers: true }));
  const child = await spawn(f.scope); await next();
  assert.equal(f.brief, 'Check the parser');
  assert.equal(f.sent.pin, f.grant.name); assert.equal(f.sent.expectedWorkerId, f.grant.workerId);
  assert.equal(f.sent.expectedPairedAt, f.grant.pairedAt); assert.equal(f.sent.revision, f.grant.revision);
  assert.equal(f.sent.profile.kind, 'owned-subagent-v1');
  assert.equal(f.sent.caller.childId, child.id); assert.equal(f.sent.caller.runId, parentId);
  assert.doesNotMatch(JSON.stringify(f.sent), /private memory|SECRET/);
  assert.equal(await f.guard(), true);
  f.parent.run = 'hobkin:deadbeef:2'; assert.equal(await f.guard(), false); f.parent.run = parentId;
  const sessionId = randomUUID();
  Object.assign(f.job, { state: 'finished', workerId: f.grant.workerId, profileReceipt: { workerId: f.grant.workerId, sessionId, fingerprint: 'f'.repeat(64) }, result: { outcome: 'finished', text: 'Parser accepts v2.' } });
  const [facts] = JSON.parse(await f.scope.join()).ownedChildren;
  assert.equal(facts.report, 'Parser accepts v2.'); assert.equal(facts.id, child.id); assert.equal(facts.status, 'completed'); assert.equal(facts.remote.sessionId, sessionId);
  await f.life.close();
});

test('queued children revalidate before pool submission and an unconfirmed stop retains custody', async t => {
  const f = fixture(t), first = await spawn(f.scope); await next();
  const second = await spawn(f.scope); assert.equal(second.status, 'queued');
  f.run.status = 'interrupted'; assert.equal(await f.guard(), false);
  const stop = await f.scope.request({ action: 'cancel', id: first.id });
  assert.equal(f.cancels, 1); assert.equal(stop.confirmed, false);
  assert.equal(f.scope.request({ action: 'status', id: first.id }).status, 'unknown');
  Object.assign(f.job, { state: 'cancelled', workerId: f.grant.workerId, cancel: { state: 'confirmed' }, profileReceipt: { workerId: f.grant.workerId, fingerprint: f.job.fingerprint, sessionId: null }, result: { outcome: 'cancelled' } });
  const forced = await f.life.force(parentId, first.id); assert.equal(forced.confirmed, true);
  await next(); await next(); assert.equal(f.sent.caller.childId, first.id);
  assert.equal(f.scope.request({ action: 'status', id: second.id }).status, 'failed');
  await f.life.close();
});

test('a stop that arrives after the worker finished never reports it was cancelled', async t => {
  const f = fixture(t), child = await spawn(f.scope); await next();
  Object.assign(f.job, { state: 'finished', workerId: f.grant.workerId, profileReceipt: { workerId: f.grant.workerId, fingerprint: f.job.fingerprint, sessionId: randomUUID() }, result: { outcome: 'finished', text: 'Already finished' } });
  const stopped = await f.scope.request({ action: 'cancel', id: child.id });
  assert.equal(stopped.confirmed, true); assert.equal(stopped.agents[0].status, 'completed');
  await f.life.close();
});

test('only a directly admitted Pi parent gets an external child adapter and its bridge', async t => {
  const f = fixture(t), controller = new AbortController();
  const active = { request: f.run, admitted: true, controller };
  const runtime = { directory: f.root, document: async () => f.document, active: new Map([[parentId, active]]) };
  Object.assign(f.parent.compute, { binding: f.binding, coordinator: coordinatorIdentity(f.root).id });
  const request = { ...f.binding, purpose: 'durable', harness: 'pi', id: harnessId, sessionFile: join(f.root, 'parent.jsonl'), signal: controller.signal };
  runtime.runIndex = async () => f.document;
  runtime.ownedLifecycle = createOwnedLifecycle();
  const launch = HobkinApplication.prototype.ownedHarness.call({ runtime, config: {} }, (started, { ownedScope }) => {
    assert.equal(typeof ownedScope.external.start, 'function');
    return buildInvocation(started, f.root).args;
  });
  assert.ok((await launch(request)).includes(ownedParentExtension));
  assert.ok(!buildInvocation(request, f.root).args.includes(ownedParentExtension));
  f.parent.compute.coordinator = randomUUID(); await assert.rejects(externalChildrenForTurn(runtime, parentId, request), /permission/);
  f.parent.compute.coordinator = coordinatorIdentity(f.root).id; controller.abort(); await assert.rejects(externalChildrenForTurn(runtime, parentId, request), /permission/);
  delete active.request.subagentCompute; assert.equal(await externalChildrenForTurn(runtime, parentId, { ...request, subagentCompute: f.grant }), undefined);
  await f.life.close();
});

test('force refuses to cancel a record that no longer matches this owned child', async t => {
  const f = fixture(t), child = await spawn(f.scope); await next();
  f.job.caller = { ...f.job.caller, childId: randomUUID() };
  await assert.rejects(f.scope.join(), /unconfirmed/);
  const stop = await f.life.force(parentId, child.id);
  assert.equal(stop.confirmed, false); assert.equal(f.cancels, 0); await f.life.close();
});

test('a report without the admitted worker/session evidence cannot join as successful', async t => {
  const f = fixture(t); await spawn(f.scope); await next();
  Object.assign(f.job, { state: 'finished', workerId: randomUUID(), result: { text: 'not our report' } });
  await assert.rejects(f.scope.join(), /unconfirmed/); await f.life.close();
});
