import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));

test('settings close and sound preview help are successful without an app home or host', t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'hobkin-settings-help-'));
  const home = join(sandbox, 'nonexistent-home');
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const env = { ...process.env, HOME: sandbox, HOBKIN_HOME: home };
  const run = (...args) => spawnSync(process.execPath, [entry, ...args], { cwd: sandbox, env, encoding: 'utf8', timeout: 10000 });

  const nounHelp = run('settings', '--help');
  assert.ifError(nounHelp.error);
  assert.equal(nounHelp.status, 0, nounHelp.stderr);
  assert.match(nounHelp.stdout, /settings list/);
  assert.equal(existsSync(home), false, 'noun help must not initialize the selected app home');

  for (const args of [
    ['settings', 'close', '--help'],
    ['settings', 'back', '--help'],
    ['settings', 'sound', 'preview', '--help'],
  ]) {
    const result = run(...args);
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stdout, /settings close\|back/);
    assert.match(result.stdout, /settings sound preview/);
    assert.equal(result.stderr, '');
    assert.equal(existsSync(home), false, 'help must not initialize the selected app home');
  }

  for (const args of [
    ['settings', 'close', 'extra'],
    ['settings', 'close', '--help', 'extra'],
    ['settings', 'close', '--help', '--json'],
    ['settings', 'sound', '--help'],
    ['settings', 'sound', 'preview', 'extra'],
    ['settings', 'sound', 'preview', '--help', 'extra'],
  ]) {
    const result = run(...args);
    assert.ifError(result.error);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.equal(existsSync(home), false, 'invalid commands must not initialize the selected app home');
  }
});
