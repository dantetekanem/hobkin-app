import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { readAgentSchedules } from '../src/cli/agent-schedule-runner.mjs';
import { HobkinApplication } from '../src/cli/application.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const NOW = Date.parse('2026-11-23T14:00:00Z');

/** A temporary home whose main chat is a fake Pi. It goes once every app opened on it has closed. */
function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-schedules-app-')));
  const opened = [];
  t.after(async () => {
    await Promise.all(opened.map(app => app.close()));
    rmSync(root, { recursive: true, force: true });
  });
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  atomicJson(join(root, 'config.json'), config);
  const fake = fakePi(root);
  const notHere = { status: 'failed', cost: null, error: 'Not in this test.' };
  const open = async options => {
    const app = await HobkinApplication.open(root, { createMain: fake.createMain, intervalMs: 60000, runHarness: async () => notHere, ...options });
    opened.push(app);
    return app;
  };
  return { root, open };
}

test('the snapshot carries every schedule as agentSchedules, and the window may cancel, pause or run a live one and is refused for an ended or unknown one', async t => {
  const h = home(t);
  let clock = NOW;
  const app = await h.open({ now: () => clock });
  const fresh = await app.refresh();
  assert.deepEqual(fresh.agentSchedules, []);
  assert.equal(existsSync(join(h.root, 'runtime/agent-schedules.json')), false, 'a home that never schedules keeps no file');

  const made = app.agentSchedules.make({ kind: 'main' }, h.root, { name: 'Look again', in: '10m', note: 'Read the deploy log.' });
  const [shown] = (await app.refresh()).agentSchedules;
  assert.deepEqual([shown.id, shown.owner, shown.ownerTitle, shown.name, shown.does, shown.state, shown.nextAt, shown.maxWakes],
    [made.id, { kind: 'main' }, 'Hobkin', 'Look again', 'wake', 'waiting', new Date(NOW + 10 * 60000).toISOString(), 12]);

  assert.deepEqual(await app.pauseAgentSchedule(made.id, true), { ok: true });
  assert.equal((await app.refresh()).agentSchedules[0].state, 'paused');
  assert.deepEqual(await app.pauseAgentSchedule(made.id, false), { ok: true });
  assert.deepEqual(await app.runAgentSchedule(made.id), { ok: true });
  assert.equal(app.agentSchedules.wakes().length, 1, 'run now fired it');
  assert.equal((await app.refresh()).agentSchedules[0].state, 'done');

  for (const answer of [await app.cancelAgentSchedule(made.id), await app.pauseAgentSchedule(made.id, true), await app.runAgentSchedule(made.id)]) {
    assert.deepEqual(answer, { ok: false, reason: 'That schedule has already ended.' });
  }
  assert.deepEqual(await app.cancelAgentSchedule('missing'), { ok: false, reason: 'There is no schedule with that id.' });
  assert.deepEqual(await app.pauseAgentSchedule(made.id, 'yes'), { ok: false, reason: 'Say whether to pause it or let it go on.' });

  const other = app.agentSchedules.make({ kind: 'main' }, h.root, { every: '5m', in: '5m', note: 'Look.' });
  assert.deepEqual(await app.cancelAgentSchedule(other.id), { ok: true });
  assert.equal((await app.refresh()).agentSchedules.find(item => item.id === other.id).endedWhy, 'the user cancelled it from the window');

  clock = NOW + 2 * 3600000;
  assert.deepEqual((await app.refresh()).agentSchedules, [], 'an ended one shows for an hour');
});

test('quiet background work in the chat adds no run-index reads to an idle tick', async t => {
  const h = home(t);
  const app = await h.open({ now: () => NOW });
  const runIndex = app.runner.runIndex.bind(app.runner);
  let reads = 0;
  app.runner.runIndex = () => { reads++; return runIndex(); };
  await app.tickAgentSchedules();
  const baseline = reads;
  app.runtime.agentSchedules.background({ action: 'start', command: 'exec sleep 60' });
  await app.tickAgentSchedules();
  assert.equal(reads, baseline);
});

