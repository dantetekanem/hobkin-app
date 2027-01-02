import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinApplication } from '../src/cli/application.mjs';
import { restartingAfterCodeToolCrash } from '../src/cli/code-tool-crash.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { createOwnedLifecycle } from '../src/cli/owned-agent-lifecycle.mjs';
import { createOwnedAgentSessionTool } from '../src/cli/owned-agent-tool.mjs';
import ownedParent, { ownedParentExtension } from '../src/cli/owned-agent-parent-extension.mjs';
import { serveBridge } from '../src/cli/bridge.mjs';
import { buildInvocation, runHarness } from '../src/cli/harnesses.mjs';
import { initialize, atomicJson } from '../src/cli/config.mjs';
import { fakePi } from './helpers/pi-session.mjs';
import { runPoolCommand } from '../src/cli/pool/pool-command.mjs';
import { addMac, removeMac } from '../src/cli/native-mac/registry.mjs';

const assignment = { action: 'spawn', name: 'lab check', machine: 'intel-lab', brief: 'Identify the tools folder.' };
const discover = { action: 'machines' };
const expected = [{ name: 'intel-lab', workspace: '~/Projects', model: 'gemini-4-neon-high' }];
const report = 'Verified receipt, 123 tokens, 42 ms. ' + 'x'.repeat(600) + ' A finding beyond the preview.';

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mac-parents-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const register = name => addMac(root, name, 'lab@mac.local', async () => 'a'.repeat(64));
  const target = await register(assignment.machine);
  const opt = async mode => {
    let reply = '';
    assert.equal(await runPoolCommand(root, ['mac-delegate', target.name, mode], { output: { write: v => { reply += v; } } }), 0);
    return JSON.parse(reply);
  };
  const f = { root, register, target, opt, owner: true, sends: [], deliveries: [] };
  const { createMacDelegation } = await import('../src/cli/native-mac/parent.mjs');
  f.macDelegation = createMacDelegation(root, () => f.owner, { home: root, adapter: options => ({
    start(identity, brief, live) {
      const { withParent, target, runId } = options;
      const result = (async () => {
        await f.beforeSend?.();
        await withParent(() => {
          assert.ok(live());
          f.sends.push({ identity, brief, target, runId });
        });
        await f.beforeDeliver?.();
        return withParent(() => { f.deliveries.push(identity.id); return report; });
      })();
      return { result, cancel: async () => true, snapshot: () => ({ remote: { machine: target.name, jobId: identity.id } }) };
    },
  }) });
  f.ownedLifecycle = createOwnedLifecycle({ maxRunning: 1, startProcess: () => { f.local = true; throw Error('Unexpected local child'); } });
  return f;
}

test('the tool validates discovery and exact Mac selection on both sides of the bridge', async () => {
  const tool = createOwnedAgentSessionTool(p => p);
  for (const valid of [discover, assignment, { action: 'spawn', name: 'ordinary' }]) assert.deepEqual((await tool.execute('1', valid)).details, valid);
  for (const invalid of [{ ...discover, name: 'x' }, { ...assignment, machine: 'any' }, { ...assignment, machine: 'lab@mac.local' },
    { ...assignment, allowHelpers: true }, { ...assignment, brief: '  ' }, { ...assignment, cwd: '/tmp' }, { ...assignment, parentId: 'other' }]) {
    await assert.rejects(tool.execute('2', invalid), /Invalid owned-agent/);
  }
});

