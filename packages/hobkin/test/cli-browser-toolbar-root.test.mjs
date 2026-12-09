import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const token = 'fixture-toolbar-root-token';
const migrationId = '123e4567-e89b-42d3-a456-426614174000';

function activateMigration(home) {
  const data = join(home, 'migration', migrationId, 'data');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const controlRoot = join(home, 'control');
  mkdirSync(controlRoot, { mode: 0o700 });
  const migration = { id: migrationId, destination: home, fingerprint: 'a'.repeat(64) };
  const shutdownReceipt = 'fixture-shutdown-receipt';
  writeFileSync(join(controlRoot, 'fence.json'), JSON.stringify({ version: 1, ...migration }), { mode: 0o600 });
  const validation = { errors: [], ownership: { shutdownReceipt }, artifacts: [], legacyFence: { controlRoot, migration } };
  const validationId = createHash('sha256').update(JSON.stringify(validation)).digest('hex');
  const active = { version: 2, directory: `migration/${migrationId}/data`, migrationId, fingerprint: migration.fingerprint, validationId };
  writeFileSync(join(home, 'active.json'), JSON.stringify(active), { mode: 0o600 });
  writeFileSync(join(home, 'migration', 'journal.json'), JSON.stringify({
    version: 1, phase: 'verified', id: migrationId, activation: active,
    manifest: { fingerprint: migration.fingerprint },
    validation: { ...validation, id: validationId },
    fence: { validationId, shutdownReceipt },
  }), { mode: 0o600 });
  return data;
}

function run(home, ...args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [entry, ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, HOBKIN_HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    proc.stdout.on('data', chunk => { out += chunk; });
    proc.stderr.on('data', chunk => { err += chunk; });
    proc.on('error', reject);
    proc.on('close', status => resolve({ status, out, err }));
  });
}

test('public CLI toolbar uses the configured home after migration, while page text remains a page command', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-browser-toolbar-root-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const data = activateMigration(home);
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, home: req.headers['x-hobkin-home'], body: raw ? JSON.parse(raw) : null });
    if (req.url === '/ui/run') {
      const expectedHome = decodeURIComponent(req.headers['x-hobkin-home']);
      const controls = ['address', 'password', 'file', 'permissions', 'dismiss-choices', 'dismiss-status'].map(id => ({ id, state: 'unavailable' }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        ok: true,
        windowId: 'fixture-window',
        home: expectedHome,
        view: {
          screen: 'canvas', revision: 1, visible: true, focus: null, overlay: null, selection: 'main',
          browserChrome: { owner: 'main', revision: 'a'.repeat(32), controls, receipt: null },
        },
      }));
      return;
    }
    if (req.url === '/browser/run') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, text: 'inert page transport' }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  mkdirSync(join(home, 'client'), { mode: 0o700 });
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port, token }), { mode: 0o600 });

  const toolbar = await run(home, 'browser', '--main', 'toolbar', 'status', '--json');
  assert.equal(toolbar.status, 0, toolbar.err);
  assert.equal(JSON.parse(toolbar.out).view.browserChrome.owner, 'main');
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], {
    method: 'POST', url: '/ui/run', authorization: `Bearer ${token}`, home: encodeURIComponent(home),
    body: { v: 1, action: { kind: 'browser-chrome', op: 'status', owner: 'main' } },
  });

  mkdirSync(join(data, 'client'), { mode: 0o700 });
  writeFileSync(join(data, 'client', 'host.json'), JSON.stringify({ port, token }), { mode: 0o600 });
  const page = await run(home, 'browser', 'type', 'toolbar');
  assert.equal(page.status, 0, page.err);
  assert.equal(page.out, 'inert page transport\n');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url, '/browser/run');
  assert.deepEqual(requests[1].body.input, { target: 'canvas', do: 'type', text: 'toolbar' });
});
