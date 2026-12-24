import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync, symlinkSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
const token = 'fixture-secret-token';
const view = { screen: 'home', revision: 1, visible: true, focus: 'chat', overlay: null, selection: null, controls: [{ ref: 'home', role: 'button', label: 'Home', disabled: false }] };
const screens = ['home', 'reports', 'routines', 'actions', 'reviews', 'work', 'settings', 'integrations'];

function fixture(t, handler) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-ui-drive-')));
  mkdirSync(join(root, 'client'));
  const requests = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const body = await req.json();
    requests.push({ url: new URL(req.url).pathname, method: req.method, authorization: req.headers.get('authorization'), home: req.headers.get('x-hobkin-home'), body });
    return handler ? handler(req, body, root) : Response.json({ ok: true, windowId: 'fixture-window', home: root, view: { ...view, screen: body.action.screen ?? view.screen } });
  } });
  t.after(() => { server.stop(true); rmSync(root, { recursive: true, force: true }); });
  const hostFile = join(root, 'client', 'host.json');
  const configure = address => writeFileSync(hostFile, JSON.stringify(address));
  configure({ port: server.port, token });
  const run = (...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { cwd: root, env: { ...process.env, HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
  return { root, run, requests, configure, hostFile, server };
}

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

test('public CLI sends only versioned UI actions to selected home; human and JSON formats', async t => {
  const { run, root, requests } = fixture(t);
  const observed = await run('ui', 'state', '--json', '--home', root);
  assert.equal(observed.status, 0, observed.stderr);
  assert.deepEqual(JSON.parse(observed.stdout), { ok: true, windowId: 'fixture-window', home: root, view });
  const reading = await run('ui', 'read', '--within', 'view/home?1');
  assert.equal(reading.status, 0, reading.stderr);
  assert.match(reading.stdout, /home/i);
  assert.match(reading.stdout, /Home/);
  for (const screen of screens) {
    const opened = await run('open', screen, '--json');
    assert.equal(opened.status, 0, opened.stderr);
    assert.equal(JSON.parse(opened.stdout).view.screen, screen);
  }
  assert.deepEqual(requests, [{ kind: 'state' }, { kind: 'read', within: 'view/home?1' }, ...screens.map(screen => ({ kind: 'open', screen }))].map(action => ({ url: '/ui/run', method: 'POST', authorization: `Bearer ${token}`, home: encodeURIComponent(root), body: { v: 1, action } })));
});

test('public CLI click relays only a ref and returns an acknowledged safe navigation result', async t => {
  let observedView = { ...view, screen: 'reports' };
  const { root, run, requests } = fixture(t, (_req, _body, root) => Response.json({ ok: true, windowId: 'fixture-window', home: root, view: observedView }));
  const ref = 'route/ref?one'.padEnd(256, '!');
  const clicked = await run('ui', 'click', ref, '--json', '--home', root);
  assert.equal(clicked.status, 0, clicked.stderr);
  assert.deepEqual(JSON.parse(clicked.stdout), { ok: true, windowId: 'fixture-window', home: root, view: observedView });
  const human = await run('ui', 'click', 'home');
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /reports.*visible/i);
  for (const malformed of [
    { ...view, visible: false }, { ...view, overlay: 'dialog' }, { ...view, screen: 'private' }, { ...view, revision: -1 },
    { ...view, extra: 'secret' }, { ...view, controls: [{ ref: 'a', role: 'button', label: ' ', disabled: false }] },
    { ...view, controls: [view.controls[0], view.controls[0]] },
  ]) {
    observedView = malformed;
    const result = await run('ui', 'click', 'ref', '--json');
    assert.notEqual(result.status, 0, JSON.stringify(malformed));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /visible|overlay|receipt|destination/i);
  }
  assert.deepEqual(requests.map(request => request.body), [ref, 'home', ...Array(7).fill('ref')].map(ref => ({ v: 1, action: { kind: 'click', ref } })));
});

test('verified migrated homes discover the host at the outer root and send that root in the home header', async t => {
  const { root, run, requests } = fixture(t);
  const dataRoot = activateMigration(root);
  assert.notEqual(dataRoot, root);
  const opened = await run('open', 'home', '--json', '--home', root);
  assert.equal(opened.status, 0, opened.stderr);
  assert.equal(JSON.parse(opened.stdout).home, root);
  assert.deepEqual(requests.map(request => ({ home: request.home, body: request.body })), [{
    home: encodeURIComponent(root), body: { v: 1, action: { kind: 'open', screen: 'home' } },
  }]);
});

test('help requires no host and rejects unsupported commands or operands before any HTTP request', { timeout: 15000 }, async t => {
  const { run, requests } = fixture(t);
  for (const args of [['--help'], ['ui', '--help'], ['ui', 'click', '--help'], ['open', '--help']]) {
    const result = await run(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /ui|open/);
    if (args[0] === 'ui') assert.match(result.stdout, /ui click REF.*navigation-only/);
  }
  for (const args of [['ui'], ['ui', 'click'], ['ui', 'click', '--json'], ['ui', 'click', 'bad\n'], ['ui', 'click', 'a'.repeat(257)], ['ui', 'click', 'ref', 'home'], ['ui', 'click', 'ref', '--within', 'another'], ['ui', 'click', 'ref', '--json', '--json'], ['ui', 'state', '--within', 'home'], ['ui', 'state', 'extra'], ['ui', 'state', '--plain'], ['ui', 'read', '--within'], ['ui', 'read', '--within', 'invalid ref'], ['ui', 'read', '--within', 'a'.repeat(257)], ['ui', 'read', '--unknown'], ['ui', 'read', '--within', 'a', '--within', 'b'], ['open', 'canvas'], ['open', 'home', 'extra'], ['open', 'home', '--title', 'x']]) {
    const result = await run(...args);
    assert.notEqual(result.status, 0, args.join(' '));
  }
  assert.deepEqual(requests, []);
});