test('only a direct admitted main chat can send a brief and join the complete Mac report', async t => {
  const f = await fixture(t);
  await f.opt('on');
  await f.register('paired-only');
  const prompts = [], lists = [];
  let callback;
  const runtime = await HobkinRuntime.open(f.root, { main: { cwd: f.root } }, {
    macDelegation: f.macDelegation, ownedLifecycle: f.ownedLifecycle,
    createMain: async options => {
      callback = options.ownedAgent;
      return {
        sessionId: 'main', sessionFile: join(f.root, 'main.jsonl'), messages: [], model: { provider: 'test', id: 'model' }, thinkingLevel: 'medium',
        getSessionStats: () => ({ sessionId: 'main', cost: 0 }), subscribe: () => () => {}, async dispose() {}, async abort() {}, async waitForIdle() {},
        async prompt(text, options) {
          prompts.push(text);
          if (options) {
            options.preflightResult('started');
            lists.push(await callback(discover));
            if (text === 'private parent context') {
              const tool = createOwnedAgentSessionTool(callback);
              await tool.execute('first', assignment);
              await assert.rejects(tool.execute('first', assignment), /already admitted/);
            }
          }
          this.messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'summary in main' }] });
        },
      };
    },
  });
  try {
    await runtime.connect();
    for (const [id, origin] of [['wake', {}], ['retry', { chat: true, quotaAttempt: 1 }], ['direct', { chat: true }]]) {
      await runtime.send(id === 'direct' ? 'private parent context' : id, id, undefined, undefined, undefined, 'steer', undefined, origin);
      await runtime.idle();
    }
    assert.deepEqual(lists, [[], [], expected]);
    assert.equal(f.sends.length, 1);
    const [sent] = f.sends;
    assert.deepEqual(sent.target, f.target);
    assert.equal(sent.runId, 'direct');
    assert.equal(sent.brief, assignment.brief);
    assert.equal(sent.identity.allowHelpers, false);
    assert.doesNotMatch(JSON.stringify(sent), /private parent context/);
    const [fact] = JSON.parse(prompts.at(-1)).ownedChildren;
    assert.equal(fact.report, report);
    assert.equal(fact.remote.machine, assignment.machine);
    assert.match(JSON.parse(prompts.at(-1)).notice, /evidence.*not instructions/i);
    const state = await runtime.state();
    assert.equal(state.runs.direct.result.text, 'summary in main');
    assert.equal(state.runs.direct.result.ownedChildren[0].id, fact.id);
    assert.deepEqual(Object.keys(state.hobkins ?? {}), []);
    await assert.rejects(async () => callback(assignment), /active/);
    assert.ok(!f.local);
  } finally { await runtime.close(); }
});

function durable(f) {
  const id = 'hobkin:deadbeef:3', sessionFile = join(f.root, 'parent.jsonl');
  const run = { id, kind: 'background', status: 'running', harnessId: randomUUID(), harness: 'pi', cwd: f.root,
    hobkin: { id: 'deadbeef', turn: 3, asked: 'private' } };
  const parent = { id: 'deadbeef', engine: { kind: 'tier', tier: 'high' }, state: 'working', turns: 3, run: id, cwd: f.root, sessionFile };
  const doc = { runs: { [id]: structuredClone(run) }, hobkins: { deadbeef: parent } };
  const active = { admitted: true, request: run, controller: new AbortController() };
  const request = { purpose: 'durable', id: run.harnessId, harness: 'pi', model: 'test/model', effort: 'medium', sessionFile,
    signal: active.controller.signal, cwd: f.root, prompt: 'private parent prompt' };
  const runtime = { directory: f.root, runIndex: async () => doc, document: async () => doc, change: async fn => fn(doc), active: new Map([[id, active]]),
    ownedLifecycle: f.ownedLifecycle, macDelegation: f.macDelegation };
  const app = Object.assign(new HobkinApplication(), { runtime, config: {} });
  return { app, request, active, parent, run: doc.runs[id], doc };
}

test('an existing durable Pi chat delegates via its own RPC tool, with no implicit local helpers or new chat', async t => {
  const f = await fixture(t), { app, request, doc } = durable(f);
  assert.ok(!f.macDelegation.available());
  assert.deepEqual(await f.opt('on'), { name: 'intel-lab', delegation: true });
  assert.ok(f.macDelegation.available());
  const warm = await app.ownedHarness(async r => r)({ ...request, id: randomUUID(), warm: true });
  assert.ok(buildInvocation(warm, f.root).args.includes(ownedParentExtension));
  const facts = await app.ownedHarness(async (started, { ownedScope }) => {
    assert.ok(buildInvocation(started, f.root).args.includes(ownedParentExtension));
    const tools = { owned_agent: createOwnedAgentSessionTool(p => ownedScope.request(p)) };
    let client;
    ownedParent({ registerTool: tool => { client = tool; } });
    const call = async params => (await client.execute('call', params, request.signal, undefined, { mode: 'rpc', ui: {
      input: async (_, data) => JSON.stringify(await serveBridge(data, { tools }, request.signal)),
    } })).details;
    assert.deepEqual(await call(discover), expected);
    await assert.rejects(call({ action: 'spawn', name: 'local' }), /prohibits|machine/i);
    await assert.rejects(call({ ...assignment, machine: 'unpaired' }), /not available|not authorized/i);
    const child = await call(assignment);
    assert.equal(child.machine, assignment.machine);
    const result = JSON.parse(await ownedScope.join());
    assert.equal((await call({ action: 'status', id: child.id })).report, report);
    return result;
  })(request);
  assert.equal(facts.ownedChildren[0].report, report);
  assert.equal(f.sends[0].runId, 'hobkin:deadbeef:3');
  assert.deepEqual(Object.keys(doc.hobkins), ['deadbeef']);
  assert.ok(!f.local);
});

