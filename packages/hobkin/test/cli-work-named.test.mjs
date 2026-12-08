import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArguments } from '../src/cli/main.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const token = 'fixture-secret-work-token';
const at = '2026-02-03T04:05:06.000Z';
const generation = 'fixture-generation';
const row = { key: 'item:demo:item42', kind: 'item', slug: 'demo', project: 'Demo', item: 'item42', title: 'Test only', grade: 'P1', why: null, waiting: null, skipped: false, picked: true, tokens: null, paused: false, actions: ['now', 'run', 'skip'], issue: null, pr: null };
const workload = { agents: 2, autoPick: false, changesADay: null, dailyTokens: 100000000, hours: null, shipFirst: true, shipFirstAt: 8, reviewOnFinish: false, reviewPulls: 'none' };

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-work-named-')));
  mkdirSync(join(root, 'client'));
  const requests = [];
  const settings = { failure: null };
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const url = new URL(req.url);
    const body = req.method === 'POST' ? await req.json() : null;
    requests.push({ path: url.pathname, project: url.searchParams.get('project'), method: req.method, auth: req.headers.get('authorization'), home: req.headers.get('x-hobkin-home'), body });
    if (settings.failure && body?.preview === false) return settings.failure();
    const base = { ok: true, home: root };
    if (url.pathname === '/work/queue') return Response.json({ ...base, epoch: 'fixture-owner', enabled: false, project: url.searchParams.get('project'), rows: [row], queued: 1, previewKeys: [row.key], projects: [{ slug: 'demo', name: 'Demo', paused: false }], response: null });
    if (url.pathname === '/work/workload') return Response.json({ ...base, epoch: 'fixture-owner', enabled: false, agents: 2, agentsAllowed: 2, maxAgents: 100, agentsHeld: null, dailyTokens: 100000000, tokensToday: 0, held: 'Work is off.', forecast: null, workload, allowance: { at, limit: 100000000, proposed: 200000000, used: 100000000 }, holding: { kind: 'off', until: null, line: 'Work is off.' } });
    if (url.pathname === '/work/control') return Response.json({ ...base, action: body.action, preview: body.preview, generation, status: body.preview ? 'preview' : body.action === 'start-now' ? 'held' : body.action === 'run-next' ? 'queued' : body.action === 'cancel' ? 'cancel-requested' : 'updated', ...(!body.preview && body.action === 'start-now' ? { reason: 'Work mode is off.' } : {}) });
    return new Response('', { status: 404 });
  } });
  const hostFile = join(root, 'client', 'host.json');
  writeFileSync(hostFile, JSON.stringify({ port: server.port, token }));
  t.after(() => { server.stop(true); rmSync(root, { recursive: true, force: true }); });
  const run = (...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, 'work', ...args, '--home', root], { cwd: root, env: { ...process.env, HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
  return { root, requests, run, hostFile, settings };
}

function success(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

test('named queue/read commands are exact and non-mutating; legacy queue remains an offline read', async t => {
  const { run, requests, root } = fixture(t);
  const listed = success(await run('queue', '--details', '--project', 'demo'));
  assert.deepEqual(listed.rows, [row]);
  assert.equal(listed.enabled, false);
  assert.deepEqual(success(await run('queue-row', row.key)).row, row);
  assert.notEqual((await run('queue-row', 'item')).status, 0);
  assert.deepEqual(success(await run('workload', 'show')).workload, workload);
  assert.equal(success(await run('workload', 'show')).allowance.at, at);
  assert.deepEqual(requests.map(({ path, project, body }) => ({ path, project, body })), [
    { path: '/work/queue', project: 'demo', body: null }, ...Array(2).fill({ path: '/work/queue', project: null, body: null }), ...Array(2).fill({ path: '/work/workload', project: null, body: null }),
  ]);
  assert.ok(requests.every(r => r.auth === `Bearer ${token}` && r.home === encodeURIComponent(root) && r.method === 'GET'));
  assert.equal(existsSync(join(root, 'work', 'mode.json')), false);
  const count = requests.length;
  await run('queue');
  assert.equal(requests.length, count);
});

test('named control distinguishes preview, now, next, settings and pinned answers', async t => {
  const { run, requests } = fixture(t);
  const preview = success(await run('start-now', row.key, '--preview'));
  assert.equal(preview.status, 'preview');
  assert.equal(requests.length, 1);
  assert.equal(success(await run('start-now', row.key)).status, 'held');
  assert.equal(success(await run('trigger', '--row', row.key)).status, 'queued');
  assert.equal(success(await run('workload', 'set', 'hours', '22:00-06:00')).status, 'updated');
  assert.equal(success(await run('allow', '--request-at', at, 'no')).status, 'updated');
  assert.equal(success(await run('later', '--row', row.key)).status, 'updated');
  assert.equal(success(await run('back', '--row', row.key)).status, 'updated');
  assert.equal(success(await run('cancel', '--run', 'run-id')).status, 'cancel-requested');
  const sent = requests.map(r => r.body);
  assert.deepEqual(sent[0], { v: 1, action: 'start-now', row: row.key, preview: true });
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(sent[2], { ...sent[1], preview: false, generation });
  assert.equal(sent[3].action, 'run-next');
  assert.deepEqual(sent[5].value, { from: '22:00', to: '06:00' });
  assert.deepEqual(sent[7], { v: 1, action: 'allow', requestAt: at, accept: false, preview: true });
  assert.deepEqual(sent[9], { v: 1, action: 'skip', row: row.key, preview: true });
  assert.deepEqual(sent[11], { v: 1, action: 'back', row: row.key, preview: true });
  assert.deepEqual(sent[13], { v: 1, action: 'cancel', run: 'run-id', preview: true });
  for (let n = 1; n < sent.length; n += 2) assert.deepEqual(sent[n+1], { ...sent[n], preview: false, generation });
});

test('invalid, stale, repeated and offline control requests fail without automatic retry or secrets', async t => {
  const { run, requests, hostFile, settings } = fixture(t);
  for (const args of [['workload', 'set', 'agents', '101'], ['workload', 'set', 'hours', '24:00-07:00'], ['workload', 'set', 'hours', '09:00-09:00'], ['workload', 'set', 'shipFirst', 'true'], ['workload', 'set', 'changesADay', '0'], ['allow', '--request-at', 'tomorrow', 'yes'], ['trigger', '--row', row.key, '--preview', '--preview']]) assert.notEqual((await run(...args)).status, 0, args.join(' '));
  assert.equal(requests.length, 0);
  settings.failure = () => Response.json({ ok: false, error: { code: 'stale', message: token } }, { status: 409 });
  for (let n = 0; n < 2; n++) {
    const result = await run('allow', '--request-at', at, 'yes');
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /stale/i);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(token));
    assert.equal(requests.length, (n+1)*2);
  }
  settings.failure = () => new Response('malformed');
  const unknown = await run('start-now', row.key);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stdout + unknown.stderr, /unconfirmed.*no retry/i);
  assert.equal(requests.length, 6);
  rmSync(hostFile);
  const result = await run('start-now', row.key);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /not running/);
  assert.equal(requests.length, 6);
});

test('legacy Work --state, --brief, --goal and --auto flags remain parsed in their existing grammar', () => {
  assert.equal(parseArguments(['work', 'projects', '--state', 'chosen']).state, 'chosen');
  const add = parseArguments(['work', 'add', 'item', 'project', 'Title', '--brief', 'A brief']);
  assert.deepEqual(add.args, ['add', 'item', 'project', 'Title']);
  assert.equal(add.brief, 'A brief');
  assert.deepEqual(parseArguments(['work', 'add', 'project', '/tmp/folder', '--goal']).args, ['add', 'project', '/tmp/folder', '--goal']);
  assert.deepEqual(parseArguments(['work', 'start', '--auto', '/tmp/folder']).args, ['start', '--auto', '/tmp/folder']);
});