test('open requires a visible matching receipt; state and read may report a hidden view', async t => {
  let observedView = { ...view, visible: false, controls: [] };
  const { root, run } = fixture(t, (_req, _body, root) => Response.json({ ok: true, windowId: 'fixture-window', home: root, view: observedView }));

  const hiddenOpen = await run('open', 'home', '--json');
  assert.notEqual(hiddenOpen.status, 0);
  assert.match(hiddenOpen.stderr, /visible/i);

  observedView = { ...view, screen: 'reports' };
  const wrongScreen = await run('open', 'home', '--json');
  assert.notEqual(wrongScreen.status, 0);
  assert.match(wrongScreen.stderr, /requested screen/i);

  observedView = { screen: view.screen, revision: view.revision, visible: false, focus: view.focus, overlay: view.overlay, selection: view.selection };
  const state = await run('ui', 'state', '--json');
  assert.equal(state.status, 0, state.stderr);
  assert.equal(JSON.parse(state.stdout).view.visible, false);

  const missingControls = await run('ui', 'read', '--json');
  assert.notEqual(missingControls.status, 0);
  assert.match(missingControls.stderr, /invalid UI receipt/i);

  observedView = { ...view, visible: false, controls: [] };
  const read = await run('ui', 'read', '--json');
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout).view.controls, []);
  assert.equal(JSON.parse(read.stdout).view.visible, false);
});

test('missing or malformed host record fails safely without requesting or disclosing credentials', async t => {
  const { run, hostFile, configure, requests } = fixture(t);
  rmSync(hostFile);
  for (const address of [null, { port: 0, token }, { port: 65536, token }, { port: 4, token: 'bad\r\nsecret' }, { port: 4, token: '' }]) {
    if (address) configure(address);
    const result = await run('ui', 'state', '--json');
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stderr + result.stdout, /fixture-secret-token|bad[\r\n]+secret/);
  }
  assert.deepEqual(requests, []);
});

test('remote failures and malformed replies are not echoed; redirects are not followed', async t => {
  let answer = Response.json({ ok: false, error: { code: 'no-window', message: token } });
  const { run, requests } = fixture(t, () => answer);
  for (const [response, expected] of [
    [answer, /no-window/],
    [new Response(token, { status: 401 }), /auth/i],
    [new Response(token, { status: 503 }), /503/],
    [new Response(token), /invalid|malformed/i],
    [Response.json({ ok: true, windowId: 'w', home: 'h', view: { ...view, revision: -1 } }), /invalid|malformed/i],
    [Response.json({ ok: true, windowId: 'w', home: 'h', view: { ...view, controls: [{ ref: 'home', role: 'button', label: token, disabled: false }] } }), /invalid|malformed/i],
    [Response.json({ ok: true, windowId: 'w', home: 'h', view: { ...view, controls: [{ ref: 'home', role: 'button', label: 'Home', disabled: 'no' }] } }), /invalid|malformed/i],
    [new Response(null, { status: 307, headers: { location: '/elsewhere' } }), /redirect/i],
  ]) {
    answer = response;
    const result = await run('open', 'home', '--json');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, expected);
    assert.doesNotMatch(result.stderr + result.stdout, /fixture-secret-token/);
  }
  assert.equal(requests.length, 8);
  assert.ok(requests.every(request => request.url === '/ui/run'));
});


test('canonical home is bound to each request; copied host files and wrong-home receipts fail closed', async t => {
  const { root, run, requests } = fixture(t, (req, _body, root) => {
    if (req.headers.get('x-hobkin-home') !== encodeURIComponent(root)) return Response.json({ ok: false, error: { code: 'invalid', message: root } });
    return Response.json({ ok: true, windowId: 'w', home: wrongReceipt ? '/another-home' : root, view });
  });
  let wrongReceipt = false;
  const copied = join(root, 'copied');
  const alias = join(root, 'alias');
  mkdirSync(copied);
  mkdirSync(join(copied, 'client'));
  copyFileSync(join(root, 'client', 'host.json'), join(copied, 'client', 'host.json'));
  symlinkSync(root, alias);
  assert.equal((await run('ui', 'state', '--home', alias)).status, 0);
  const mismatch = await run('ui', 'state', '--home', copied);
  assert.notEqual(mismatch.status, 0);
  assert.doesNotMatch(mismatch.stderr, new RegExp(root));
  wrongReceipt = true;
  const wrong = await run('ui', 'state');
  assert.notEqual(wrong.status, 0);
  assert.doesNotMatch(wrong.stderr, /another-home/);
  assert.deepEqual(requests.map(request => request.home), [root, copied, root].map(encodeURIComponent));
});

test('a timeout aborts a single request and service refusal is not retried', { timeout: 15000 }, async t => {
  const { server, run, requests } = fixture(t, () => new Promise(() => {}));
  const timeout = await run('ui', 'click', 'route-ref');
  assert.notEqual(timeout.status, 0);
  assert.match(timeout.stderr, /timed out/);
  assert.equal(requests.length, 1);
  server.stop(true);
  const refused = await run('ui', 'state');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Could not reach/);
  assert.equal(requests.length, 1);
});

