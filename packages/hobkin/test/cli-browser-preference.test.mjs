import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, lstatSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { initialize } from '../src/cli/config.mjs';
import { parseUiDrive } from '../src/cli/ui-drive.mjs';
import { SETTINGS_SECTION_LABELS } from '../src/cli/settings-window-client.mjs';
import { integrationInventoryHttp } from '../../../host/src/integration-inventory-http.ts';
import { focusMountedSettings } from '../../../ui/src/features/settings/section-navigation.ts';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const token = 'fixture-status-secret';
function snapshot(root, prefix = '') {
  return readdirSync(join(root, prefix)).sort().flatMap(name => {
    const path = join(prefix, name), file = join(root, path), stat = lstatSync(file);
    return [[path, stat.mode, stat.mtimeMs, stat.isDirectory() ? snapshot(root, path) : readFileSync(file).toString('base64')]];
  });
}
function run(root, ...args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [entry, ...args], { cwd: root, env: { ...process.env, HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: 'fixture-turn', HOBKIN_RUN: 'fixture-run', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    proc.stdout.on('data', chunk => { out += chunk; });
    proc.stderr.on('data', chunk => { err += chunk; });
    proc.on('error', reject);
    proc.on('close', status => resolve({ status, out, err }));
  });
}
function runIsolated(root, ...args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [entry, ...args], { cwd: root, env: { HOME: root, HOBKIN_HOME: root, PATH: process.env.PATH ?? '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 8000 });
    let out = '', err = '';
    proc.stdout.on('data', chunk => { out += chunk; });
    proc.stderr.on('data', chunk => { err += chunk; });
    proc.on('error', reject);
    proc.on('close', status => resolve({ status, out, err }));
  });
}
function mountedBrowserSection() {
  const state = { mounted: true, hidden: false, covered: false };
  let active = null, focusCalls = 0;
  const bounds = { top: 0, left: 0, right: 100, bottom: 100, height: 100 };
  const document = {
    hidden: false,
    hasFocus: () => true,
    defaultView: { innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    get activeElement() { return active; },
    querySelector: selector => selector === '[data-active-canvas-screen="settings"]' ? screen : null,
  };
  const root = {
    scrollTop: 0, isConnected: true, ownerDocument: document, parentElement: null,
    getClientRects: () => [bounds], getBoundingClientRect: () => bounds,
    matches: selector => state.covered && selector.includes('[inert]'),
    closest: selector => selector === '[data-settings-root]' || state.covered && selector.includes('[inert]') ? root : null,
    querySelectorAll: selector => selector === 'section[aria-label]' && state.mounted ? [target] : [],
  };
  const screen = {
    querySelectorAll: selector => selector === '[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]' ? [root] : [],
  };
  const target = {
    isConnected: true, ownerDocument: document, parentElement: root,
    getClientRects: () => state.hidden ? [] : [bounds], getBoundingClientRect: () => bounds,
    getAttribute: name => name === 'aria-label' ? 'Browser' : null,
    matches: () => false,
    closest: selector => selector === '[data-settings-root]' ? root : state.covered && selector.includes('[inert]') ? root : null,
    focus: () => { focusCalls++; active = target; },
  };
  const body = {};
  active = body;
  return {
    document,
    reset(mode) { state.mounted = mode !== 'absent'; state.hidden = mode === 'hidden'; state.covered = mode === 'covered'; active = body; focusCalls = 0; },
    focus() { return focusMountedSettings(document, 'browser'); },
    focusCalls: () => focusCalls,
    focusedTarget: () => active === target,
  };
}
function activateMigration(root) {
  const id = '123e4567-e89b-42d3-a456-426614174000', fingerprint = 'a'.repeat(64), data = join(root, 'migration', id, 'data');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const controlRoot = join(root, 'control'); mkdirSync(controlRoot, { mode: 0o700 });
  const migration = { id, destination: root, fingerprint }, shutdownReceipt = 'fixture-shutdown-receipt';
  writeFileSync(join(controlRoot, 'fence.json'), JSON.stringify({ version: 1, ...migration }), { mode: 0o600 });
  const validation = { errors: [], ownership: { shutdownReceipt }, artifacts: [], legacyFence: { controlRoot, migration } };
  const validationId = createHash('sha256').update(JSON.stringify(validation)).digest('hex');
  const active = { version: 2, directory: `migration/${id}/data`, migrationId: id, fingerprint, validationId };
  writeFileSync(join(root, 'active.json'), JSON.stringify(active), { mode: 0o600 });
  writeFileSync(join(root, 'migration', 'journal.json'), JSON.stringify({ version: 1, phase: 'verified', id, activation: active, manifest: { fingerprint }, validation: { ...validation, id: validationId }, fence: { validationId, shutdownReceipt } }), { mode: 0o600 });
  return data;
}

test('user handoff addresses the existing Browser Settings section, not a window preference write', () => {
  assert.deepEqual(parseUiDrive('open', ['settings', '--section', 'browser']).action, { kind: 'open-settings', section: 'browser' });
  assert.equal(SETTINGS_SECTION_LABELS.browser, 'Browser');
  const source = path => readFileSync(new URL(`../../../ui/src/features/settings/${path}`, import.meta.url), 'utf8');
  assert.match(source('SettingsScreen.tsx'), /<BrowserTile\s*\/>/);
  assert.match(source('SettingsScreen.tsx'), /<section aria-label=\{name\} tabIndex=\{-1\}/);
  assert.match(source('BrowserTile.tsx'), /<Tile name="Browser"/);
  assert.match(source('BrowserTile.tsx'), /Use native Hobkin browser/);
  assert.match(source('BrowserTile.tsx'), /checked=\{on === true\}/);
  assert.match(source('BrowserTile.tsx'), /onCheckedChange=\{\(next\) => void useNativeBrowser\.getState\(\)\.turn\(next\)\}/);
});

test('real open-settings command focuses the mounted Browser tile and fails closed when it cannot be focused', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-browser-settings-open-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'client'));
  const page = mountedBrowserSection();
  const token = 'fixture-browser-settings-token';
  const requests = [], unexpected = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const request = { method: req.method, url: req.url, authorization: req.headers.authorization, home: req.headers['x-hobkin-home'], body: JSON.parse(text) };
    if (req.method !== 'POST' || req.url !== '/ui/run') {
      unexpected.push(req.url);
      res.writeHead(404).end();
      return;
    }
    requests.push(request);
    const action = request.body.action;
    const focused = action?.kind === 'open-settings' && action.section === 'browser' && page.focus();
    const view = focused
      ? { screen: 'settings', revision: 1, visible: true, focus: 'screen', overlay: null, selection: null, settings: { kind: 'open-settings', status: 'applied', section: 'browser' } }
      : { screen: 'unavailable', revision: 1, visible: false, focus: null, overlay: null, selection: null, settings: { kind: 'open-settings', status: 'unavailable' } };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, windowId: 'fixture-window', home: root, view }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: server.address().port, token }));
  const before = snapshot(root);

  for (const mode of ['visible', 'hidden', 'absent', 'covered']) {
    page.reset(mode);
    const result = await runIsolated(root, 'open', 'settings', '--section', 'browser', '--json');
    if (mode === 'visible') {
      assert.equal(result.status, 0, result.err);
      assert.deepEqual(JSON.parse(result.out).view.settings, { kind: 'open-settings', status: 'applied', section: 'browser' });
      assert.equal(page.focusedTarget(), true, 'the Browser section, not the switch, owns focus');
      assert.equal(page.focusCalls(), 1);
    } else {
      assert.notEqual(result.status, 0, `${mode} target must not acknowledge focus`);
      assert.match(result.err, /did not acknowledge opening Settings/);
      assert.equal(page.focusedTarget(), false, `${mode} target must not be focused`);
      assert.equal(page.focusCalls(), 0);
    }
    assert.doesNotMatch(result.out + result.err, /fixture-browser-settings-token/);
    assert.deepEqual(snapshot(root), before, 'opening Settings writes no preference or home state');
  }

  assert.equal(requests.length, 4);
  assert.ok(requests.every(request => request.body.v === 1 && JSON.stringify(request.body.action) === JSON.stringify({ kind: 'open-settings', section: 'browser' })));
  assert.ok(requests.every(request => request.method === 'POST' && request.url === '/ui/run' && request.authorization === `Bearer ${token}` && request.home === encodeURIComponent(root)));
  assert.deepEqual(unexpected, [], 'no settings write, restart, agent, provider, browser or OS-permission endpoint is contacted');
});