test('a window stop ends only that command, wakes once with the stop and never replays it on reopen', async t => {
  const h = home(t);
  const app = await h.open({ now: () => NOW });
  const schedule = app.agentSchedules.make({ kind: 'main' }, h.root, { in: '10m', note: 'Look.' });
  const { command } = app.runtime.agentSchedules.background({ action: 'start', command: 'exec sleep 60', name: 'Build', note: 'Check the build.' });
  const snapshot = await app.refresh();
  assert.deepEqual(snapshot.backgroundCommands, [command]);
  assert.equal(snapshot.agentSchedules[0].id, schedule.id);
  assert.equal(app.stopBackgroundCommand(schedule.id).ok, false);
  assert.deepEqual(app.stopBackgroundCommand(command.id), { ok: true });
  await app.backgroundCommands.idle();
  assert.equal((await app.refresh()).backgroundCommands[0].state, 'stopped');
  assert.equal(app.agentSchedules.live(), 1);
  const { wakes } = readAgentSchedules(h.root);
  assert.deepEqual(wakes.map(w => [w.kind, w.scheduleId, w.outcome]), [['background', command.id, 'stopped']]);
  assert.doesNotMatch(JSON.stringify(wakes), /exec sleep/);
  await app.close();
  const reopened = await h.open({ now: () => NOW });
  assert.deepEqual((await reopened.refresh()).backgroundCommands, []);
  assert.equal(reopened.agentSchedules.live(), 1);
});

test("a failure in the schedules' tick is kept and the runtime's tick goes on", async t => {
  const h = home(t);
  const app = await h.open({ now: () => NOW });
  app.agentSchedules.make({ kind: 'main' }, h.root, { every: '5m', note: 'Look.' });
  app.agentSchedules.tick = () => { throw Error('The disk is full.'); };
  await app.tickAgentSchedules();
  assert.equal(app.agentSchedulesError, 'The disk is full.');
  await app.runner.tick();
  assert.equal(app.runner.lastError, null);
});

test('the last cancelled schedule is saved on recovery even with no live work, and survives reopen', async t => {
  const h = home(t);
  const app = await h.open({ now: () => NOW });
  const { id } = app.agentSchedules.make({ kind: 'main' }, h.root, { in: '5m', note: 'Fixture' });
  const runtime = join(h.root, 'runtime');
  chmodSync(runtime, 0o500);
  try {
    const answer = await app.cancelAgentSchedule(id);
    assert.equal(answer.ok, false);
    assert.match(answer.reason, /not saved/i);
    assert.equal(app.agentSchedules.live(), 0);
    assert.equal(readAgentSchedules(h.root).schedules[0].state, 'waiting');
    await app.tickAgentSchedules();
    assert.match(app.agentSchedulesError, /EACCES/);
  } finally {
    chmodSync(runtime, 0o700);
  }
  await app.tickAgentSchedules();
  assert.equal(app.agentSchedulesError, null);
  assert.equal(readAgentSchedules(h.root).schedules[0].state, 'cancelled');
  await app.close();
  const reopened = await h.open({ now: () => NOW });
  assert.equal(reopened.agentSchedules.find(id).state, 'cancelled');
});

test('what the host calls never rejects: an operation on a store that cannot be written answers, and a run whose runs cannot be read gets no token', async t => {
  const h = home(t);
  const unhandled = [];
  const listen = reason => unhandled.push(reason);
  process.on('unhandledRejection', listen);
  t.after(() => process.off('unhandledRejection', listen));
  const app = await h.open({ now: () => NOW });
  const made = app.agentSchedules.make({ kind: 'main' }, h.root, { every: '5m', in: '5m', note: 'Look.' });

  const runtime = join(h.root, 'runtime');
  chmodSync(runtime, 0o500);
  const paused = await app.pauseAgentSchedule(made.id, true);
  chmodSync(runtime, 0o700);
  assert.equal(paused.ok, false);
  assert.match(paused.reason, /not saved/i);
  await app.tickAgentSchedules();
  assert.equal(app.agentSchedulesError, null, 'the next write caught up');

  await app.runner.ticking;
  await app.runner.serialize(async () => {});
  app.runner.runIndex = async () => { throw Error('The store is closed.'); };
  assert.equal(await app.agentScheduleEnvironment('any-harness', { commands: true }), null);
  assert.equal(app.agentSchedulesError, 'The store is closed.');
  assert.deepEqual(unhandled, []);
});