test('public shell grammar rejects unknown verbs, bad IDs, arbitrary input and invalid operands before HTTP', { timeout: 15000 }, async t => {
  const { run, requests } = fixture(t);
  for (const args of [
    ['menu', '--help'], ['menu', 'open', '--help'], ['ui', 'press', '--help'], ['open', 'spotlight', '--help'],
  ]) assert.equal((await run(...args)).status, 0, args.join(' '));
  for (const args of [
    ['menu'], ['menu', 'open'], ['menu', 'open', '#selector'], ['menu', 'choose', '--json'], ['menu', 'list', 'extra'], ['menu', 'close', '--json', '--json'],
    ['ui', 'focus', 'window'], ['ui', 'search'], ['ui', 'search', 'a'.repeat(257)], ['ui', 'search', 'two', 'words'], ['ui', 'search', 'text\n'],
    ['ui', 'press', 'Enter'], ['ui', 'press', 'Command+Enter', '--within', 'ref'], ['ui', 'press', 'Enter', '--within', '--json'],
    ['ui', 'choose', 'ref', 'a'.repeat(129)], ['ui', 'type', 'ref', 'a'.repeat(4097)], ['ui', 'scroll', 'ref', 'auto'], ['ui', 'drag', 'same', 'same'],
    ['ui', 'hover', 'invalid ref'], ['open', 'project'], ['open', 'agent', 'x/y'], ['open', 'world', 'extra'], ['open', 'https://example.test'], ['open', 'host.action'],
  ]) {
    const result = await run(...args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.match(result.stderr, /--help/);
  }
  assert.deepEqual(requests, []);
});

test('public shell verbs use only versioned bounded payloads; unsupported and stale operations are not retried', { timeout: 15000 }, async t => {
  const { run, requests } = fixture(t, () => Response.json({ ok: false, error: { code: 'stale', message: token } }));
  const cases = [
    [['menu', 'list'], { op: 'menu-list' }], [['menu', 'open', 'screens'], { op: 'menu-open', id: 'screens' }],
    [['menu', 'choose', 'route-ref'], { op: 'menu-choose', ref: 'route-ref' }], [['menu', 'close'], { op: 'menu-close' }],
    ...['back', 'forward', 'trail', 'leave'].map(op => [['ui', op], { op }]),
    [['ui', 'focus', 'dock'], { op: 'focus', pane: 'dock' }], [['ui', 'search', 'filters only'], { op: 'search', text: 'filters only' }],
    [['open', 'spotlight'], { op: 'spotlight' }], [['open', 'world'], { kind: 'open-project-window', screen: 'world' }],
    [['open', 'agent', 'stable-id'], { op: 'open-target', target: 'agent', id: 'stable-id' }],
    [['ui', 'choose', 'ref', 'open'], { op: 'choose', ref: 'ref', value: 'open' }], [['ui', 'type', 'ref', 'query'], { op: 'type', ref: 'ref', text: 'query' }],
    [['ui', 'press', 'Escape', '--within', 'ref'], { op: 'press', ref: 'ref', key: 'Escape' }],
    [['ui', 'scroll', 'ref', 'down'], { op: 'scroll', ref: 'ref', direction: 'down' }], [['ui', 'hover', 'ref'], { op: 'hover', ref: 'ref' }],
    [['ui', 'drag', 'ref', 'other'], { op: 'drag', from: 'ref', to: 'other' }],
    [['ui','context-open','ref'], {op:'context-open',ref:'ref'}], [['ui','context-choose','ref'], {op:'context-choose',ref:'ref'}], [['ui','context-close'],{op:'context-close'}],
  ];
  for (const [args] of cases) {
    const result = await run(...args, '--json');
    assert.notEqual(result.status, 0, args.join(' '));
    assert.match(result.stderr, /stale/);
    assert.doesNotMatch(result.stderr, /fixture-secret-token/);
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(requests.map(request => request.body), cases.map(([, action]) => ({ v: 1, action: { kind: 'shell', ...action } })));
});

test('public shell receipts must contain the observed scoped menu, destination or focus; human and JSON output show only projected fields', async t => {
  let observed = { ...view, menus: [{ id: 'screens', label: 'Screens' }] };
  const { root, run } = fixture(t, (_req, _body, root) => Response.json({ ok: true, windowId: 'fixture-window', home: root, view: observed }));
  assert.match((await run('menu', 'list')).stdout, /Menu screens  Screens/);
  observed = { ...view, surface: 'menu', menu: 'screens', controls: [{ ref: 'route-ref', role: 'button', label: 'Work', disabled: false, gestures: ['choose'] }] };
  const opened = await run('menu', 'open', 'screens', '--json');
  assert.equal(opened.status, 0, opened.stderr);
  assert.deepEqual(JSON.parse(opened.stdout), { ok: true, windowId: 'fixture-window', home: root, view: observed });
  assert.match((await run('menu', 'open', 'screens')).stdout, /route-ref.*Work.*\[choose\]/);
  assert.notEqual((await run('menu', 'open', 'agents')).status, 0);
  observed = { ...view, focus: 'agents' };
  assert.equal((await run('ui', 'focus', 'dock')).status, 0);
  assert.notEqual((await run('ui', 'focus', 'agent')).status, 0);
  observed = { ...view, screen: 'world' };
  const unboundWorld = await run('open', 'world');
  assert.notEqual(unboundWorld.status, 0);
  assert.equal(unboundWorld.stdout, '');
  observed = { screen: 'world', revision: 1, visible: true, focus: null, overlay: null, selection: null, overlayStack: [], projectWindow: { screen: 'world' } };
  const world = await run('open', 'world', '--json');
  assert.equal(world.status, 0, world.stderr);
  assert.deepEqual(JSON.parse(world.stdout), { ok: true, windowId: 'fixture-window', home: root, view: observed });
  observed = { ...observed, projectWindow: { screen: 'world', island: 'other' } };
  const mismatchedWorld = await run('open', 'world', '--json');
  assert.notEqual(mismatchedWorld.status, 0);
  assert.equal(mismatchedWorld.stdout, '');
  assert.notEqual((await run('open', 'mind')).status, 0);
  observed = { ...view, trail: [{ screen: 'work', selection: null }, { screen: 'home', selection: null }] };
  assert.match((await run('ui', 'trail')).stdout, /Trail: work\nTrail: home/);
  observed = { ...view, overlay: 'spotlight', surface: 'spotlight', controls: [{ ...view.controls[0], gestures: ['hover'] }] };
  assert.equal((await run('open', 'spotlight')).status, 0);
  observed = { ...observed, controls: [{ ...view.controls[0], gestures: ['execute'] }] };
  assert.notEqual((await run('open', 'spotlight')).status, 0);
  observed = { ...view, menus: [{ id: 'screens', label: token }] };
  const leaked = await run('menu', 'list');
  assert.notEqual(leaked.status, 0);
  assert.doesNotMatch(leaked.stdout + leaked.stderr, /fixture-secret-token/);
});


test('shell effect receipts bind the actual operation, scoped post-effect state and exact requested entity', async t => {
  let observed = { ...view, screen: 'agent', selection: 'different-id' };
  const { run, requests } = fixture(t, (_req, _body, root) => Response.json({ ok: true, windowId: 'fixture-window', home: root, view: observed }));
  const check = async (success, ...args) => {
    const before = requests.length;
    const result = await run(...args, '--json');
    assert.equal(requests.length, before + 1);
    if (success) assert.equal(result.status, 0, result.stderr);
    else { assert.notEqual(result.status, 0, args.join(' ')); assert.equal(result.stdout, ''); }
  };
  await check(false, 'open', 'agent', 'wanted-id');
  observed.selection = 'wanted-id';
  await check(true, 'open', 'agent', 'wanted-id');
  observed = { ...view, overlay: 'spotlight', surface: 'spotlight' };
  await check(false, 'ui', 'search', 'private query');
  observed.effect = 'type';
  await check(false, 'ui', 'search', 'private query');
  observed.effect = 'search';
  await check(true, 'ui', 'search', 'private query');
  observed.effect = 'type';
  await check(true, 'ui', 'type', 'ref', 'private query');
  observed = { ...view, effect: 'type' };
  await check(false, 'ui', 'type', 'ref', 'private query');
  observed = { ...view, screen: 'work', effect: 'menu-choose' };
  await check(true, 'menu', 'choose', 'route-ref');
  observed.effect = 'back';
  await check(false, 'menu', 'choose', 'route-ref');
  await check(true, 'ui', 'back');
  observed = { ...view, effect: 'press' };
  await check(true, 'ui', 'press', 'Escape', '--within', 'ref');
  await check(true, 'ui', 'press', 'Enter', '--within', 'ref');
  await check(false, 'ui', 'press', 'Tab', '--within', 'ref');
  observed = { ...view, effect: 'choose' };
  await check(false, 'ui', 'choose', 'ref', 'delete');
  await check(true, 'ui', 'choose', 'ref', 'open');
  observed = {...view,screen:'reports',selection:'report-selection-token',effect:'text-select',controls:[]};
  await check(true,'ui','choose','ref','select');
  await check(false,'ui','choose','ref','open');
  observed.overlay='dialog';await check(false,'ui','choose','ref','select');
  observed.overlay=null;observed.screen='work';await check(false,'ui','choose','ref','select');
  observed.screen='reports';observed.effect='choose';await check(false,'ui','choose','ref','select');
  observed.controlStates=[{id:'reports-show-all',enabled:true,checked:true}];await check(true,'ui','choose','ref','select');
  observed = { ...view, trail: [{ screen: 'home', selection: null }] };
  await check(false, 'ui', 'forward');
  await check(false, 'ui', 'drag', 'ref', 'other');
  observed = { ...view, effect: 'hover', surface: 'spotlight', overlay: 'spotlight' };
  await check(true, 'ui', 'hover', 'ref');
  observed.effect = 'scroll';
  await check(true, 'ui', 'scroll', 'ref', 'down');
  await check(false, 'ui', 'scroll', 'ref', 'left');
  observed = {...view,screen:'review',effect:'scroll'};
  await check(true,'ui','scroll','ref','down');
  observed = {...view,screen:'agent',effect:'drag'};
  await check(true,'ui','drag','ref','other');
  observed = {...view,overlay:'menu',overlayStack:['menu','submenu'],surface:'context-menu',menu:'context',effect:'context-open'};
  await check(true,'ui','context-open','ref');
  observed.effect='hover'; await check(true,'ui','hover','ref'); observed.effect='context-open';
  observed.overlayStack=['menu','dialog'];
  await check(false,'ui','context-open','ref');
  observed={...view,effect:'context-close'};
  await check(true,'ui','context-close');
});

test('public richer reader projects static state and rejects nested covered rows', async t => {
  let observed = { ...view, selectedTab: 'work', selectedEntity: { kind: 'report', id: 'fixture-id' }, overlayStack: [], controlStates: [{ id: 'reports-show-all', enabled: true, checked: 'mixed', expanded: false }], focusedControl: 'reports-show-all' };
  const { run } = fixture(t, (_req, _body, root) => Response.json({ ok: true, windowId: 'fixture-window', home: root, view: observed }));
  const json = await run('ui', 'state', '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).view, observed);
  const human = await run('ui', 'state');
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /reports-show-all.*mixed.*collapsed/i);
  observed = { ...view, controls: [], overlay: 'dialog', overlayStack: ['spotlight', 'dialog', 'submenu'] };
  assert.match((await run('ui', 'state')).stdout, /spotlight.*dialog.*submenu/);
  const nested = { ...observed };
  observed = { ...view, visible: false, selectedTab: 'reviews', selection: 'private-hidden', selectedEntity: { kind: 'report', id: 'private-hidden' } };
  const hidden = await run('ui', 'state', '--json');
  assert.equal(hidden.status, 0, hidden.stderr);
  assert.deepEqual(JSON.parse(hidden.stdout).view, { screen: 'home', revision: 1, visible: false, focus: null, overlay: null, selection: null });
  for (const malformed of [
    { ...nested, selectedTab: 'work' }, { ...nested, controlStates: [{ id: 'reports-show-all', enabled: true }] },
    { ...nested, overlayStack: ['private'] }, { ...nested, controls: view.controls },
    { ...view, overlayStack: ['dialog'] },
    { ...view, focusedControl: 'reports-show-all' },
    { ...view, selectedEntity: { kind: 'report', id: token } },
    { ...view, controlStates: [{ id: 'private', enabled: true }] },
    { ...view, controlStates: [{ id: 'reports-show-all', enabled: true, checked: 'yes' }] },
  ]) {
    observed = malformed;
    const rejected = await run('ui', 'state', '--json');
    assert.notEqual(rejected.status, 0, JSON.stringify(observed));
    assert.equal(rejected.stdout, '');
    assert.doesNotMatch(rejected.stderr, /fixture-secret-token/);
  }
});

test('integration wire CLI binds screen, pin and bounded capability observations to named requests', async t => {
  const route = { id: 'fixture', screen: 'fixture.one' };
  const landed = { ...view, screen: 'integration-screen', selection: `integration-screen:${route.screen}`, integrationRoute: route };
  let observed = landed;
  const { root, run, requests } = fixture(t, (_req, _body, root) => Response.json({ ok: true, windowId: 'w', home: root, view: observed }));
  for (const args of [['report', 'one', '--screen', 'x'], ['integration', route.id, '--screen'], ['integration', route.id, '--screen', '#node'], ['integration', route.id, '--screen', 'a', '--screen', 'b']]) assert.notEqual((await run('open', ...args)).status, 0);
  assert.equal(requests.length, 0);
  const open = await run('open', 'integration', route.id, '--screen', route.screen, '--json');
  assert.equal(open.status, 0, open.stderr);
  assert.deepEqual(JSON.parse(open.stdout).view.integrationRoute, route);
  assert.deepEqual(requests.at(-1).body.action, { kind: 'shell', op: 'open-target', target: 'integration', ...route });
  assert.equal((await run('open', 'integration', route.id, '--json')).status, 0);
  observed = { ...landed, selection: route.id };
  assert.notEqual((await run('open', 'integration', route.id, '--json')).status, 0);
  observed = { ...landed, integrationRoute: { ...route, id: 'other' } };
  assert.notEqual((await run('open', 'integration', route.id, '--json')).status, 0);
  observed = { ...view, effect: 'integration-menu', integrationMenu: { ...route, visible: true } };
  const pin = await run('integrations', 'menu', 'show', route.id, '--screen', route.screen, '--json');
  assert.equal(pin.status, 0, pin.stderr);
  assert.deepEqual(JSON.parse(pin.stdout).view.integrationMenu, observed.integrationMenu);
  assert.notEqual((await run('integrations', 'menu', 'hide', route.id, '--screen', route.screen, '--json')).status, 0);
  const { runUiDrive } = await import('../src/cli/ui-drive.mjs');
  const inspect = () => runUiDrive(root, { action: { kind: 'shell', op: 'integration-capabilities', id: route.id, epoch: 'first-owner' }, json: true });
  const { controls: _controls, ...base } = view;
  const capabilities = { integration: route.id, screens: [{ id: route.screen, pinned: false, rendered: false, kind: 'bundled' }], home: [{ kind: 'tile', ref: 0 }], spotlight: null };
  observed = { ...base, integrationCapabilities: capabilities };
  assert.deepEqual(JSON.parse(await inspect()).view.integrationCapabilities, capabilities);
  assert.notEqual((await run('ui', 'state', '--json')).status, 0);
  const spotCaps = { integration: route.id, scope: 'spotlight', screens: [], home: null, spotlight: [{ kind: 'tip', ref: 0 }] };
  const spot = { screen: 'spotlight', visible: true, revision: 4, selection: null, focus: null, surface: 'spotlight', overlay: 'spotlight', overlayStack: ['spotlight'], integrationCapabilities: spotCaps };
  observed = spot;
  assert.deepEqual(JSON.parse(await inspect()).view, spot);
  for (const forged of [{ ...spot, controls: [] }, { ...spot, screen: 'home' }, { ...spot, overlayStack: undefined }, { ...spot, integrationCapabilities: { ...spotCaps, home: [] } }]) {
    observed = forged;
    await assert.rejects(inspect(), /receipt|acknowledge/i);
  }
  for (const malformed of [{ ...capabilities, integration: 'other' }, { ...capabilities, screens: [capabilities.screens[0], capabilities.screens[0]] }, { ...capabilities, home: [{ kind: 'card', ref: 0, text: token }] }, { ...capabilities, home: [{ kind: 'unreviewed', ref: 0 }] }]) {
    observed = { ...base, integrationCapabilities: malformed };
    await assert.rejects(inspect(), /receipt|acknowledge/i);
  }
  for (const cover of [{ visible: false }, { overlayStack: ['dialog'] }, { surface: 'menu', menu: 'screens' }]) {
    observed = { ...base, integrationCapabilities: capabilities, ...cover };
    await assert.rejects(inspect(), /receipt|acknowledge/i);
  }
});

test('open report sends only the reviewed destination, accepts native part, and rejects old or mismatched receipts', { timeout: 30000 }, async t => {
  const id = 'yolo:project-one:2026-01-02T03:04:05.000Z:01234567';
  const expected = { screen: 'reports', revision: 3, visible: true, focus: null, overlay: null, selection: null, overlayStack: [], report: { id, part: 'short' } };
  let receipt = expected;
  const { run, requests, root } = fixture(t, (_req, _body, home) => Response.json({ ok: true, windowId: 'fixture-window', home, view: receipt }));
  const opened = await run('open', 'report', id, '--part', 'short', '--json', '--home', root);
  assert.equal(opened.status, 0, opened.stderr);
  assert.deepEqual(JSON.parse(opened.stdout).view, expected);
  const native = await run('open', 'report', id);
  assert.equal(native.status, 0, native.stderr);
  assert.match(native.stdout, /Part: short/);
  assert.deepEqual(requests.map(({ body }) => body), [{ v: 1, action: { kind: 'open-report', id, part: 'short' } }, { v: 1, action: { kind: 'open-report', id } }]);
  for (const args of [[id, '--part'], [id, '--part', 'all'], [id, '--part', 'short', '--part', 'full'], [id, '--saved-run', '--part', 'short'], [id, '--back', '--saved-run'], [id, '--part', 'saved-run'], ['#reader'], ['bad\n'], ['x'.repeat(257)], ['../report']]) {
    const result = await run('open', 'report', ...args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
  }
  assert.equal(requests.length, 2);
  for (receipt of [
    { ...view, screen: 'reports', selection: id }, // Older host: saw a selection, never attested its part.
    { ...expected, report: { id, part: 'full' } }, { ...expected, report: { id: 'other', part: 'short' } },
    { ...expected, report: { ...expected.report, body: 'private body' } }, { ...expected, controls: [] },
    { ...expected, settings: {} }, { ...expected, overlayStack: ['menu'] }, { ...expected, visible: false },
  ]) {
    const result = await run('open', 'report', id, '--part', 'short', '--json');
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private body/);
  }
  receipt = expected;
  for (const args of [['ui', 'state'], ['ui', 'read'], ['open', 'reports'], ['open', 'routine', id], ['open', 'work', '--tab', 'work'], ['open', 'settings', '--section', 'movement']]) {
    assert.notEqual((await run(...args, '--json')).status, 0, args.join(' '));
  }
});

test('saved-run and back are distinct report receipts, never report part selectors', async t => {
  const id = 'report-id';
  const { run, requests } = fixture(t, (_req, { action }, home) => Response.json({ ok: true, windowId: 'fixture-window', home, view: {
    screen: 'reports', revision: 1, visible: true, focus: null, overlay: null, selection: null, overlayStack: [], report: projection(action),
  } }));
  let projection = action => ({ id, part: action.navigation === 'saved-run' ? 'saved-run' : 'full' });
  for (const [flag, part] of [['--saved-run', 'saved-run'], ['--back', 'full']]) {
    const result = await run('open', 'report', id, flag, '--json');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).view.report, { id, part });
  }
  assert.deepEqual(requests.map(({body}) => body.action), [
    {kind:'open-report',id,navigation:'saved-run'}, {kind:'open-report',id,navigation:'back'},
  ]);
  const refuse = async (...args) => {
    const result = await run(...args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-window-fixture/);
  };
  projection = () => ({ id, part: 'saved-run' });
  for (const args of [[], ['--part','full'], ['--part','short'], ['--back']]) await refuse('open','report',id,...args);
  projection = () => ({ id, part: 'full' });
  await refuse('open','report',id,'--saved-run');
  projection = () => ({ id:'other', part:'saved-run' });
  await refuse('open','report',id,'--saved-run');
  projection = () => ({ id, part:'saved-run', transcript:'private-window-fixture' });
  await refuse('open','report',id,'--saved-run');
});

