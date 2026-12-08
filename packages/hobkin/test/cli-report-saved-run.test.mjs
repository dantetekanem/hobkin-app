import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initialize } from '../src/cli/config.mjs';
import { deleteReports } from '../src/cli/reports.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'hobkin-cli-saved-run-'));
  const root = join(home, 'workspace');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  mkdirSync(join(root, 'runtime'), { recursive: true });
  mkdirSync(join(root, 'jobs'), { recursive: true });
  const id = '11111111-1111-4111-8111-111111111111';
  writeFileSync(join(root, 'runtime/view.json'), JSON.stringify({ version: 1, reports: ['visible', 'deleted'].map(id => ({ id, title: 'Report', body: 'Private report marker', at: '2026-01-01', outcome: 'completed' })), completedJobReports: { [id]: { id: 'visible' } } }), { mode: 0o600 });
  writeFileSync(join(root, 'jobs', `${id}.jsonl`), '{"type":"session","version":3,"id":"private-marker"}\n', { mode: 0o600 });
  deleteReports(root, ['deleted']);
  const run = (...args) => spawnSync(process.execPath, [entry, 'reports', 'saved-run', ...args, '--home', root], {
    env: { ...process.env, HOME: home, HOBKIN_HOME: root }, cwd: root, encoding: 'utf8', timeout: 10000,
  });
  const snapshot = () => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
    .map(file => { const path = join(file.parentPath, file.name); return [path, readFileSync(path).toString('base64')]; }));
  return { run, snapshot, id, root: realpathSync(root), home };
}

test('saved-run offline refuses a window-only transcript read and directs a human to the exact report', t => {
  const f = fixture(t);
  const before = f.snapshot();
  const plain = f.run('visible');
  assert.equal(plain.status, 1);
  assert.equal(plain.stdout, '');
  assert.match(plain.stderr, /visible.*Reports|Reports.*visible/i);
  assert.match(plain.stderr, /saved run/i);
  assert.match(plain.stderr, /human|window/i);
  const structured = f.run('visible', '--json');
  assert.equal(structured.status, 1);
  assert.equal(structured.stdout, '');
  assert.match(structured.stderr, /human|window/i);
  assert.doesNotMatch(plain.stderr + structured.stderr, /private-marker|Private report marker|11111111/);
  assert.deepEqual(f.snapshot(), before);
});

test('saved-run accepts only a known visible exact report ID and its own json flag', t => {
  const f = fixture(t);
  const before = f.snapshot();
  for (const [args, message] of [
    [[], /usage/i], [['visible', 'deleted'], /usage/i], [['visible', '--short'], /usage/i],
    [['visible', '--json', '--json'], /usage/i], [['visible', '--path', '../main.jsonl'], /usage/i],
    [['../jobs/' + f.id + '.jsonl'], /invalid|unknown report/i], [['deleted'], /unknown report/i],
    [[f.id], /unknown report/i], [['unknown'], /unknown report/i],
  ]) {
    const result = f.run(...args);
    assert.equal(result.status, 1, `${args}: ${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
  }
  assert.deepEqual(f.snapshot(), before);
});

const token = 'fixture-private-token';
async function liveFixture(t) {
  const f = fixture(t);
  const requests = [];
  const receipt = { ok: true, home: f.root, report: 'visible', source: 'saved-branch-outline', total: 3, omitted: 1, skippedFinal: true, entries: [
    { kind: 'assistant-message', at: '2026-01-01T00:00:00.000Z', tool: null },
    { kind: 'tool-call', at: null, tool: 'read' },
  ] };
  let respond = res => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(receipt));
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, home: req.headers['x-hobkin-home'], body: JSON.parse(body) });
    respond(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  mkdirSync(join(f.root, 'client'), { recursive: true });
  writeFileSync(join(f.root, 'client/host.json'), JSON.stringify({ pid: process.pid, token, port: server.address().port }), { mode: 0o600 });
  const alias = join(f.home, 'alias'); symlinkSync(f.root, alias);
  const run = (...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, 'reports', 'saved-run', ...args, '--home', alias], { cwd: f.root, env: { ...process.env, HOME: f.home, HOBKIN_HOME: f.root }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ stdout, stderr, status }));
  });
  return { ...f, run, requests, receipt, respond: fn => { respond = fn; } };
}

test('saved-run requests exact report through the canonical configured home and renders only the outline', async t => {
  const f = await liveFixture(t);
  const before = f.snapshot();
  const structured = await f.run('visible', '--json');
  assert.equal(structured.status, 0, structured.stderr);
  assert.deepEqual(JSON.parse(structured.stdout), f.receipt);
  const readable = await f.run('visible');
  assert.equal(readable.status, 0, readable.stderr);
  assert.match(readable.stdout, /assistant-message/);
  assert.match(readable.stdout, /tool-call.*read/);
  assert.match(readable.stdout, /1 omitted/);
  assert.match(readable.stdout, /final.*skip|skip.*final/i);
  assert.match(readable.stdout, /reports show visible/);
  assert.match(readable.stdout, /Saved run/);
  assert.doesNotMatch(readable.stdout + structured.stdout, /Private report marker|private-marker|fixture-private-token/);
  assert.deepEqual(f.requests, Array(2).fill({ method: 'POST', url: '/reports/saved-run', auth: `Bearer ${token}`, home: encodeURIComponent(f.root), body: { report: 'visible' } }));
  assert.deepEqual(f.snapshot(), before);
});

test('saved-run fails closed for unsupported, stale, mismatched, malformed and oversized projections', async t => {
  const f = await liveFixture(t);
  const before = f.snapshot();
  const rejects = [
    { ...f.receipt, home: '/another/home' },
    { ...f.receipt, report: 'another' },
    { ...f.receipt, source: 'transcript' },
    { ...f.receipt, total: 99 },
    { ...f.receipt, skippedFinal: 'no' },
    { ...f.receipt, privateError: token },
    { ...f.receipt, entries: [{ kind: 'tool-call', at: null, tool: 'read', args: token }], total: 1, omitted: 0 },
    { ...f.receipt, entries: [{ kind: 'tool-call', at: null, tool: '\u001b' }], total: 1, omitted: 0 },
    { ...f.receipt, entries: [{ kind: 'other', at: token, tool: null }], total: 1, omitted: 0 },
    { ...f.receipt, entries: Array(257).fill({ kind: 'other', at: null, tool: null }), total: 257, omitted: 0 },
  ];
  const replies = rejects.map(receipt => [200, JSON.stringify(receipt)]).concat([[404, token], [409, token], [200, 'x'.repeat(1000000)]]);
  for (const [status, body] of replies) {
    f.respond(res => res.writeHead(status, { 'Content-Type': 'application/json' }).end(body));
    const result = await f.run('visible', '--json');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Saved run.*visible|visible.*Saved run/i);
    assert.match(result.stderr, /human|window/i);
    assert.doesNotMatch(result.stderr, /fixture-private-token|another\/home|\x1b/);
  }
  assert.deepEqual(f.snapshot(), before);
});
