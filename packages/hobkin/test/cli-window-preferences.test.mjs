import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { SETTINGS_KEYS } from '../../../shared/protocol/ui-settings.ts';
import { initialize } from '../src/cli/config.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));
function fixture(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-window-preferences-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const home = join(directory, 'home');
  initialize(home, { cwd: directory });
  const path = join(home, 'ui-settings.json');
  const run = (args, root = home) => spawnSync(process.execPath, [entry, 'settings', ...args, '--home', root], {
    cwd: directory, encoding: 'utf8', timeout: 10000, env: { ...process.env, HOBKIN_HOME: home },
  });
  const json = (args, root) => {
    const result = run([...args, '--json'], root);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.endsWith('\n'));
    return JSON.parse(result.stdout);
  };
  return { directory, home, path, run, json };
}

test('lists every protocol key without reading saved values, and shows only typed saved choices', t => {
  const { home, path, run, json, directory } = fixture(t);
  const list = json(['list']);
  assert.deepEqual(list.settings.map(s => s.key), [...SETTINGS_KEYS]);
  const expected = { movement: 'still', animationIdleSeconds: 300, sound: false, soundStyle: 'lively', soundQuietHours: { enabled: true, start: '22:00', end: '08:00' }, messageReveal: 'blocks', typeFace: 'geist', fontSize: 'extra-large', backgroundOpacity: 0.1 };
  assert.deepEqual(list.settings.filter(s => s.supported).map(s => s.key).sort(), Object.keys(expected).sort());
  assert.equal(json(['get', 'movement']).status, 'unset');
  assert.ok(!readdirSync(home).includes('ui-settings.json'));
  const alias = join(directory, 'alias');
  symlinkSync(home, alias);
  const secret = 'reserved personal draft';
  const bytes = JSON.stringify({ ...expected, newHobkin: { draft: secret }, credential: secret });
  writeFileSync(path, bytes, { mode: 0o600 });
  const original = lstatSync(path);
  const contents = readdirSync(home);
  for (const [key, value] of Object.entries(expected)) {
    assert.deepEqual(json(['get', key], alias), { source: 'saved window preferences', key, status: 'saved', value });
  }
  const unsupported = run(['get', 'newHobkin', '--json']);
  assert.equal(JSON.parse(unsupported.stdout).status, 'unsupported');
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
  for (const key of ['movement', 'animationIdleSeconds', 'sound', 'soundQuietHours', 'backgroundOpacity']) assert.deepEqual(json(['get', key]), { source: 'saved window preferences', key, status: 'invalid' });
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