test('open report accepts the canonical report and question IDs printed by reports list for migrated history', async t => {
  const { initialize } = await import('../src/cli/config.mjs');
  const { root, run, requests } = fixture(t, (_req, {action}, home) => Response.json({ok:true,windowId:'fixture-window',home,view:{
    screen:'reports',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],report:{id:action.id,part:'full'},
  }}));
  initialize(root, {cwd:root});
  const folder = join(root, 'imported');
  mkdirSync(join(folder, 'sessions'), {recursive:true});
  mkdirSync(join(folder, 'states'));
  writeFileSync(join(folder, 'sessions/index.json'), JSON.stringify({sessions:[]}));
  const origin = `session:${'a'.repeat(64)}`, at = '2026-01-01T00:00:00Z';
  writeFileSync(join(folder, 'states/origin.json'), JSON.stringify({origin, source:{}, legacy:{
    items:[{id:'r1',title:'Same',body:'Published.',savedAt:at}], experience:{questions:[{id:'q1',text:'Question?',status:'open',at}], evidence:[]},
  }}));
  const listed = await run('reports', 'list', '--json');
  assert.equal(listed.status, 0, listed.stderr);
  const ids = JSON.parse(listed.stdout).map(row => row.id);
  assert.deepEqual(ids, [JSON.stringify([origin,'question','q1']), JSON.stringify([origin,'report','r1'])]);
  for (const id of ids) {
    const opened = await run('open','report',id,'--json');
    assert.equal(opened.status, 0, opened.stderr);
    assert.deepEqual(JSON.parse(opened.stdout).view.report, {id,part:'full'});
  }
  for (const bad of [JSON.stringify([origin,'review','r1']), JSON.stringify([origin,'report','../r1']), ids[0].replace(',', ', ')]) {
    assert.notEqual((await run('open','report',bad)).status, 0);
  }
  assert.deepEqual(requests.map(({body}) => body.action), ids.map(id => ({kind:'open-report', id})));
});