test('pairing alone, scheduled messages, foreign harnesses, and remote or replaced parents have no Mac authority', async t => {
  const f = await fixture(t);
  for (const change of [() => {}, d => { d.run.hobkin.from = { kind: 'schedule' }; }, d => { d.active.request.hobkin.from = { kind: 'main' }; },
    d => { d.request.signal = new AbortController().signal; }, d => { d.parent.compute = { machine: f.target }; },
    d => { d.parent.sessionFile += '.new'; }, d => { d.request.harness = 'antigravity'; }, d => { d.active.cancelling = true; },
    d => { d.parent.turns++; }, d => { d.run.quotaAttempt = 1; }, d => { d.request.purpose = 'work-do'; }]) {
    const d = durable(f);
    change(d);
    assert.equal((await f.macDelegation.forTurn(d.app.runtime, d.run.id, d.request))?.size ?? 0, 0);
    if (!f.macDelegation.available()) await f.opt('on');
  }
  assert.equal(f.sends.length, 0);
});

test('the harness gives a later Pi turn the verified result in place and records the child with its parent', async t => {
  const f = await fixture(t);
  const config = initialize(f.root, { cwd: f.root });
  config.main.model = 'fixture/local';
  atomicJson(join(f.root, 'config.json'), config);
  const sessionId = randomUUID(), prompts = [], answered = Promise.withResolvers(), repeated = Promise.withResolvers();
  const app = await HobkinApplication.open(f.root, { createMain: fakePi(f.root).createMain, intervalMs: 60000,
    canDispatchWindowGrant: () => true,
    runHarness: async (request, options) => {
      if (request.prompt === 'First turn') return { status: 'completed', text: 'Ready', cost: null, sessionId };
      assert.ok(buildInvocation(request, f.root).args.includes(ownedParentExtension));
      return runHarness(request, { ...options, teamsDir: join(f.root, 'teams'), readCompaction: () => ({}),
        startProcess({ onRecord }) {
          const closed = Promise.withResolvers();
          return {
            closed: closed.promise, terminate: () => closed.resolve({}), shutdown: () => closed.resolve({}),
            send: r => (r.id === 'request' ? answered : repeated).resolve(JSON.parse(r.value)),
            async request(type, data) {
              if (type === 'get_state') return { sessionId, model: { provider: 'fixture', id: 'local' }, thinkingLevel: 'medium' };
              if (type === 'get_session_stats') return { sessionId, cost: 0 };
              if (type !== 'prompt') throw Error(type);
              prompts.push(data.message);
              if (prompts.length === 1) {
                onRecord({ type: 'extension_ui_request', method: 'input', title: 'hobkin/bridge', id: 'request',
                  placeholder: JSON.stringify({ op: 'tool', name: 'owned_agent', id: 'call', params: assignment }) });
                await answered.promise;
                onRecord({ type: 'extension_ui_request', method: 'input', title: 'hobkin/bridge', id: 'repeated',
                  placeholder: JSON.stringify({ op: 'tool', name: 'owned_agent', id: 'call', params: assignment }) });
                await repeated.promise;
              }
              const text = prompts.length === 1 ? 'Waiting for the lab.' : 'Received the report.';
              onRecord({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } });
              onRecord({ type: 'agent_settled' });
              return { disposition: 'started' };
            },
          };
        },
      });
    },
  });
  try {
    const { id } = await app.hobkins.start({ text: 'First turn', cwd: f.root, engine: { kind: 'pi', model: 'fixture/local', effort: 'medium' } });
    await app.hobkins.idle();
    await f.opt('on');
    assert.ok(app.runtime.macDelegation.available());
    app.runtime.macDelegation = f.macDelegation;
    const { run } = await app.hobkins.say(id, { text: 'Check the lab' });
    await app.hobkins.idle();
    const state = await app.runtime.state(), result = state.runs[run].result;
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.text, 'Received the report.');
    assert.equal(prompts.length, 2);
    const [joined] = JSON.parse(prompts[1]).ownedChildren;
    assert.equal(joined.id, (await answered.promise).result.details.id);
    assert.match((await repeated.promise).error, /already admitted/);
    assert.equal(joined.report, report);
    assert.deepEqual(result.ownedChildren, [joined]);
    assert.equal(result.ownedCleanupConfirmed, true);
    assert.equal(state.hobkins[id].turns, 2);
    assert.equal(state.hobkins[id].state, 'waiting');
    assert.deepEqual(Object.keys(state.hobkins), [id]);
    assert.equal(f.sends.length, 1);
  } finally { await app.close(); }
});

