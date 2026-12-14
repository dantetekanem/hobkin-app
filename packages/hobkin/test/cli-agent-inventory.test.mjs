import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { agentInventoryHttp } from '../../../host/src/agent-inventory-http.ts';
import { runAgentInventory } from '../src/cli/agent-inventory.mjs';

test('inventory is data-only, distinguishes duplicate names and ids across kinds, and refuses non-live sources', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-agent-inventory-')));
  const token = 'fixture-bearer-secret';
  const snapshot = {
    connection: 'connected', busy: false, main: { model: 'anthropic/claude-sonnet', effort: 'high' }, messages: [{ content: 'PRIVATE' }],
    hobkins: [{ id: 'a1b2c3d4', title: 'Same', state: 'waiting', engine: { kind: 'pi', model: 'openai/gpt-5', effort: 'low' }, cwd: '/private/path', last: { said: 'PRIVATE' } }],
    runs: [
      { id: 'a1b2c3d4', title: 'Same', state: 'running', kind: 'background', model: 'openai/gpt-5', effort: 'medium', work: { slug: 'fixture-project' }, cwd: '/private/path' },
      { id: 'turn', title: 'Private turn', state: 'running', scheduleId: 'hobkin.a1b2c3d4' },
      { id: 'main-turn', title: 'Private main turn', state: 'running', kind: 'main' },
      { id: 'ended', title: 'Private ended run', state: 'completed' },
      { id: 'idle-job', title: 'Idle job', state: 'running', idle: true, model: '/private/model.json', effort: 'unsupported-value', work: { slug: '/private/path' } },
    ],
  };
  let live = true, reads = 0;
  const serve = agentInventoryHttp(token, () => root, () => { reads++; return live ? snapshot : null; });
  const server = createServer((req, res) => { if (!serve(req, res)) res.writeHead(404).end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, 'client'));
  const { port } = server.address();
  const address = JSON.stringify({ port, token });
  writeFileSync(join(root, 'client', 'host.json'), address);
  const expected = [
    { kind: 'main', id: 'main:main', name: 'the main hobkin', state: 'waiting', owner: 'user', project: 'unknown', model: 'anthropic/claude-sonnet', effort: 'high' },
    { kind: 'durable', id: 'durable:a1b2c3d4', name: 'Same', state: 'waiting', owner: 'user', project: 'unknown', model: 'openai/gpt-5', effort: 'low' },
    { kind: 'job', id: 'job:a1b2c3d4', name: 'Same', state: 'running', owner: 'unknown', project: 'fixture-project', model: 'openai/gpt-5', effort: 'medium' },
    { kind: 'job', id: 'job:idle-job', name: 'Idle job', state: 'idle', owner: 'unknown', project: 'unknown', model: 'unknown', effort: 'unknown' },
  ];
  assert.deepEqual(JSON.parse(await runAgentInventory(root, ['list', '--json'])), expected);
  for (const kind of ['main', 'durable', 'job']) assert.deepEqual(JSON.parse(await runAgentInventory(root, ['list', '--kind', kind, '--json'])), expected.filter(row => row.kind === kind));
  assert.match(await runAgentInventory(root, ['list']), /durable:a1b2c3d4.*Same.*waiting/);
  assert.deepEqual(JSON.parse(await runAgentInventory(root, ['list', '--state', 'waiting', '--kind', 'durable', '--json'])), [expected[1]]);
  assert.deepEqual(JSON.parse(await runAgentInventory(root, ['show', 'job:a1b2c3d4', '--json'])), expected[2]);
  await assert.rejects(runAgentInventory(root, ['show', 'job:ended']), /not listed/);
  const prior = reads;
  for (const args of [['stop'], ['show', 'a1b2c3d4'], ['list', '--state', 'ended'], ['list', '--kind', 'other'], ['list', '--json', '--json']]) await assert.rejects(runAgentInventory(root, args));
  const headers = { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(root) };
  const url = `http://127.0.0.1:${port}/agents/list`;
  for (const [options, status] of [[{ headers: {} }, 401], [{ headers: { ...headers, origin: 'http://localhost' } }, 403], [{ method: 'POST', headers }, 405], [{ headers: { ...headers, 'x-hobkin-home': 'wrong' } }, 409]]) {
    const result = await fetch(url, options);
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { ok: false });
  }
  assert.equal(reads, prior);
  snapshot.hobkins[0].state = 'working';
  snapshot.hobkins[0].run = 'turn';
  Object.assign(snapshot.runs[1], { model: 'openai/gpt-5-mini', effort: 'high' });
  assert.deepEqual(JSON.parse(await runAgentInventory(root, ['show', 'durable:a1b2c3d4', '--json'])), { ...expected[1], state: 'working', model: 'openai/gpt-5-mini', effort: 'high' });
  snapshot.hobkins = [];
  await assert.rejects(runAgentInventory(root, ['show', 'durable:a1b2c3d4']), /not listed/);
  assert.deepEqual(JSON.parse(await runAgentInventory(root, ['show', 'job:a1b2c3d4', '--json'])), expected[2]);
  delete snapshot.busy;
  assert.equal(JSON.parse(await runAgentInventory(root, ['list', '--kind', 'main', '--json']))[0].state, 'unknown');
  live = false;
  await assert.rejects(runAgentInventory(root, ['list']), /503/);
  live = true;
  mkdirSync(join(root, 'wrong', 'client'), { recursive: true });
  writeFileSync(join(root, 'wrong', 'client', 'host.json'), address);
  await assert.rejects(runAgentInventory(join(root, 'wrong'), ['list']), /409/);
  delete snapshot.hobkins;
  await assert.rejects(runAgentInventory(root, ['list']), /503/);
  rmSync(join(root, 'client', 'host.json'));
  await assert.rejects(runAgentInventory(root, ['list']), /not running/);
});