test('public agent detail commands require exact native receipt and never expose covered controls', async t => {
  const owner='durable:deadbeef',child='teams:hobkin:deadbeef:1/call:one';let drift=false;
  const {run,requests}=fixture(t,(_req,body,root)=>{
    const {detail,id}=body.action,chosen=detail.kind==='child';
    return Response.json({ok:true,windowId:'fixture-window',home:root,view:{screen:'agent',revision:2,visible:true,focus:null,overlay:chosen?'dialog':null,selection:null,overlayStack:chosen?['popover']:[],agentDetail:{owner:id,kind:detail.kind,id:drift?'wrong-row':detail.id}}});
  });
  for(const [flag,detail] of [['--step','tool:one'],['--child',child],['--files-open','1'],['--files-fold','1']]){
    const result=await run('open','agent',owner,flag,detail,'--json');assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).view.agentDetail,{owner,kind:flag.slice(2),id:detail});
  }
  drift=true;assert.notEqual((await run('open','agent',owner,'--child',child)).status,0);
  const n=requests.length;
  for(const args of [['open','agent','Twin','--step','x'],['open','agent',owner,'--step','x','--child',child],['open','agent','main:main','--files-open','1']])assert.notEqual((await run(...args)).status,0);
  assert.equal(requests.length,n);
});

