import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { SETTINGS_KEYS } from '../../../shared/protocol/ui-settings.ts';
import { PREFERENCE_SCHEMA, PREFERENCE_SCHEMA_VERSION } from '../src/cli/ui-preferences-contract.mjs';
import { initialize } from '../src/cli/config.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
function fixture(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-window-preferences-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const home = join(directory, 'home');
  initialize(home, { cwd: directory });
  const path = join(home, 'ui-settings.json');
  const command = (args, root) => [entry, 'settings', ...args, '--home', root];
  const options = { cwd: directory, encoding: 'utf8', timeout: 10000, env: { ...process.env, HOBKIN_HOME: home } };
  const run = (args, root = home) => spawnSync(process.execPath, command(args, root), options);
  const runAsync = (args, root = home) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, command(args, root), options);
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
  const json = (args, root) => {
    const result = run([...args, '--json'], root);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.endsWith('\n'));
    return JSON.parse(result.stdout);
  };
  return { directory, home, path, run, runAsync, json };
}

test('lists every protocol root and safe typed leaf, and shows only typed saved choices', t => {
  const { home, path, run, json, directory } = fixture(t);
  const list = json(['list']);
  assert.equal(list.schemaVersion, PREFERENCE_SCHEMA_VERSION);
  assert.equal(list.version, 'missing');
  assert.deepEqual([...new Set(list.settings.map(s => s.key.split('.')[0]))].sort(), [...SETTINGS_KEYS].sort());
  const expected = { movement: 'still', animationIdleSeconds: 300, sound: false, soundStyle: 'lively', soundQuietHours: { enabled: true, start: '22:00', end: '08:00' }, messageReveal: 'blocks', typeFace: 'geist', fontSize: 'extra-large', backgroundOpacity: 0.1 };
  assert.deepEqual(list.settings.filter(s => s.schema).map(s => s.key).sort(), Object.keys(PREFERENCE_SCHEMA).sort());
  assert.deepEqual(list.settings.filter(s => s.schema && !s.writable).map(s => s.key).sort(), ['agents', 'dailyTokens']);
  const missing = json(['get', 'movement']);
  assert.equal(missing.status, 'unset');
  assert.deepEqual(missing.configured, { source: 'default', value: 'system' });
  assert.deepEqual(missing.effective, { status: 'not observed' });
  assert.ok(!readdirSync(home).includes('ui-settings.json'));
  const alias = join(directory, 'alias');
  symlinkSync(home, alias);
  const secret = 'reserved personal draft';
  const bytes = JSON.stringify({ ...expected, newHobkin: { draft: secret }, credential: secret });
  writeFileSync(path, bytes, { mode: 0o600 });
  const original = lstatSync(path);
  const contents = readdirSync(home);
  const { soundQuietHours, ...scalars } = expected;
  for (const [key, value] of Object.entries({ ...scalars, ...Object.fromEntries(Object.entries(soundQuietHours).map(([key, value]) => [`soundQuietHours.${key}`, value])) })) {
    const result = json(['get', key], alias);
    assert.equal(result.key, key);
    assert.equal(result.status, 'saved');
    assert.deepEqual(result.value, value);
    assert.equal(result.effective.status, 'not observed');
    assert.equal(result.version, createHash('sha256').update(bytes).digest('hex'));
  }
  const unsupported = run(['get', 'newHobkin', '--json']);
  assert.equal(JSON.parse(unsupported.stdout).status, 'saved');
  assert.ok(!unsupported.stdout.includes(secret));
  assert.equal(run(['get', 'credential']).status, 1);
  assert.match(run(['get', 'fontSize']).stdout, /saved.*extra-large/);
  assert.equal(run(['set', 'movement', 'lively']).status, 1);
  assert.equal(run(['get', 'movement', '--extraneous']).status, 1);
  assert.equal(readFileSync(path, 'utf8'), bytes);
  assert.equal(lstatSync(path).mtimeMs, original.mtimeMs);
  assert.equal(lstatSync(path).ino, original.ino);
  assert.deepEqual(readdirSync(home), contents);
});