test('inventory exposes requested vs effective effort evidence when present on live runs and overridden durable tiers', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-agent-inventory-effort-')));
  const token = 'fixture-effort-token';
  const snapshot = {
    connection: 'connected', busy: false, main: { model: 'google-ai-ultra/gemini-4-neon', effort: 'xhigh' },
    hobkins: [
      { id: '11223344', title: 'Durable lower', state: 'waiting', engine: { kind: 'tier', tier: 'high', effort: 'high' }, cwd: root },
    ],
    runs: [
      { id: 'session:hobkin-neon-1234', title: 'Neon job', state: 'running', kind: 'background', scheduleId: 'session.hobkin-neon-1234', model: 'google-ai-ultra/gemini-4-neon', effort: 'high', requestedEffort: 'high', effectiveEffort: 'high' },
      { id: 'session:hobkin-boot-5678', title: 'Starting job', state: 'running', kind: 'background', scheduleId: 'session.hobkin-boot-5678', model: 'google-ai-ultra/gemini-4-neon', effort: 'low', requestedEffort: 'low', effectiveEffort: null },
    ],
  };
  const serve = agentInventoryHttp(token, () => root, () => snapshot);
  const server = createServer((req, res) => { if (!serve(req, res)) res.writeHead(404).end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, 'client'));
  const { port } = server.address();
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port, token }));

  const durable = JSON.parse(await runAgentInventory(root, ['show', 'durable:11223344', '--json']));
  assert.deepEqual([durable.effort, durable.requestedEffort], ['high', 'high']);

  const confirmed = JSON.parse(await runAgentInventory(root, ['show', 'job:session:hobkin-neon-1234', '--json']));
  assert.deepEqual([confirmed.effort, confirmed.requestedEffort, confirmed.effectiveEffort], ['high', 'high', 'high']);
  assert.match(await runAgentInventory(root, ['show', 'job:session:hobkin-neon-1234']), /requestedEffort=high effectiveEffort=high/);

  const unconfirmed = JSON.parse(await runAgentInventory(root, ['show', 'job:session:hobkin-boot-5678', '--json']));
  assert.deepEqual([unconfirmed.effort, unconfirmed.requestedEffort, unconfirmed.effectiveEffort], ['low', 'low', null]);
  assert.match(await runAgentInventory(root, ['show', 'job:session:hobkin-boot-5678']), /requestedEffort=low effectiveEffort=unconfirmed/);
});