test('activity navigation detail commands emit fixed native identities and redacted receipts', async t=>{
  const owner='durable:deadbeef',runId='hobkin:deadbeef:1',entry=`${runId}/tool:two`;let wrong=false;
  const {run,requests}=fixture(t,(_req,body,root)=>{
    const {detail,id}=body.action;
    return Response.json({ok:true,windowId:'fixture-window',home:root,view:{screen:'agent',revision:2,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],agentDetail:{owner:id,kind:detail.kind,id:wrong?'other':detail.id}}});
  });
  for(const flag of ['--newest','--earlier','--skills','--schedules','--expand-all','--collapse-all']){
    const result=await run('open','agent',owner,flag,'--json');assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).view.agentDetail,{owner,kind:flag.slice(2),id:'transcript'});
  }
  for(const flag of ['--saved-step','--saved-open','--entry-detail','--entry-more']){
    const result=await run('open','agent',owner,flag,entry,'--json');assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).view.agentDetail,{owner,kind:flag.slice(2),id:entry});
  }
  wrong=true;assert.notEqual((await run('open','agent',owner,'--entry-detail',entry)).status,0);
  const count=requests.length;
  assert.notEqual((await run('open','agent',owner,'--newest','--entry-detail',entry)).status,0);
  assert.equal(requests.length,count);
});

test('native window public grammar sends only closed actions and refuses wrong native state or disconnected recovery', async t => {
  const { menus } = await import('../src/cli/native-window-contract.mjs');
  let mismatch=false,disconnected=false,windowError=false;
  const {run,requests}=fixture(t,(_req,{action},root)=>{
    if(disconnected)return Response.json({ok:false,error:{code:'no-window',message:'No window.'}},{status:409});
    const state={visible:action.op!=='hide',focused:action.op==='focus',minimized:action.op==='minimize',maximized:action.op==='maximize',fullscreen:action.op==='fullscreen'&&action.enabled};
    if(mismatch)state.visible=true;
    const effect=action.op==='reload'&&!windowError?'reload-requested':action.op==='menu'||action.op==='reload'?'human-handoff':action.op==='status'?'observed':action.op==='retry'?'retry-requested':'applied';
    const route=action.op==='menu'?menus[action.target]:action.op==='reload'&&windowError?'Use Reload in the displayed Hobkin window error panel. Reload disconnects this window; inspect status again after it reconnects.':null;
    return Response.json({ok:true,windowId:'fixture-window',home:root,view:{screen:'native-window',revision:1,visible:state.visible,focus:null,overlay:null,selection:null,nativeWindow:{op:action.op,state,recovery:windowError?'window-error':'ready',effect,route}}});
  });
  for(const [words,op] of [[['status'],'status'],[['hide'],'hide'],[['show'],'show'],[['focus'],'focus'],[['fullscreen','off'],'fullscreen'],[['minimize'],'minimize'],[['maximize'],'maximize'],[['menu','file-close'],'menu'],[['menu','quit'],'menu'],[['reload'],'reload'],[['retry'],'retry']]){
    const result=await run('window',...words,'--json');assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).view.nativeWindow.op,op);
  }
  assert.equal(requests.length,11);
  const reloadRequested=await run('window','reload');assert.match(reloadRequested.stdout,/not proof of delivery or recovery/);
  windowError=true;const panel=await run('window','reload');assert.match(panel.stdout,/Use Reload in the displayed Hobkin window error panel/);windowError=false;
  assert.deepEqual(requests[4].body.action,{kind:'native-window',op:'fullscreen',enabled:false});
  assert.match((await run('window','menu','quit')).stdout,/stops its child host/);
  assert.match((await run('window','menu','file-close')).stdout,/keeps working/);
  const before=requests.length;
  assert.notEqual((await run('window','menu','keyboard','--json')).status,0);
  assert.notEqual((await run('window','hide','other')).status,0);
  assert.equal(requests.length,before);
  mismatch=true;assert.match((await run('window','hide')).stderr,/Invalid UI receipt/);
  disconnected=true;const reload=await run('window','reload');assert.notEqual(reload.status,0);assert.match(reload.stderr,/no-window/);
});

