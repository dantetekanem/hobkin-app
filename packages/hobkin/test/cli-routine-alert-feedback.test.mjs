import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinRunner } from '../src/cli/runner.mjs';
import { routineAlertDispositions } from '../src/cli/routine-alert-feedback.mjs';

const signal = (id, blockId, driftId, finishedAt, scheduleId = 'focus') => ({ id, scheduleId, finishedAt, kind: 'background', definition: 'def', status: 'completed', result: { routineAlert: { blockId, driftId, title: 'Focus', body: 'Drift' } } });

test('answers match the latest exact alert and persist block and drift dispositions independently', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hobkin-feedback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const one = signal('one', 'block', 'drift-a', '2026-01-20T10:00:00Z');
  const state = { runs: { one } };
  const schedule = { id: 'focus', enabled: true };
  const runner = Object.assign(Object.create(HobkinRunner.prototype), { root, loadAll: () => ({ schedules: [schedule] }), now: () => Date.parse('2026-01-20T10:01:00Z'), runtime: { change: async update => update(state) } });
  const answer = (runId, blockId, driftId, action) => HobkinRunner.prototype.answerRoutineAlert.call(runner, { scheduleId: 'focus', runId, blockId, driftId, action });
  await assert.rejects(answer('one', 'other', 'drift-a', 'still'));
  schedule.enabled = false;
  await assert.rejects(answer('one', 'block', 'drift-a', 'still'));
  schedule.enabled = true;
  one.result.routineAlert.kind = 'routine';
  await assert.rejects(answer('one', 'block', 'drift-a', 'still'));
  delete one.result.routineAlert.kind;
  await mkdir(join(root, 'runtime'));
  await writeFile(join(root, 'runtime/deleted-reports.json'), JSON.stringify({ version: 1, ids: ['one'] }), { mode: 0o600 });
  await assert.rejects(answer('one', 'block', 'drift-a', 'still'), /no longer current/);
  await rm(join(root, 'runtime/deleted-reports.json'));
  runner.loadAll = () => ({ schedules: [] });
  await assert.rejects(answer('one', 'block', 'drift-a', 'still'), /no longer current/);
  runner.loadAll = () => ({ schedules: [schedule] });
  await answer('one', 'block', 'drift-a', 'still');
  state.runs.two = signal('two', 'block', 'drift-b', '2026-01-20T10:02:00Z');
  runner.now = () => Date.parse('2026-01-20T10:03:00Z');
  await assert.rejects(answer('one', 'block', 'drift-a', 'end'));
  await answer('two', 'block', 'drift-b', 'end');
  await assert.rejects(answer('two', 'block', 'drift-b', 'still'));
  assert.deepEqual(routineAlertDispositions([state.runs.two, state.runs.one]).map(({ blockId, driftId, action }) => ({ blockId, driftId, action })), [
    { blockId: 'block', driftId: 'drift-b', action: 'end' },
    { blockId: 'block', driftId: 'drift-a', action: 'still' },
  ]);
  assert.deepEqual(routineAlertDispositions(Object.values(state.runs).filter(run => run.scheduleId === 'another')), []);
  state.runs.three = { ...signal('three', 'block', 'drift-c', '2026-01-20T10:04:00Z'), result: {} };
  await assert.rejects(answer('two', 'block', 'drift-b', 'end'));
});