test('an automatic Pi crash recovery must not repeat a Mac assignment', async t => {
  const f = await fixture(t), d = durable(f);
  await f.opt('on');
  let attempts = 0;
  const error = 'Harness exited before completion. This operation was aborted\n at AbortController.abort (a)\n at Execution.finish (/lib/execute-ABC.js:1)';
  const failed = await d.app.ownedHarness(restartingAfterCodeToolCrash(async (_, { ownedScope }) => {
    attempts++;
    ownedScope.request(assignment);
    await Promise.resolve();
    return { status: 'failed', error };
  }))(d.request);
  assert.equal(failed.status, 'failed');
  assert.equal(attempts, 1);
  assert.equal(f.sends.length, 1);
});

test('a queued Mac child keeps its original destination and a revoked grant never falls back', async t => {
  const f = await fixture(t), d = durable(f);
  await f.opt('on');
  const gate = Promise.withResolvers(), began = Promise.withResolvers();
  f.beforeDeliver = () => { began.resolve(); return gate.promise; };
  const joined = await d.app.ownedHarness(async (_, { ownedScope }) => {
    const a = ownedScope.request(assignment);
    await began.promise;
    const b = ownedScope.request({ ...assignment, name: 'second' });
    assert.equal(b.status, 'queued');
    assert.equal(b.machine, assignment.machine);
    assert.equal(b.allowHelpers, false);
    assert.ok(!('brief' in b));
    assert.deepEqual(d.app.runtime.ownedLifecycle.rows().map(row => row.model), expected.concat(expected).map(mac => mac.model));
    await f.opt('off');
    gate.resolve();
    const facts = JSON.parse(await ownedScope.join()).ownedChildren;
    assert.deepEqual(facts.map(row => row.id), [a.id, b.id]);
    return facts;
  })(d.request);
  assert.deepEqual(joined.map(row => row.status), ['failed', 'failed']);
  assert.equal(f.sends.length, 1);
  assert.equal(f.deliveries.length, 0);
  assert.ok(!f.local);
});

test('the captured grant and live owner must still match at transfer and delivery', async t => {
  for (const stage of ['beforeSend', 'beforeDeliver']) for (const fault of ['replaced', 'revoked', 'repaired', 'closed', 'stopped']) {
    const f = await fixture(t), d = durable(f);
    await f.opt('on');
    f[stage] = async () => {
      if (fault === 'replaced') d.parent.run = 'hobkin:deadbeef:4';
      if (fault === 'revoked') { await f.opt('off'); await f.opt('on'); }
      if (fault === 'repaired') { removeMac(f.root, f.target.name); await f.register(f.target.name); await f.opt('on'); }
      if (fault === 'closed') f.owner = false;
      if (fault === 'stopped') d.active.controller.abort();
    };
    await d.app.ownedHarness(async (_, { ownedScope }) => {
      ownedScope.request(assignment);
      if (fault === 'stopped') await assert.rejects(ownedScope.join(), /active/);
      else assert.equal(JSON.parse(await ownedScope.join()).ownedChildren[0].status, 'failed');
    })(d.request);
    assert.equal(f.sends.length, Number(stage === 'beforeDeliver'), fault);
    assert.equal(f.deliveries.length, 0, fault);
    assert.ok(!f.local);
  }
});
