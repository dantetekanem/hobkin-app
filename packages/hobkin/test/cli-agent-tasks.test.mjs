import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { agentInventoryHttp } from '../../../host/src/agent-inventory-http.ts';

const cli = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const run = (root, ...args) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [cli, 'agents', ...args], { cwd: root, env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  child.on('error', reject);
  child.on('close', status => resolve({ status, out, err }));
});

test('exact task reads from the scripted live host through the real CLI', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-task-')));
  const token = 'fixture-bearer-secret';
  const snapshot = {
    connection: 'connected', busy: false, hobkins: [{ id: 'a1b2c3d4', title: 'Twin name', state: 'waiting', turns: 2, run: null }],
    runs: [{ id: 'a1b2c3d4', kind: 'background', title: 'Twin name', state: 'running' }, { id: 'other', kind: 'background', title: 'Other', state: 'running' }],
    mainActivity: [],
    jobActivity: {
      'hobkin:a1b2c3d4:2': [{ id: 'tool:list', kind: 'tool', state: 'completed', name: 'task_list', output: '#8 [pending] Durable second [blocked by #7]\n#7 [pending] Durable first\nExecution queue: #7 #8', input: '{"private":"PRIVATE-INPUT"}' }],
      'hobkin:a1b2c3d4:1': [{ id: 'tool:earlier', kind: 'tool', state: 'completed', name: 'task_list', output: '#1 [completed] Earlier turn' }],
      a1b2c3d4: [{ id: 'tool:job', kind: 'tool', state: 'completed', name: 'task_list', output: '#2 [in_progress] Job only' }, { id: 'msg', kind: 'assistant', text: 'PRIVATE-PROMPT' }],
    },
  };
  let live = true, supported = true, reads = 0;
  const serve = agentInventoryHttp(token, () => root, () => { reads++; return live ? snapshot : null; });
  const server = createServer((req, res) => { if (!supported || !serve(req, res)) res.writeHead(404).end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, 'client'));
  const address = JSON.stringify({ port: server.address().port, token });
  writeFileSync(join(root, 'client', 'host.json'), address);
  const first = await run(root, 'tasks', 'durable:a1b2c3d4', '--json');
  assert.equal(first.status, 0, first.err);
  assert.deepEqual(JSON.parse(first.out).tasks, [
    { id: '1', title: 'Earlier turn', state: 'done', order: 0, blockedBy: [] },
    { id: '7', title: 'Durable first', state: 'queued', order: 1, blockedBy: [] },
    { id: '8', title: 'Durable second', state: 'queued', order: 2, blockedBy: ['7'] },
  ]);
  const second = await run(root, 'tasks', 'job:a1b2c3d4', '--json');
  assert.equal(second.status, 0, second.err);
  assert.deepEqual(JSON.parse(second.out).tasks, [{ id: '2', title: 'Job only', state: 'now', order: 0, blockedBy: [] }]);
  assert.doesNotMatch(first.out + second.out, /PRIVATE-|fixture-bearer-secret/);
  const empty = await run(root, 'tasks', 'main:main', '--json');
  assert.equal(empty.status, 0, empty.err);
  assert.deepEqual(JSON.parse(empty.out).tasks, []);
  for (const [args, reason] of [[['tasks', 'job:other'], 'unavailable'], [['tasks', 'job:missing'], 'stale'], [['tasks', 'Twin name'], 'Invalid']]) {
    const failure = await run(root, ...args);
    assert.notEqual(failure.status, 0);
    assert.equal(failure.out, '');
    assert.match(failure.err, new RegExp(reason));
  }
  mkdirSync(join(root, 'wrong', 'client'), { recursive: true });
  writeFileSync(join(root, 'wrong', 'client', 'host.json'), address);
  assert.match((await run(join(root, 'wrong'), 'tasks', 'main:main')).err, /wrong-home/);
  const oldTurn = snapshot.jobActivity['hobkin:a1b2c3d4:1'];
  delete snapshot.jobActivity['hobkin:a1b2c3d4:1'];
  const gap = await run(root, 'tasks', 'durable:a1b2c3d4');
  assert.notEqual(gap.status, 0);
  assert.match(gap.err, /unavailable/);
  snapshot.jobActivity['hobkin:a1b2c3d4:1'] = oldTurn;
  snapshot.jobActivity.a1b2c3d4[0].output = `#2 [pending] ${token}`;
  const redacted = await run(root, 'tasks', 'job:a1b2c3d4');
  assert.notEqual(redacted.status, 0);
  assert.doesNotMatch(redacted.out + redacted.err, new RegExp(token));
  const auth = await fetch(`http://127.0.0.1:${server.address().port}/agents/tasks?id=main:main`, { headers: { 'x-hobkin-home': encodeURIComponent(root) } });
  assert.equal(auth.status, 401);
  supported = false;
  const oldHost = await run(root, 'tasks', 'main:main', '--json');
  assert.notEqual(oldHost.status, 0);
  assert.equal(oldHost.out, '');
  assert.match(oldHost.err, /unsupported/);
  supported = true;
  live = false;
  assert.match((await run(root, 'tasks', 'main:main')).err, /unavailable/);
  assert.equal(snapshot.hobkins[0].state, 'waiting');
  assert.equal(snapshot.busy, false);
  assert.equal(reads, 8);
});
