import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hasAwakeWork, manageStayAwake, stayAwake } from '../src/cli/stay-awake.mjs';

const fakeSpawn = () => {
  const started = [];
  const run = (command, args, options) => {
    const entry = { command, args, options, unrefed: false, killed: false };
    started.push(entry);
    return Object.assign(new EventEmitter(), {
      unref() { entry.unrefed = true; },
      kill() { entry.killed = true; },
    });
  };
  return { started, run };
};

test('on a Mac it keeps the system awake for as long as held, leaves the display alone, and returns a release handle', () => {
  const { started, run } = fakeSpawn();

  const release = stayAwake({ platform: 'darwin', pid: 4242, run });

  const [{ command, args, unrefed, killed }] = started;
  assert.equal(command, 'caffeinate');
  assert.deepEqual(args, ['-i', '-s', '-w', '4242']);
  assert.ok(!args.includes('-d'), 'the display can still dim and sleep');
  assert.equal(unrefed, true, 'it never keeps Hobkin from exiting');
  assert.equal(killed, false);

  release();
  assert.equal(started[0].killed, true, 'calling release stops caffeinate');
});

test('anywhere else it starts nothing', () => {
  const { started, run } = fakeSpawn();

  const release = stayAwake({ platform: 'linux', pid: 4242, run });
  release();

  assert.deepEqual(started, []);
});

test('a Mac without caffeinate carries on', () => {
  const child = new EventEmitter();
  child.unref = () => {};

  stayAwake({ platform: 'darwin', pid: 4242, run: () => child });

  assert.doesNotThrow(() => child.emit('error', Error('spawn caffeinate ENOENT')));
});

test('manageStayAwake acquires caffeinate only when work needs it and releases when idle', () => {
  const { started, run } = fakeSpawn();
  let active = false;

  const controller = manageStayAwake({ shouldKeepAwake: () => active, platform: 'darwin', pid: 9001, run, pollMs: 0 });
  assert.equal(controller.isHolding(), false);
  assert.equal(started.length, 0, 'never spawns caffeinate when idle');

  active = true;
  assert.equal(controller.sync(), true);
  assert.equal(controller.isHolding(), true);
  assert.equal(started.length, 1);
  assert.equal(started[0].killed, false);

  // Syncing again while still active reuses the existing caffeinate process.
  assert.equal(controller.sync(), true);
  assert.equal(started.length, 1);

  // Going idle releases caffeinate so the Mac can sleep.
  active = false;
  assert.equal(controller.sync(), false);
  assert.equal(controller.isHolding(), false);
  assert.equal(started[0].killed, true);

  // Becoming active again spawns a fresh caffeinate; stop releases it cleanly.
  active = true;
  assert.equal(controller.sync(), true);
  assert.equal(started.length, 2);
  controller.stop();
  assert.equal(controller.isHolding(), false);
  assert.equal(started[1].killed, true);
});

test('hasAwakeWork is false on a fresh home and true when an enabled routine, live schedule, or Work mode is active', t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-awake-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.equal(hasAwakeWork(root, { env: {} }), false);
  assert.equal(hasAwakeWork(root, { env: { HOBKIN_STAY_AWAKE: '1' } }), true);

  mkdirSync(join(root, 'work'), { recursive: true });
  writeFileSync(join(root, 'work', 'mode.json'), JSON.stringify({ enabled: true }));
  assert.equal(hasAwakeWork(root, { env: {} }), true);
  assert.equal(hasAwakeWork(root, { env: { HOBKIN_STAY_AWAKE: '0' } }), false);
  writeFileSync(join(root, 'work', 'mode.json'), JSON.stringify({ enabled: false }));
  assert.equal(hasAwakeWork(root, { env: {} }), false);

  mkdirSync(join(root, 'runtime'), { recursive: true });
  writeFileSync(join(root, 'runtime', 'agent-schedules.json'), JSON.stringify({
    schedules: [{ id: 's1', state: 'paused' }, { id: 's2', state: 'done' }],
    wakes: [],
  }));
  assert.equal(hasAwakeWork(root, { env: {} }), false);

  writeFileSync(join(root, 'runtime', 'agent-schedules.json'), JSON.stringify({
    schedules: [{ id: 's1', state: 'waiting' }],
    wakes: [],
  }));
  assert.equal(hasAwakeWork(root, { env: {} }), true);
});
