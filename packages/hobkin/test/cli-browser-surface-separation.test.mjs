import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import test from 'node:test';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const token = 'fixture-browser-surface-token';
const owner = 'durable:89abcdef';
const chromeRevision = 'b'.repeat(32);
const canvasRevision = 'c'.repeat(32);
const browserChromeControls = ['address', 'password', 'file', 'permissions', 'dismiss-choices', 'dismiss-status'];
const canvasControls = ['reload', 'save', 'close', 'external', 'saved-open', 'fallback', 'back', 'forward', 'release', 'take'];
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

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

test('public UI, owner-bound toolbar, and page commands stay in separate inert routes', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-browser-surfaces-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const requests = [];
  const respond = (res, body, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : null;
    const fixtureHome = req.headers['x-hobkin-home'] ? decodeURIComponent(req.headers['x-hobkin-home']) : null;
    requests.push({ method: req.method, path: req.url, authorization: req.headers.authorization, fixtureHome, body });

    if (req.method === 'POST' && req.url === '/ui/run' && req.headers.authorization === `Bearer ${token}` && fixtureHome === home) {
      const action = body?.action;
      const envelope = view => ({ ok: true, windowId: 'fixture-native-window', home, view });
      if (body?.v === 1 && exactKeys(action, ['kind', 'op', 'target', 'id', 'pane']) && action.kind === 'shell' && action.op === 'open-target' && action.target === 'canvas' && action.id === owner && action.pane === 'canvas') {
        respond(res, envelope({
          screen: 'agent', revision: 7, visible: true, focus: 'canvas', overlay: null, selection: owner,
          selectedEntity: { kind: 'canvas', id: owner },
        }));
        return;
      }
      const browserStatus = body?.v === 1 && exactKeys(action, ['kind', 'op', 'owner']) && action.kind === 'browser-chrome' && action.op === 'status' && action.owner === owner;
      const browserHandoff = body?.v === 1 && exactKeys(action, ['kind', 'op', 'owner', 'control', 'revision']) && action.kind === 'browser-chrome' && action.op === 'handoff' && action.owner === owner && ['address', 'password'].includes(action.control) && action.revision === chromeRevision;
      if (browserStatus || browserHandoff) {
        const controls = browserChromeControls.map(id => ({
          id,
          state: id === 'address' ? 'focus' : id === 'password' ? 'human-only' : ['dismiss-choices', 'dismiss-status'].includes(id) ? 'dismiss-only' : 'unavailable',
        }));
        const receipt = action.op === 'status' ? null : {
          control: action.control,
          status: action.control === 'address' ? 'focused-for-human' : 'human-handoff',
        };
        respond(res, envelope({
          screen: 'agent', revision: 8, visible: true, focus: null, overlay: null, selection: owner,
          browserChrome: { owner, revision: chromeRevision, controls, receipt },
        }));
        return;
      }
      if (body?.v === 1 && exactKeys(action, ['kind', 'op', 'owner', 'control', 'revision']) && action.kind === 'canvas-toolbar' && action.owner === owner && action.op === 'action' && action.control === 'external' && action.revision === canvasRevision) {
        const controls = canvasControls.map(id => ({ id, state: id === 'external' ? 'handoff' : 'unavailable' }));
        respond(res, envelope({
          screen: 'agent', revision: 9, visible: true, overlay: null, focus: null, selection: owner,
          canvasToolbar: { owner, revision: canvasRevision, controls, receipt: { control: 'external', status: 'human-handoff' } },
        }));
        return;
      }
      respond(res, { ok: false, error: { code: 'unavailable', message: 'No preconfigured fixture action matched.' } }, 409);
      return;
    }
    if (req.method === 'POST' && req.url === '/browser/run' && req.headers.authorization === `Bearer ${token}` && JSON.stringify(body) === JSON.stringify({
      input: { target: 'canvas', do: 'read', what: 'text' }, hobkin: '89abcdef',
    })) {
      respond(res, { ok: true, text: 'fixture page text only' });
      return;
    }
    respond(res, { ok: false, error: 'Unexpected fixture route' }, 404);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  mkdirSync(join(home, 'client'), { mode: 0o700 });
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: server.address().port, token }), { mode: 0o600 });

  const focus = await run(home, 'canvas', 'focus', '--owner', owner, '--pane', 'canvas', '--json');
  assert.equal(focus.status, 0, focus.err);
  assert.equal(JSON.parse(focus.out).view.focus, 'canvas');
  assert.equal(JSON.parse(focus.out).view.selection, owner);
  assert.deepEqual(requests[0].body, { v: 1, action: { kind: 'shell', op: 'open-target', target: 'canvas', id: owner, pane: 'canvas' } });

  const address = await run(home, 'browser', '--hobkin', '89abcdef', 'toolbar', 'address', '--json');
  assert.equal(address.status, 0, address.err);
  const addressReceipt = JSON.parse(address.out);
  assert.equal(addressReceipt.view.browserChrome.owner, owner);
  assert.deepEqual(addressReceipt.view.browserChrome.receipt, { control: 'address', status: 'focused-for-human' });
  assert.deepEqual(requests.slice(1, 3).map(request => request.body.action), [
    { kind: 'browser-chrome', op: 'status', owner },
    { kind: 'browser-chrome', op: 'handoff', owner, control: 'address', revision: chromeRevision },
  ]);

  const password = await run(home, 'browser', '--hobkin', '89abcdef', 'toolbar', 'password', '--json');
  assert.equal(password.status, 0, password.err);
  const passwordReceipt = JSON.parse(password.out);
  assert.equal(passwordReceipt.view.browserChrome.owner, owner);
  assert.deepEqual(passwordReceipt.view.browserChrome.receipt, { control: 'password', status: 'human-handoff' });
  assert.deepEqual(requests.slice(3, 5).map(request => request.body.action), [
    { kind: 'browser-chrome', op: 'status', owner },
    { kind: 'browser-chrome', op: 'handoff', owner, control: 'password', revision: chromeRevision },
  ]);

  for (const control of ['file', 'permissions']) {
    const unavailable = await run(home, 'browser', '--hobkin', '89abcdef', 'toolbar', control);
    assert.equal(unavailable.status, 0, unavailable.err);
    assert.match(unavailable.out, new RegExp(`${control}: unavailable`));
    assert.match(unavailable.out, /File and permission controls are not exposed/);
    assert.match(unavailable.out, /Their presence has not been verified/);
  }
  assert.deepEqual(requests.slice(5, 7).map(request => request.body.action), [
    { kind: 'browser-chrome', op: 'status', owner },
    { kind: 'browser-chrome', op: 'status', owner },
  ]);

  const external = await run(home, 'canvas', 'action', '--owner', owner, '--control', 'external', '--revision', canvasRevision);
  assert.equal(external.status, 0, external.err);
  assert.match(external.out, new RegExp(`Canvas: ${owner} revision ${canvasRevision}`));
  assert.match(external.out, /external: human-handoff.*use the visible button yourself; nothing opened/i);
  assert.deepEqual(requests[7].body, { v: 1, action: { kind: 'canvas-toolbar', op: 'action', owner, control: 'external', revision: canvasRevision } });

  const page = await run(home, 'browser', '--hobkin', '89abcdef', 'read', '--text');
  assert.equal(page.status, 0, page.err);
  assert.equal(page.out, 'fixture page text only\n');
  assert.equal(requests[8].path, '/browser/run');
  assert.deepEqual(requests[8].body, { hobkin: '89abcdef', input: { target: 'canvas', do: 'read', what: 'text' } });
  assert.deepEqual(requests.map(request => request.path), [
    '/ui/run', '/ui/run', '/ui/run', '/ui/run', '/ui/run', '/ui/run', '/ui/run', '/ui/run', '/browser/run',
  ]);
  assert.ok(requests.every(request => request.authorization === `Bearer ${token}`));
});
