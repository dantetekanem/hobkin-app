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
    connection: 'connected', busy: false, messages: [{ content: 'PRIVATE' }],
    hobkins: [{ id: 'a1b2c3d4', title: 'Same', state: 'waiting', cwd: '/private/path', last: { said: 'PRIVATE' } }],
    runs: [
      { id: 'a1b2c3d4', title: 'Same', state: 'running', kind: 'background', cwd: '/private/path' },
      { id: 'turn', title: 'Private turn', state: 'running', scheduleId: 'hobkin.a1b2c3d4' },
      { id: 'main-turn', title: 'Private main turn', state: 'running', kind: 'main' },
      { id: 'ended', title: 'Private ended run', state: 'completed' },
      { id: 'idle-job', title: 'Idle job', state: 'running', idle: true },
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
    { kind: 'main', id: 'main:main', name: 'the main hobkin', state: 'waiting' },
    { kind: 'durable', id: 'durable:a1b2c3d4', name: 'Same', state: 'waiting' },
    { kind: 'job', id: 'job:a1b2c3d4', name: 'Same', state: 'running' },
    { kind: 'job', id: 'job:idle-job', name: 'Idle job', state: 'idle' },
  ];
  assert.deepEqual(JSON.parse(await runAgentInventory(root, ['list', '--json'])), expected);
  for (const kind of ['main', 'durable', 'job']) assert.deepEqual(JSON.parse(await runAgentInventory(root, ['list', '--kind', kind, '--json'])), expected.filter(row => row.kind === kind));
  assert.match(await runAgentInventory(root, ['list']), /durable:a1b2c3d4.*Same.*waiting/);
  const prior = reads;
  for (const args of [['stop'], ['list', '--kind', 'other'], ['list', '--json', '--json']]) await assert.rejects(runAgentInventory(root, args));
  const headers = { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(root) };
  const url = `http://127.0.0.1:${port}/agents/list`;
  for (const [options, status] of [[{ headers: {} }, 401], [{ headers: { ...headers, origin: 'http://localhost' } }, 403], [{ method: 'POST', headers }, 405], [{ headers: { ...headers, 'x-hobkin-home': 'wrong' } }, 409]]) {
    const result = await fetch(url, options);
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { ok: false });
  }
  assert.equal(reads, prior);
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
