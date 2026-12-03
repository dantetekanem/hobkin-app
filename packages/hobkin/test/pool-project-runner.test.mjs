import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runProjectCommand, testImageReady, validTestImage, verifyProjectRunner } from '../src/cli/pool/project-runner.mjs';

const image = 'sha256:' + 'a'.repeat(64);
const fakeEngine = fileURLToPath(new URL('./fixtures/project-runner-podman.mjs', import.meta.url));

function fixture(t, mode = 'exit') {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'project-runner-test-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const workspace = join(base, 'project'); mkdirSync(workspace, { mode: 0o700 });
  const engine = () => ({ file: process.execPath, prefix: [fakeEngine, base, image, mode], env: {} });
  return { base, workspace, engine, run: (args = {}, options = {}) => runProjectCommand({ workspace, image, argv: ['make'], ...args }, { engine, ...options }),
    calls: () => existsSync(join(base, 'calls')) ? readFileSync(join(base, 'calls'), 'utf8').trim().split('\n').map(JSON.parse) : [] };
}

test('only an immutable local Linux image on a supported engine may start', async t => {
  assert.equal(validTestImage(image), true);
  for (const ref of ['ubuntu:latest', 'hub/tool@' + image, image + '\n']) assert.equal(validTestImage(ref), false);
  if (process.platform !== 'linux') assert.equal(await testImageReady(image, '0'.repeat(64)), false);
  for (const mode of ['rootful', 'wrong image']) {
    const f = fixture(t, mode);
    await assert.rejects(f.run(), /rootless|image/i);
    assert.ok(!f.calls().some(args => args.includes('run')));
  }
});

test('only successful enable-time execution issues a proof, and inventory compares it without rerunning the fixture', async t => {
  const f = fixture(t, 'proof');
  const proof = await verifyProjectRunner(image, { engine: f.engine });
  assert.match(proof, /^[0-9a-f]{64}$/);
  assert.equal(await testImageReady(image, proof, { engine: f.engine }), true);
  assert.equal(f.calls().filter(args => args.includes('run')).length, 1);
  const upgraded = fixture(t, 'upgrade');
  assert.equal(await testImageReady(image, proof, { engine: upgraded.engine }), false);
  assert.ok(!upgraded.calls().some(args => args.includes('run')));
  await assert.rejects(verifyProjectRunner(image, { engine: upgraded.engine }), /check/i);
});

test('streams only this workspace including edits, passes opaque argv, returns the exit and removes the container', async t => {
  const f = fixture(t), sub = join(f.workspace, 'dir with spaces');
  mkdirSync(sub); mkdirSync(join(f.workspace, '.git')); writeFileSync(join(f.workspace, '.git/config'), 'not for the runner');
  writeFileSync(join(f.base, 'worker-login'), 'outside workspace'); writeFileSync(join(sub, 'uncommitted'), 'current edit');
  const argv = ['make', 'target with spaces', '$HOME', '--network=host'];
  const result = await f.run({ argv, cwd: 'dir with spaces' });
  assert.deepEqual(result, { stdout: 'fixture stdout\n', stderr: 'fixture stderr\n', exitCode: 7, timedOut: false, truncated: false });
  assert.deepEqual(JSON.parse(readFileSync(join(f.base, 'received'))), { 'dir with spaces/uncommitted': 'current edit' });
  const run = f.calls().find(args => args.includes('run')), name = run.find(arg => arg.startsWith('--name=')).slice(7);
  assert.deepEqual(run.slice(-5), ['dir with spaces', ...argv]);
  assert.ok(run.indexOf(image.slice(7)) < run.indexOf('make'));
  const runtimeOptions = run.slice(0, run.indexOf(image.slice(7)));
  assert.ok(!runtimeOptions.some(option => /^(--volume|--mount|--device|--privileged|--env-file)(=|$)/.test(option)));
  assert.ok(runtimeOptions.includes('--timeout=125') && runtimeOptions.includes('--pid=private') && runtimeOptions.includes('--rm'));
  for (const fixed of ['--pull=never', '--user=65532:65532', '--network=none', '--cap-drop=all', '--read-only', '--log-driver=none', '--image-volume=ignore']) assert.ok(run.includes(fixed), fixed);
  assert.ok(!run.includes(f.workspace));
  assert.ok(f.calls().some(args => args.includes('rm') && args.at(-1) === name));
});

test('rejects invalid paths, links and oversized files rather than following or silently truncating them', async t => {
  const f = fixture(t);
  for (const args of [{ cwd: '../dir' }, { cwd: '/etc' }, { argv: [] }, { argv: ['echo', 'bad\0arg'] }]) await assert.rejects(f.run(args));
  assert.deepEqual(f.calls(), []);
  const outside = join(f.base, 'outside'), entry = join(f.workspace, 'entry'); writeFileSync(outside, 'outside');
  const alias = join(f.base, 'alias'); symlinkSync(f.workspace, alias);
  await assert.rejects(f.run({ workspace: alias }), /real private|link/i);
  symlinkSync(outside, entry); await assert.rejects(f.run(), /link|regular/i); unlinkSync(entry);
  linkSync(outside, entry); await assert.rejects(f.run(), /link|regular/i); unlinkSync(entry);
  writeFileSync(entry, ''); truncateSync(entry, 72 * 1024 * 1024); await assert.rejects(f.run(), /large|limit/i);
  assert.ok(!f.calls().some(args => args.includes('run')));
});

test('bounds output, deadlines and cancellation, removing the same container on every path', async t => {
  const noisy = fixture(t, 'output'); const printed = await noisy.run();
  assert.equal(printed.truncated, true); assert.ok(printed.stdout.length <= 64 * 1024);
  const slow = fixture(t, 'timeout'); const expired = await slow.run({}, { timeoutMs: 150 });
  assert.equal(expired.timedOut, true); assert.equal(expired.exitCode, null);
  const aborted = fixture(t, 'abort'), controller = new AbortController();
  const watcher = watch(aborted.base, (_event, name) => { if (name === 'received') controller.abort(); });
  try {
    const running = aborted.run({ signal: controller.signal }, { timeoutMs: 2000 });
    await assert.rejects(aborted.run(), /already running/i);
    await assert.rejects(running, /abort/i);
  } finally { watcher.close(); }
  for (const f of [noisy, slow, aborted]) assert.ok(f.calls().some(args => args.includes('rm')));
});

const installedImage = process.env.HOBKIN_TEST_PODMAN_IMAGE;
test('native Linux Podman runs a project check on a disposable copy', { skip: !installedImage }, async t => {
  const f = fixture(t); writeFileSync(join(f.workspace, 'input.txt'), 'original');
  const proof = await verifyProjectRunner(installedImage);
  assert.equal(await testImageReady(installedImage, proof), true, 'rootless Podman + exact preinstalled Linux image required');
  const result = await runProjectCommand({ image: installedImage, workspace: f.workspace,
    argv: ['/bin/sh', '-c', 'test "$(cat input.txt)" = original && printf modified > input.txt && printf passed'] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'passed');

  const failure = await runProjectCommand({ image: installedImage, workspace: f.workspace,
    argv: ['/bin/sh', '-c', 'printf "fixture mismatch" >&2; test "$(cat input.txt)" = changed'] });
  assert.equal(failure.exitCode, 1);
  assert.equal(failure.stderr, 'fixture mismatch');
  assert.equal(readFileSync(join(f.workspace, 'input.txt'), 'utf8'), 'original');
});
