import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { exchange, sshArguments } from '../src/cli/native-mac/ssh.mjs';
import { deliver } from '../src/cli/native-mac/delivery.mjs';

const peer = '5'.repeat(64), mac = { name: 'example', destination: 'lab@fixture.local', peer };
const request = { v: 1, op: 'start', key: 'a'.repeat(64), thread: randomUUID(), turn: 1, revision: 'b'.repeat(40), text: 'user brief',
  model: 'gemini-4-neon-high', effort: 'default', relativeCwd: '.', projection: { sha256: 'c'.repeat(64), omitted: 1 } };
const payload = bytes => ({ data: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iVzcAAAAASUVORK5CYII=', 'base64');
function success() {
  return { v: 1, key: request.key, thread: request.thread, turn: 1, revision: request.revision, status: 'ok',
    text: 'Verified. [page.png](file:///Users/worker/project/.hobkin-evidence/page.png)', durationMs: 1432, sessionId: randomUUID(), omitted: 1,
    model: request.model, effort: request.effort, relativeCwd: '.', projection: request.projection.sha256,
    usage: { input_tokens: 43, output_tokens: 12, cache_read_tokens: 17, thinking_tokens: 3, total_tokens: 72 },
    evidence: [{ name: 'page.png', ...payload(png) }], changes: [
      { path: 'src/new file.ts', kind: 'added', mode: '100644', ...payload(Buffer.from('a change')) },
      { path: 'removed.txt', kind: 'deleted', mode: '100644', ...payload(Buffer.alloc(0)) }] };
}
function downloads(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'native-return-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'Downloads')); return home;
}
test('private automatic return includes reviewed changes, exact revision, evidence and measured usage', t => {
  const home = downloads(t), response = success();
  const result = deliver(home, mac, request, response);
  assert.equal(result.status, 'completed');
  assert.ok(result.text.includes('Verified.') && result.text.includes('72') && result.text.includes('1.43'));
  const folder = result.nativeMac.folder;
  assert.ok(result.text.includes(folder));
  assert.match(result.text, /43 input · 12 output · 17 cached/);
  assert.doesNotMatch(result.text, /file:\/\/\/Users\/worker/);
  assert.equal(lstatSync(folder).mode & 0o777, 0o700);
  assert.deepEqual(readFileSync(join(folder, 'evidence/page.png')), png);
  assert.equal(readFileSync(join(folder, 'changes/src/new file.ts'), 'utf8'), 'a change');
  assert.equal(lstatSync(join(folder, 'changes/src/new file.ts')).mode & 0o777, 0o600);
  assert.equal(existsSync(join(folder, 'changes/removed.txt')), false);
  const manifest = JSON.parse(readFileSync(join(folder, 'receipt.json')));
  assert.equal(manifest.revision, request.revision);
  assert.equal(manifest.changes[1].kind, 'deleted');
  assert.deepEqual(manifest.usage, response.usage);
  assert.ok(!JSON.stringify(manifest).includes(request.text));
});

test('a workspace result never claims a local revision, a project diff or a different kind of grant', t => {
  const home = downloads(t);
  const homeRequest = { ...request, macHome: true, revision: null, projection: null };
  const ok = { ...success(), macHome: true, revision: null, projection: null, omitted: 0, changes: [] };
  const delivered = deliver(home, mac, homeRequest, ok);
  assert.equal(delivered.status, 'completed');
  assert.equal(delivered.nativeMac.workspace, '~/Projects');
  assert.match(delivered.nativeMac.folder, /Hobkin-example-Projects-/);
  assert.match(delivered.text, /~\/Projects/);
  for (const diff of [{ macHome: undefined }, { revision: request.revision }, { projection: request.projection.sha256 },
    { omitted: 1 }, { changes: success().changes }]) {
    assert.throws(() => deliver(home, mac, homeRequest, { ...ok, ...diff }));
  }
  assert.throws(() => deliver(home, mac, request, { ...success(), macHome: true }));
});

test('stale, dangerous or corrupt return never publishes a partial delivery', t => {
  const home = downloads(t);
  for (const mutate of [r => r.key = 'b'.repeat(64), r => r.revision = 'a'.repeat(40), r => r.sessionId = 'other',
    r => r.model = 'gemini-other', r => r.effort = 'low', r => r.relativeCwd = 'other',
    r => r.projection = 'd'.repeat(64), r => r.omitted = 0,
    r => r.evidence[0].sha256 = '0'.repeat(64), r => r.changes[1].path = '../escaped', r => r.changes[0].path = '.env',
    r => r.changes[0].path = '.git/config', r => r.changes[0].kind = 'deleted', r => r.evidence[0].name = 'page.txt',
    r => r.evidence.push({ ...r.evidence[0], name: 'PAGE.PNG' }), r => r.usage.input_tokens = -1,
    r => Object.assign(r.evidence[0], payload(Buffer.from('not a png')))]) {
    const response = success(); mutate(response);
    assert.throws(() => deliver(home, mac, request, response));
  }
  assert.deepEqual(readdirSync(join(home, 'Downloads')), []);
});

function peerProcess(greeting, body) {
  return spawn(process.execPath, ['-e', `console.log(${JSON.stringify(greeting)}); process.stdin.once('data', d => { ${body} });`], { stdio: ['pipe', 'pipe', 'pipe'] });
}
test('strict SSH and a live identity check precede sending even the first byte', async () => {
  const args = sshArguments(mac.destination, 'fixed program');
  for (const field of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'ForwardAgent=no', 'ClearAllForwardings=yes']) assert.ok(args.includes(field));
  assert.equal(args.some(arg => arg.includes(request.text)), false);
  assert.throws(() => sshArguments('-oProxyCommand=x', 'x'));
  let writes = 0;
  await assert.rejects(exchange(peerProcess('x'.repeat(64), 'process.exit(2)'), peer, () => { writes++; return request; }), /identity/);
  assert.equal(writes, 0);
  const answer = await exchange(peerProcess(peer, 'console.log(JSON.stringify(JSON.parse(d).key));process.exit(0)'), peer, () => { writes++; return request; });
  assert.equal(answer, request.key); assert.equal(writes, 1);
});

test('a stop on the authenticated channel waits for a reply; a broken connection is not cancellation', async () => {
  const controller = new AbortController();
  const child = peerProcess(peer, `if (d.toString().includes('cancel')) process.exit(3);process.stdin.on('data', b => { if (b.toString().trim()==='cancel') {console.log('{"status":"stopped"}');process.exit(0)} });console.error('ready')`);
  child.stderr.once('data', () => controller.abort());
  const result = await exchange(child, peer, () => request, controller.signal);
  assert.equal(result.status, 'stopped');
  await assert.rejects(exchange(peerProcess(peer, 'process.exit(255)'), peer, () => request), /unconfirmed/);
});