test('public alerts and update grammar preserves exact native handoffs, rejects expired and mismatched versions',async t=>{
  const id='alert:fixture-occurrence',routineId='focus-one',version='1.1.0';let expired=false,wrongVersion=false;
  const common={revision:1,visible:true,focus:null,overlay:null,selection:null};
  const {run,requests}=fixture(t,(_req,{action},home)=>{
    let view;
    if(action.kind==='alerts'){
      const row={id,kind:'focus-check',title:'Focus check',body:'Still focused?',routineId,runId:'run-one',blockId:'block-one',driftId:'drift-one',at:1000,expiresAt:2000,state:expired?'expired':'banner',responses:expired?[]:['still','end','snooze']};
      const navigation=action.op==='open'?{id,status:'revealed'}:action.op==='respond'?{id,status:'human-handoff',response:action.response,effect:action.response==='snooze'?'local-snooze':'focus-answer'}:null;
      view={...common,screen:'alerts',alerts:{op:action.op,home,connection:1,permission:'prompt',sound:true,quietHours:{enabled:true,start:'22:00',end:'08:00',suppressingChime:true},routines:[{routineId,enabled:true,approvedAt:1,chime:true}],rows:[row],navigation}};
    }else if(action.kind==='update-window'){
      const base={op:action.op,source:action.op==='later'?'source':'packaged',version:'1.0.0'};
      const update=action.op==='status'?{...base,readiness:'ready',readyVersion:version,sourceState:null}:action.op==='open'?{...base,result:'opened',target:'notice',noticeVersion:version,agentId:null,message:null}:action.op==='later'?{...base,result:'later',noticeVersion:wrongVersion?'other':version,until:86400000}: {...base,result:'human-handoff',performed:false,...(action.op==='restart'?{readiness:'ready',readyVersion:version,sourceState:null}:{}),message:'Not performed: use the existing native update notice.'};
      view={...common,screen:'update',update};
    }else assert.fail('unexpected route');
    return Response.json({ok:true,windowId:'fixture-window',home,view});
  });
  for(const args of [['alerts','status'],['alerts','list'],['open','alert',id],['alerts','respond',id,'still'],['alerts','respond',id,'snooze'],['update','status'],['open','update'],['update','later','--version',version],['update','check'],['update','restart']]){
    const result=await run(...args,'--json');assert.equal(result.status,0,result.stderr);
  }
  assert.deepEqual(requests.map(x=>x.body.action),[
    {kind:'alerts',op:'status'},{kind:'alerts',op:'list'},{kind:'alerts',op:'open',id},{kind:'alerts',op:'respond',id,response:'still'},{kind:'alerts',op:'respond',id,response:'snooze'},
    {kind:'update-window',op:'status'},{kind:'update-window',op:'open'},{kind:'update-window',op:'later',version},{kind:'update-window',op:'check'},{kind:'update-window',op:'restart'},
  ]);
  assert.match((await run('alerts','respond',id,'snooze')).stdout,/no alert response was submitted/);
  assert.match((await run('update','restart')).stdout,/no provider check, update, or restart was performed/);
  let before=requests.length;
  for(const args of [['alerts','respond',id,'approve'],['alerts','respond',id,'still','--force'],['update','later'],['update','check','--force'],['open','update','other']])assert.notEqual((await run(...args)).status,0);
  assert.equal(requests.length,before);
  expired=true;assert.match((await run('alerts','respond',id,'still')).stderr,/Invalid UI receipt/);
  wrongVersion=true;assert.match((await run('update','later','--version',version)).stderr,/Invalid UI receipt/);
});

