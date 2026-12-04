import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { poolFolder, writePrivate } from '../src/cli/pool/jobs.mjs';
import { updateWorker } from '../src/cli/pool/worker-install.mjs';

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-worker-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const pair = (root, machine) => writePrivate(join(poolFolder(root), 'machines.json'), JSON.stringify({ [machine.name]: machine }));

/** A spawn that plays tar and ssh: tar prints the package, ssh takes it and ends with `code`. */
function fakeSpawn(code = 0, stderr = '') {
  const runs = [];
  const spawn = (file, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
    const run = { file, args, received: 0 };
    runs.push(run);
    child.stdout.pipe = target => { target.write(Buffer.from('PACKAGE-BYTES')); target.end(); };
    child.stdin = { write(chunk) { run.received += chunk.length; }, end() {
      setImmediate(() => {
        if (stderr) child.stderr.emit('data', Buffer.from(stderr));
        child.emit('close', code, null);
      });
    }, on() {} };
    if (file === 'tar') setImmediate(() => child.emit('close', 0, null));
    return child;
  };
  return { runs, spawn };
}

const machine = { name: 'box', link: { kind: 'ssh', destination: 'hobkin@box', remoteCommand: '~/.local/bin/hobkin-worker op' }, token: 'ab'.repeat(32), slots: 1 };

test('a worker is updated over SSH with this Mac\'s package, installed beside the old one, then switched to and asked again', async t => {
  const root = scratch(t);
  pair(root, machine);
  const { runs, spawn } = fakeSpawn();
  const refreshed = [];
  const done = await updateWorker(root, 'box', { spawn, refresh: async names => { refreshed.push(...names); } });

  assert.equal(done.name, 'box');
  const [tar, ssh] = runs;
  assert.equal(tar.file, 'tar');
  assert.ok(tar.args.includes('--exclude') && tar.args.includes('./node_modules'), 'its own packages are installed there, not copied');
  assert.equal(ssh.file, 'ssh');
  assert.ok(ssh.args.includes('BatchMode=yes') && ssh.args.includes('StrictHostKeyChecking=yes'));
  const remote = ssh.args.at(-1);
  assert.equal(ssh.args.at(-2), 'hobkin@box');
  assert.match(remote, /\.local\/lib\/hobkin-worker\/[0-9a-f]{12}/, 'a folder of its own for this update');
  assert.match(remote, /tar -x -C/);
  assert.match(remote, /install --frozen-lockfile --production/);
  assert.match(remote, /w="\$HOME\/\.local\/bin\/hobkin-worker"/);
  assert.ok(remote.indexOf('install --frozen-lockfile') < remote.indexOf('mv "$w.new" "$w"'), 'the launcher is switched only once the new copy is installed');
  assert.equal(ssh.received, 'PACKAGE-BYTES'.length);
  assert.deepEqual(refreshed, ['box']);
});

test('only a standard SSH worker that holds no job is updated, and a failure is said in one sentence', async t => {
  const root = scratch(t);
  const never = () => { throw Error('nothing runs'); };
  pair(root, { ...machine, link: { kind: 'local', home: '/tmp/worker' } });
  await assert.rejects(updateWorker(root, 'box', { spawn: never }), /SSH/);
  pair(root, { ...machine, link: { ...machine.link, remoteCommand: '/opt/custom op' } });
  await assert.rejects(updateWorker(root, 'box', { spawn: never }), /~\/\.local\/bin\/hobkin-worker/);
  // The launcher written as the home's whole path is the same one.
  pair(root, { ...machine, link: { ...machine.link, remoteCommand: '/home/hobkin/.local/bin/hobkin-worker op' } })
  const whole = fakeSpawn()
  assert.deepEqual(await updateWorker(root, 'box', { spawn: whole.spawn, refresh: async () => {} }), { name: 'box' })
  pair(root, machine);
  writePrivate(join(poolFolder(root), 'jobs', 'job-000000000001.json'), JSON.stringify({ id: 'job-000000000001', machine: 'box', state: 'running' }));
  await assert.rejects(updateWorker(root, 'box', { spawn: never }), /job/);
  rmSync(join(poolFolder(root), 'jobs'), { recursive: true });
  const { spawn } = fakeSpawn(3, 'no-bun\n');
  await assert.rejects(updateWorker(root, 'box', { spawn, refresh: async () => {} }), { message: 'hobkin@box has no Bun at ~/.local/bin/bun, so its worker cannot be updated from here.' });
  await assert.rejects(updateWorker(root, 'nowhere', { spawn: never }), /No machine named nowhere/);
});