test('invalid settings and unsafe or wrong homes never report an observed value', t => {
  const { directory, home, path, run, json } = fixture(t);
  const secret = 'DO NOT PRINT';
  writeFileSync(path, JSON.stringify({ movement: { draft: secret }, animationIdleSeconds: 301, sound: 'false', soundQuietHours: { enabled: true, start: '99:99', end: '00:00', draft: secret }, backgroundOpacity: 99 }), { mode: 0o600 });
  for (const key of ['movement', 'animationIdleSeconds', 'sound', 'soundQuietHours.start', 'backgroundOpacity']) {
    const result = json(['get', key]);
    assert.equal(result.status, 'invalid');
    assert.equal(result.effective.status, 'not observed');
    assert.ok(!Object.hasOwn(result, 'value'));
  }
  const target = join(directory, 'target');
  writeFileSync(target, JSON.stringify({ movement: 'still' }), { mode: 0o600 });
  const wrong = join(directory, 'wrong');
  mkdirSync(wrong);
  writeFileSync(join(wrong, 'ui-settings.json'), readFileSync(target));
  const refused = (root = home) => {
    const result = run(['get', 'movement', '--json'], root);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Cannot verify/);
    assert.ok(!result.stderr.includes(secret));
  };
  refused(wrong);
  for (const create of [() => symlinkSync(target, path), () => linkSync(target, path), () => mkdirSync(path), () => { writeFileSync(path, readFileSync(target)); chmodSync(path, 0o666); }, () => writeFileSync(path, ' '.repeat(1024 * 1024 + 1)), () => writeFileSync(path, secret), () => writeFileSync(path, Buffer.from([255]))]) {
    rmSync(path, { recursive: true });
    create();
    refused();
  }
  rmSync(path);
  writeFileSync(path, readFileSync(target), { mode: 0o600 });
  writeFileSync(join(home, 'active.json'), '{}');
  refused();
  assert.equal(readFileSync(target, 'utf8'), '{"movement":"still"}');
});