for (const migrated of [false, true]) test(`real CLI status: saved preference and authenticated read-only catalog (${migrated ? 'migrated' : 'ordinary'} home)`, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-browser-preference-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = migrated ? activateMigration(root) : root;
  const config = initialize(data, { cwd: root });
  const file = join(data, 'config.json');
  let catalog = [], live = true, expectedRequests = 0, browserGuidance;
  const requests = [];
  const serve = integrationInventoryHttp(token, () => root, () => live ? { catalog, browserGuidance, epoch: 'fixture-owner', reviewedScreens: [], details: catalog.map(({ id, running }) => ({ id, paused: !running, external: false, declaredScreens: [], commands: [], workflowFolder: false })) } : null);
  const server = createServer((req, res) => { requests.push([req.method, req.url]); if (!serve(req, res)) res.writeHead(404).end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  async function status(saved, integrationState, integrationRunning, hasHost = false, guidance = 'unknown') {
    const before = snapshot(root);
    const { status: code, out, err } = await run(root, 'browser', 'preference', 'status', '--json');
    assert.equal(code, 0, err);
    const receipt = JSON.parse(out);
    assert.equal(receipt.saved, saved); assert.equal(receipt.integrationState, integrationState); assert.equal(receipt.integrationRunning, integrationRunning);
    assert.equal(receipt.currentMainGuidance, guidance);
    assert.equal(receipt.currentTurnTools, 'not observed'); assert.equal(receipt.currentTurnAdmission, 'not observed');
    assert.match(receipt.handoff, /Use native Hobkin browser/); assert.match(receipt.meaning, /do not establish current-turn tool admission/);
    assert.doesNotMatch(out + err, /fixture-status-secret|fixture-turn|fixture-run/);
    assert.deepEqual(snapshot(root), before);
    if (hasHost) ++expectedRequests;
    assert.deepEqual(requests, Array.from({ length: expectedRequests }, () => ['GET', '/integrations/list']));
  }
  await status(false, 'unknown', 'unknown');
  writeFileSync(file, JSON.stringify({ ...config, nativeBrowser: { enabled: true } }));
  await status(true, 'unknown', 'unknown');
  mkdirSync(join(root, 'client'));
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: server.address().port, token }));
  catalog = [{ id: 'browser', name: 'Browser', running: true }];
  browserGuidance = 'default';
  await status(true, 'running', true, true, 'default');
  catalog = [{ id: 'browser', name: 'Browser', running: false }];
  await status(true, 'paused', false, true, 'default');
  browserGuidance = undefined;
  await status(true, 'paused', false, true);
  browserGuidance = 'native';
  await status(true, 'paused', false, true, 'native');
  browserGuidance = undefined;
  writeFileSync(file, JSON.stringify({ ...config, nativeBrowser: { enabled: false } }));
  await status(false, 'paused', false, true);
  writeFileSync(file, JSON.stringify({ ...config, nativeBrowser: { enabled: 'invalid' } }));
  await status('unknown', 'paused', false, true);
  writeFileSync(file, '{unreadable');
  await status('unknown', 'paused', false, true);
  catalog = [];
  await status('unknown', 'absent', false, true);
  live = false;
  await status('unknown', 'unknown', 'unknown', true);
  live = true;
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: server.address().port, token: 'incorrect-token' }));
  await status('unknown', 'unknown', 'unknown', true);
  rmSync(join(root, 'client', 'host.json'));
  await status('unknown', 'unknown', 'unknown');
  if (migrated) {
    writeFileSync(join(root, 'active.json'), '{broken');
    writeFileSync(file, JSON.stringify({ ...config, nativeBrowser: { enabled: true } }));
    await status('unknown', 'unknown', 'unknown');
  }
  const before = snapshot(root);
  const human = await run(root, 'browser', 'preference', 'status');
  assert.equal(human.status, 0, human.err);
  assert.match(human.out, /Saved agent native Canvas browser opt-in: Unknown/);
  assert.match(human.out, /Browser integration: unknown/);
  assert.match(human.out, /Current turn tools offered\/admitted: not observed/);
  assert.match(human.out, /open settings --section browser/);
  assert.deepEqual(snapshot(root), before);
});