test('public update status reports fresh local checkout cleanliness without provider or worker effects', async t => {
  const { localSourceObserver } = await import('../../../host/src/local-source-state.ts');
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const repo = mkdtempSync(join(tmpdir(), 'source-update-status-'));
  const git = (...args) => execFileSync('git', ['-c','commit.gpgsign=false',...args], { cwd: repo, env: {...process.env,GIT_OPTIONAL_LOCKS:'0'} }).toString().trim();
  let provider = 0;
  const origin = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { provider++; return new Response('unexpected', { status: 500 }); } });
  t.after(() => { origin.stop(true); rmSync(repo, { recursive: true, force: true }); });
  git('init','-q'); git('config','user.name','Fixture'); git('config','user.email','test@example.invalid'); git('remote','add','origin',`http://127.0.0.1:${origin.port}/source`);
  const tracked=join(repo,'package.json'), untracked=join(repo,'new');
  writeFileSync(tracked,'{"version":"1.0.0"}'); git('add','package.json'); git('commit','-qm','fixture');
  const observe = localSourceObserver(repo);
  const previous = new Date(Date.now()-60_000).toISOString();
  const {run,requests} = fixture(t, async (_req,{action},home) => {
    assert.deepEqual(action,{kind:'update-window',op:'status'});
    const local=await observe();
    const update={op:'status',source:'source',version:'1.0.0',readiness:'unsupported',readyVersion:null,
      sourceState:{localState:local.localState,localObservedAt:local.observedAt,previousObservedAt:previous,checkedAt:previous,current:'1.0.0',newest:'1.1.0',available:true,cachedInTheWay:null,problem:null,updaterAgent:{id:null,state:'unknown',run:null}}};
    return Response.json({ok:true,windowId:'fixture-window',home,view:{screen:'update',revision:1,visible:false,focus:null,overlay:null,selection:null,update}});
  });
  const verify=async(expected)=>{
    const paths=[tracked,join(repo,'.git/index'),join(repo,'.git/HEAD')];
    const before=paths.map(p=>readFileSync(p)); const head=git('rev-parse','HEAD');
    const answer=await run('update','status','--json');assert.equal(answer.status,0,answer.stderr);
    const state=JSON.parse(answer.stdout).view.update.sourceState;
    assert.equal(state.localState,expected);assert.equal(state.checkedAt,previous);assert.equal(state.cachedInTheWay,null);
    assert.ok(Date.parse(state.localObservedAt)>Date.parse(previous));
    assert.deepEqual(paths.map(p=>readFileSync(p)),before);assert.equal(git('rev-parse','HEAD'),head);
  };
  await verify('clean');writeFileSync(tracked,'changed');await verify('dirty');git('add','package.json');await verify('dirty');
  git('reset','--hard','HEAD');writeFileSync(untracked,'untracked');git('config','status.showUntrackedFiles','no');await verify('dirty');
  assert.equal(readFileSync(untracked,'utf8'),'untracked');rmSync(untracked);await verify('clean');
  rmSync(join(repo,'.git'),{recursive:true});const unknown=await run('update','status','--json');assert.equal(unknown.status,0,unknown.stderr);assert.equal(JSON.parse(unknown.stdout).view.update.sourceState.localState,'unknown');
  assert.equal(provider,0);assert.equal(requests.length,6);
});

test('public exact experiment dashboard route reports native history and Resume handoff without sending',async t=>{
  const id='deadbeef',owner=`durable:${id}`;let wrong=false;
  const {run,requests}=fixture(t,(_req,{action},root)=>{
    const detail=action.detail;
    const receipt={id:wrong?'ffffffff':id,scope:'fixture exact conversation',conversationState:'waiting',turn:2,run:null,workDir:'/fixture/project',phase:'paused',playbook:true,problem:null,nativeVisible:true,showing:detail.kind==='autoresearch-all'?'all':'recent',summary:['Baseline: 0'],columns:['#','metric','status'],rows:[['1','0','keep'],['2','—','crash']],earlier:0,resume:detail.kind==='autoresearch-resume'?'focused':null};
    return Response.json({ok:true,windowId:'fixture-window',home:root,view:{screen:'agent',revision:2,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],agentDetail:{owner,...detail},autoresearch:receipt}});
  });
  for(const [flag,kind] of [[null,'dashboard'],['--all','all'],['--fewer','fewer'],['--return','fewer'],['--resume','resume']]){
    const args=['open','autoresearch',id,...flag?[flag]:[],'--json'];
    const result=await run(...args);assert.equal(result.status,0,result.stderr);
    assert.deepEqual(requests.at(-1).body.action,{kind:'shell',op:'open-target',target:'agent',id:owner,detail:{kind:`autoresearch-${kind}`,id:'dashboard'}});
    assert.equal(JSON.parse(result.stdout).view.autoresearch.resume,flag==='--resume'?'focused':null);
  }
  const rendered=await run('open','autoresearch',id,'--resume');assert.match(rendered.stdout,/Nothing submitted; no progress confirmed/);
  wrong=true;assert.notEqual((await run('open','autoresearch',id,'--all')).status,0);
  const count=requests.length;
  for(const args of [['open','autoresearch','Twin'],['open','autoresearch',id,'--all','--resume'],['open','autoresearch',id,'--keep']])assert.notEqual((await run(...args)).status,0);
  assert.equal(requests.length,count);
});

test('YOLO opens exact scope and rule/readiness, never issuing a work or external action', async t=>{
  const base={screen:'yolo',revision:2,visible:true,focus:null,selection:null};
  let altered;
  const {run,requests}=fixture(t,(_req,{action},root)=>{
    if(action.project==='missing')return Response.json({ok:false,error:{code:'unavailable',message:'not present'}});
    if(action.project==='covered')return Response.json({ok:false,error:{code:'protected',message:'covered'}});
    if(action.project==='expired')return Response.json({ok:false,error:{code:'timeout',message:'expired'}});
    const projected=action.rule?{...base,overlay:'dialog',overlayStack:['dialog'],yolo:{project:action.project,rule:action.rule,source:action.project==='first'?'override':action.project?'inherited':'global',value:action.project==='first'?700:900}}:
      {...base,overlay:null,overlayStack:[],yolo:{project:action.project,readiness:true,checkedAt:'2026-01-01T00:00:00.000Z',ready:false,parts:[{name:'tests',state:'todo'}]}};
    return Response.json({ok:true,windowId:'fixture-window',home:root,view:altered?.(projected)??projected});
  });
  for(const [project,source,value] of [['first','override',700],['second','inherited',900]]){
    const result=await run('open','yolo','--project',project,'--rule','mostLines','--json');
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).view.yolo,{project,rule:'mostLines',source,value});
  }
  const ready=await run('open','yolo','--project','first','--readiness','--json');
  assert.equal(ready.status,0,ready.stderr);assert.equal(JSON.parse(ready.stdout).view.yolo.ready,false);
  for(const project of ['missing','covered','expired'])assert.notEqual((await run('open','yolo','--project',project,'--readiness','--json')).status,0);
  for(const change of [v=>({...v,yolo:{...v.yolo,project:'second'}}),v=>({...v,overlay:'dialog',overlayStack:['dialog','menu']}),v=>({...v,yolo:{...v.yolo,deployed:true}}),v=>({...v,yolo:{...v.yolo,parts:[{name:token,state:'done'}]}})]){
    altered=change;const result=await run('open','yolo','--project','first','--readiness','--json');assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.doesNotMatch(result.stderr,new RegExp(token));
  }
  const count=requests.length;
  for(const args of [['--readiness'],['--project','first','--rule','tries'],['--project','first','--rule','mostLines','--readiness'],['--project','first','--run'],['--rule','unknown'],['--project','first','--project','second']])assert.notEqual((await run('open','yolo',...args)).status,0);
  assert.equal(requests.length,count);
  assert(requests.every(r=>r.url==='/ui/run'&&r.authorization===`Bearer ${token}`&&r.body.action.kind==='open-yolo'));
});
