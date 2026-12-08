import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { integrationInventoryHttp } from '../../../host/src/integration-inventory-http.ts';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const token = 'the-fixture-secret';

function activateMigration(root) {
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const fingerprint = 'a'.repeat(64);
  const dataRoot = join(root, 'migration', id, 'data');
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const controlRoot = join(root, 'control');
  mkdirSync(controlRoot, { mode: 0o700 });
  const migration = { id, destination: root, fingerprint };
  const shutdownReceipt = 'fixture-shutdown-receipt';
  writeFileSync(join(controlRoot, 'fence.json'), JSON.stringify({ version: 1, ...migration }), { mode: 0o600 });
  const validation = { errors: [], ownership: { shutdownReceipt }, artifacts: [], legacyFence: { controlRoot, migration } };
  const validationId = createHash('sha256').update(JSON.stringify(validation)).digest('hex');
  const active = { version: 2, directory: `migration/${id}/data`, migrationId: id, fingerprint, validationId };
  writeFileSync(join(root, 'active.json'), JSON.stringify(active), { mode: 0o600 });
  writeFileSync(join(root, 'migration', 'journal.json'), JSON.stringify({
    version: 1, phase: 'verified', id, activation: active, manifest: { fingerprint },
    validation: { ...validation, id: validationId }, fence: { validationId, shutdownReceipt },
  }), { mode: 0o600 });
  return dataRoot;
}

test('CLI lists full catalog and active subset from authenticated production HTTP helper', async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-inventory-')));
  const root = join(directory, 'home');
  const alias = join(directory, 'alias');
  mkdirSync(join(root, 'client'), { recursive: true });
  symlinkSync(root, alias);
  let live = true;
  let catalog = [ { id: 'a', name: 'Alpha', running: true, line: token }, { id: 'b', name: 'Beta', running: false } ];
  const requests = [];
  const serve = integrationInventoryHttp(token, () => root, () => live ? {
    catalog, epoch: 'fixture-owner',
    reviewedScreens: catalog.some(row => row.id === 'a' && row.running) ? [{ id: 'a-review', integration: 'a', url: token }] : [],
    details: catalog.map(({ id, running }) => ({ id, paused: !running, external: false,
      declaredScreens: id === 'a' ? ['a-review'] : [], commands: [], workflowFolder: false })),
  } : null);
  const server = createServer((req, res) => { requests.push(req.url); if (!serve(req, res)) res.writeHead(404).end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); rmSync(directory, { recursive: true, force: true }); });
  const address = { pid: process.pid, port: server.address().port, token };
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify(address));
  const run = (...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { cwd: root, env: { ...process.env, HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, out, err }));
  });
  const all = await run('integrations', 'list', '--json', '--home', alias);
  assert.equal(all.status, 0, all.err);
  const expected = [{ id: 'a', name: 'Alpha', running: true, state: 'running', screens: ['a-review'] }, { id: 'b', name: 'Beta', running: false, state: 'paused', screens: [] }];
  assert.deepEqual(JSON.parse(all.out), expected);
  const active = await run('integrations', 'list', '--active', '--json');
  assert.equal(active.status, 0, active.err);
  assert.deepEqual(JSON.parse(active.out), expected.slice(0, 1));
  const human = await run('integrations', 'list');
  assert.equal(human.status, 0, human.err);
  assert.match(human.out, /Alpha.*running/);
  assert.match(human.out, /Beta.*paused/);
  assert.doesNotMatch(human.out + all.out, /the-fixture-secret/);
  assert.deepEqual(requests, Array(3).fill('/integrations/list'));
  assert.equal((await run('integrations', '--help')).status, 0);
  const unsupported = await run('integrations', 'start', 'b');
  assert.notEqual(unsupported.status, 0);
  assert.equal(requests.length, 3);
  live = false;
  const stale = await run('integrations', 'list', '--json');
  assert.notEqual(stale.status, 0);
  assert.equal(stale.out, '');
  live = true;
  const wrong = join(directory, 'wrong'); mkdirSync(join(wrong, 'client'), { recursive: true });
  writeFileSync(join(wrong, 'client', 'host.json'), JSON.stringify(address));
  assert.notEqual((await run('integrations', 'list', '--home', wrong)).status, 0);
  const url = `http://127.0.0.1:${address.port}/integrations/list`;
  const headers = { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(root) };
  for (const [opts, status] of [[{ headers: {} }, 401], [{ headers: { ...headers, origin: 'http://localhost' } }, 403], [{ method: 'POST', headers }, 405], [{ headers: { ...headers, 'x-hobkin-home': 'wrong' } }, 409]]) {
    const result = await fetch(url, opts);
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { ok: false });
  }
  const data = activateMigration(root);
  assert.equal((await run('integrations', 'list', '--json', '--home', alias)).status, 0);
  mkdirSync(join(data, 'client'));
  writeFileSync(join(data, 'client', 'host.json'), JSON.stringify(address));
  assert.notEqual((await run('integrations', 'list', '--json', '--home', data)).status, 0);
  catalog = [{ id: 'x', name: '\u001b[31m', running: true }];
  const unsafe = await run('integrations', 'list');
  assert.notEqual(unsafe.status, 0);
  assert.equal(unsafe.out, '');
  catalog = [];
  const empty = await run('integrations', 'list', '--json');
  assert.equal(empty.status, 0, empty.err);
  assert.deepEqual(JSON.parse(empty.out), []);
  rmSync(join(root, 'client', 'host.json'));
  const offline = await run('integrations', 'list', '--json');
  assert.notEqual(offline.status, 0);
  assert.equal(offline.out, '');
});