test('verified migrated home, its canonical alias, and the active data root read the same saved file', async t => {
  const { sha256 } = await import('../src/cli/migration/inventory.mjs');
  const { directory, home, path, json, run } = fixture(t);
  const id = 'cd96fa2a-2397-41a8-9ec6-39f4f1da13b6';
  const relative = `migration/${id}/data`;
  const data = join(home, relative);
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const controlRoot = join(directory, 'control');
  mkdirSync(controlRoot, { mode: 0o700 });
  const fingerprint = 'test-fingerprint', shutdownReceipt = 'test-receipt';
  const migration = { id, destination: home, fingerprint };
  const validation = { errors: [], ownership: { shutdownReceipt }, artifacts: [], legacyFence: { controlRoot, migration } };
  const validationId = sha256(JSON.stringify(validation));
  const active = { version: 2, directory: relative, migrationId: id, fingerprint, validationId };
  const record = { version: 1, phase: 'verified', id, activation: active, manifest: { fingerprint }, validation: { id: validationId, ...validation }, fence: { validationId, shutdownReceipt } };
  const write = (file, value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  write(join(home, 'migration', 'journal.json'), record);
  write(join(home, 'active.json'), active);
  write(join(controlRoot, 'fence.json'), { version: 1, ...migration });
  writeFileSync(join(data, 'config.json'), readFileSync(join(home, 'config.json')), { mode: 0o600 });
  write(path, { movement: 'lively' });
  const saved = join(data, 'ui-settings.json');
  write(saved, { movement: 'still' });
  const alias = join(directory, 'alias');
  symlinkSync(home, alias);
  for (const root of [home, data, alias]) assert.equal(json(['get', 'movement'], root).value, 'still');
  const before = readFileSync(saved);
  write(join(home, 'active.json'), { ...active, migrationId: 'wrong' });
  assert.equal(run(['get', 'movement'], alias).status, 1);
  assert.deepEqual(readFileSync(saved), before);
  assert.equal(readFileSync(path, 'utf8'), '{"movement":"lively"}');
});


test('separately reports local mirrors and canonical policy without modifying config or invoking feedback', t => {
  const { home, path, run, json } = fixture(t);
  const configPath = join(home, 'config.json');
  const config = JSON.parse(readFileSync(configPath));
  const secret = 'private folder, draft and destination';
  const overwrite = (file, value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  overwrite(configPath, { ...config, telemetryUpload: { enabled: false }, feedback: { enabled: true } });
  mkdirSync(join(home, 'work'), { recursive: true });
  overwrite(join(home, 'work', 'mode.json'), { agents: 12, dailyTokens: 20000000, folder: secret });
  overwrite(path, { agents: 3, dailyTokens: 10000000, usageEvents: true, feedback: false, lastCompute: { folder: secret }, newHobkin: { folder: secret }, unknown: secret });
  const configBefore = readFileSync(configPath);
  const settingsBefore = readFileSync(path);
  const raw = run(['list', '--json']);
  assert.equal(raw.status, 0, raw.stderr);
  assert.ok(!raw.stdout.includes(secret));
  assert.ok(!raw.stdout.includes(home));
  assert.ok(!JSON.parse(raw.stdout).settings.some(item => item.key === 'unknown'));
  const result = Object.fromEntries(JSON.parse(raw.stdout).settings.map(item => [item.key, item]));
  for (const [key, value, canonical] of [['agents', 3, 12], ['dailyTokens', 10000000, 20000000], ['usageEvents', true, false], ['feedback', false, true]]) {
    assert.deepEqual(result[key].configured, { source: 'local-mirror', value });
    assert.equal(result[key].canonical.value, canonical);
    assert.equal(result[key].effective.status, 'not observed');
  }
  assert.equal(json(['get', 'lastCompute']).status, 'invalid');
  assert.equal(run(['get', 'lastCompute.folder']).status, 1);
  assert.equal(run(['get', 'soundQuietHours.draft']).status, 1);
  assert.deepEqual(readFileSync(configPath), configBefore);
  assert.deepEqual(readFileSync(path), settingsBefore);
});

test('typed set/reset uses scoped CAS and refuses invalid inputs before dispatch; never infers refresh', async t => {
  const { home, path, runAsync, json } = fixture(t);
  const token = 'a'.repeat(43);
  const initial = { soundQuietHours: { enabled: true, start: '22:00', end: '08:00' }, newHobkin: { folder: 'secret' } };
  writeFileSync(path, JSON.stringify(initial), { mode: 0o600 });
  let requests = 0;
  const hash = () => createHash('sha256').update(readFileSync(path)).digest('hex');
  const server = createServer(async (request, response) => {
    requests++;
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    assert.equal(request.headers['x-hobkin-home'], encodeURIComponent(home));
    assert.equal(request.headers['x-hobkin-data-root'], encodeURIComponent(home));
    const body = JSON.parse(await new Promise((resolve, reject) => {
      let text = ''; request.on('data', bytes => { text += bytes; }); request.on('end', () => resolve(text)); request.on('error', reject);
    }));
    response.setHeader('content-type', 'application/json');
    if (body.version === 'missing' && request.url === '/settings/reset') {
      assert.equal(lstatSync(path, { throwIfNoEntry: false }), undefined);
      assert.equal(body.key, 'feedback');
      response.writeHead(200).end('{"status":"saved","version":"missing"}');
      return;
    }
    if (body.version !== hash()) { response.writeHead(409).end('{"status":"conflict"}'); return; }
    const saved = JSON.parse(readFileSync(path));
    if (body.key === 'feedback') {
      assert.equal(request.url, '/settings/set');
      assert.equal(body.value, false);
      saved.feedback = false;
      writeFileSync(path, JSON.stringify(saved));
      response.writeHead(200).end(JSON.stringify({ status: 'saved', version: hash() }));
      return;
    }
    assert.equal(body.key, 'soundQuietHours.start');
    if (request.url === '/settings/set') {
      assert.deepEqual(Object.keys(body).sort(), ['key', 'value', 'version']);
      assert.equal(body.value, '23:00');
      saved.soundQuietHours.start = body.value;
    } else {
      assert.equal(request.url, '/settings/reset');
      assert.deepEqual(Object.keys(body).sort(), ['key', 'version']);
      delete saved.soundQuietHours.start;
    }
    writeFileSync(path, JSON.stringify(saved));
    response.writeHead(200).end(JSON.stringify({ status: 'saved', version: hash(), window: request.url === '/settings/set' ? 'applied' : 'stale' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  mkdirSync(join(home, 'client'), { recursive: true });
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: server.address().port, pid: process.pid, token }), { mode: 0o600 });
  const old = json(['revision']).version;
  for (const [key, value] of [['soundQuietHours.start', '99:99'], ['soundQuietHours', '{}'], ['soundQuietHours.draft', 'secret'], ['lastCompute.foo', 'secret'], ['feedback', '1']]) {
    const result = await runAsync(['set', key, value, '--if-version', old]);
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes('secret'));
  }
  for (const key of ['agents', 'dailyTokens']) {
    const value = key === 'agents' ? '4' : '20000000';
    const set = await runAsync(['set', key, value, '--if-version', old]);
    assert.equal(set.status, 1);
    assert.match(set.stderr, /read-only/);
    const reset = await runAsync(['reset', key, '--if-version', old]);
    assert.equal(reset.status, 1);
    assert.match(reset.stderr, /read-only/);
  }
  assert.equal(requests, 0);
  const set = await runAsync(['set', 'soundQuietHours.start', '23:00', '--if-version', old, '--json']);
  assert.equal(set.status, 0, set.stderr);
  const setReceipt = JSON.parse(set.stdout);
  assert.equal(setReceipt.status, 'saved');
  assert.equal(setReceipt.version, hash());
  assert.equal(setReceipt.effective.status, 'not observed');
  assert.deepEqual(setReceipt.window, { status: 'applied', version: hash() });
  assert.ok(!set.stdout.includes(token));
  const stale = await runAsync(['reset', 'soundQuietHours.start', '--if-version', old]);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /stale revision/);
  assert.equal(json(['get', 'soundQuietHours.start']).value, '23:00');
  const reset = await runAsync(['reset', 'soundQuietHours.start', '--if-version', setReceipt.version, '--json']);
  assert.equal(reset.status, 0, reset.stderr);
  assert.deepEqual(JSON.parse(reset.stdout).window, { status: 'stale' });
  assert.deepEqual(JSON.parse(readFileSync(path)), { ...initial, soundQuietHours: { enabled: true, end: '08:00' } });
  assert.equal(json(['get', 'soundQuietHours.start']).configured.value, '22:00');
  assert.equal(requests, 3);
  const configPath = join(home, 'config.json');
  const before = readFileSync(configPath);
  const mirror = await runAsync(['set', 'feedback', 'false', '--if-version', hash(), '--json']);
  assert.equal(mirror.status, 0, mirror.stderr);
  assert.match(JSON.parse(mirror.stdout).note, /Local fallback only/);
  assert.deepEqual(JSON.parse(mirror.stdout).window, { status: 'not observed' });
  assert.deepEqual(readFileSync(configPath), before);
  assert.equal(json(['get', 'feedback']).value, false);
  rmSync(path);
  const absent = await runAsync(['reset', 'feedback', '--if-version', 'missing', '--json']);
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(JSON.parse(absent.stdout).version, 'missing');
  assert.equal(lstatSync(path, { throwIfNoEntry: false }), undefined);
  assert.equal(requests, 5);
});

test('launch defaults report safe saved summaries, not effective launch choices', async t => {
  const { home, path, directory, json } = fixture(t);
  const { runWindowPreferences } = await import('../src/cli/window-preferences.mjs');
  const run = (...args) => runWindowPreferences(home, args);
  const privateValue = 'private-folder-secret';
  assert.equal(JSON.parse(await run('get', 'lastCompute', '--json')).status, 'unset');
  writeFileSync(path, JSON.stringify({ newHobkin: { cwd: `/${privateValue}`, engine: { kind: 'pi', model: privateValue } }, lastCompute: [{ form: 'chat', project: `/${privateValue}`, machine: null, subagents: null, workspace: { name: privateValue, source: 'project', testing: false } }] }), { mode: 0o600 });
  const results = {};
  for (const key of ['newHobkin', 'lastCompute']) {
    const text = await run('get', key);
    const raw = await run('get', key, '--json');
    assert.ok(!text.includes(privateValue));
    assert.ok(!raw.includes(privateValue));
    assert.match(text, /summary/i);
    assert.match(text, /effective launch admission not observed/);
    const value = JSON.parse(raw);
    assert.equal(value.status, 'saved');
    assert.equal(value.writable, false);
    assert.deepEqual(value.effective, { status: 'not observed' });
    results[key] = value.summary;
    const unavailable = JSON.parse(await run('get', key, '--live', '--json'));
    assert.deepEqual(unavailable.window, {status:'unavailable'});
    assert.deepEqual(unavailable.summary, value.summary);
    await assert.rejects(run('set', key, privateValue, '--if-version', value.version), /Unsupported or invalid/);
    await assert.rejects(run('reset', key, '--if-version', value.version), /Unsupported or invalid/);
  }
  assert.deepEqual(results.newHobkin, { engine: 'pi', hasFolder: true });
  assert.deepEqual(results.lastCompute.rows, [{ form: 'chat', scope: 'named', machine: 'local', subagents: 'local', workspace: 'saved', source: 'project', testing: false, hasProjectSource: 'unset' }]);
  const list = await run('list', '--json');
  assert.ok(!list.includes(privateValue));
  for (const [key, summary] of Object.entries(results)) assert.deepEqual(JSON.parse(list).settings.find(s => s.key === key).summary, summary);
  const humanList = await run('list');
  assert.ok(!humanList.includes(privateValue));
  assert.match(humanList, /newHobkin: saved.*summary/);
  assert.match(humanList, /lastCompute: saved.*summary/);
  // Public executable, independent home files: never read the other home's launch hints.
  const other = join(directory, 'other-home');
  initialize(other, {cwd:directory});
  writeFileSync(join(other, 'ui-settings.json'), JSON.stringify({newHobkin:{cwd:'~',engine:{kind:'tier',tier:'fast'}},lastCompute:[]}), {mode:0o600});
  assert.deepEqual(json(['get','newHobkin','--live'], home).summary,results.newHobkin);
  assert.deepEqual(json(['get','newHobkin','--live'], other).summary,{engine:'tier',tier:'fast',hasFolder:true});
  assert.deepEqual(json(['get','lastCompute','--live'], other).summary,{rows:[],truncated:false});
  assert.deepEqual(json(['get','lastCompute','--live'], home).summary,results.lastCompute);
});

test('live preferences distinguish authenticated window evidence from saved choices and effective runtime', async t => {
  const { home, path } = fixture(t);
  const { runWindowPreferences } = await import('../src/cli/window-preferences.mjs');
  const run = (...args) => runWindowPreferences(home, args);
  const token = 'a'.repeat(43);
  const privateValue = '/private/runtime-secret';
  writeFileSync(path, JSON.stringify({ movement: 'still' }), { mode: 0o600 });
  let requests = 0, status = 'applied', value = 'lively', extra = {};
  const server = createServer(async (request, response) => {
    requests++;
    assert.equal(request.url, '/ui/run');
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    assert.equal(request.headers['x-hobkin-home'], encodeURIComponent(home));
    let raw = '';
    for await (const chunk of request) raw += chunk;
    assert.deepEqual(JSON.parse(raw), { v: 1, action: { kind: 'read-setting', key: 'movement' } });
    const applied = status === 'applied';
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ok: true, windowId: 'window-1', home, view: { screen: applied ? 'settings-preference' : 'unavailable', revision: 1, visible: applied, focus: null, overlay: null, selection: null, settings: { kind: 'read-setting', key: 'movement', status, ...(applied && { value }), ...extra } } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  mkdirSync(join(home, 'client'), { recursive: true });
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: server.address().port, pid: process.pid, token }), { mode: 0o600 });
  for (const key of ['agents', 'feedback', 'credential', 'movement.draft']) await assert.rejects(run('get', key, '--live', '--json'), /live/i);
  await assert.rejects(runWindowPreferences(join(home, 'wrong-home'), ['get', 'movement', '--live']), /Cannot verify/);
  await assert.rejects(run('get', 'movement', '--live', '--live'), /Usage:/);
  await assert.rejects(run('set', 'movement', 'still', '--live'), /Invalid settings mutation/);
  for (const args of [['get', '--help'], ['get', 'movement', '--help'], ['--help']]) assert.match(await run(...args), /--live/);
  assert.equal(requests, 0);
  const raw = await run('get', 'movement', '--live', '--json');
  assert.ok(!raw.includes(token) && !raw.includes(home) && !raw.includes('window-1'));
  const result = JSON.parse(raw);
  assert.equal(result.status, 'saved');
  assert.equal(result.value, 'still');
  assert.deepEqual(result.window, { status: 'applied', value: 'lively' });
  assert.deepEqual(result.effective, { status: 'not observed' });
  assert.match(await run('get', 'movement', '--live'), /window observed.*applied.*lively.*effective not observed/);
  for (status of ['pending', 'stale', 'unavailable']) assert.deepEqual(JSON.parse(await run('get', 'movement', '--live', '--json')).window, { status });
  status = 'applied';
  value = privateValue;
  await assert.rejects(run('get', 'movement', '--live', '--json'), error => /Invalid UI settings receipt/.test(error.message) && !error.message.includes(privateValue));
  value = 'still'; extra = { detail: privateValue };
  await assert.rejects(run('get', 'movement', '--live'), /Invalid UI settings receipt/);
  assert.equal(requests, 7);
  assert.deepEqual(JSON.parse(readFileSync(path)), { movement: 'still' });
});
