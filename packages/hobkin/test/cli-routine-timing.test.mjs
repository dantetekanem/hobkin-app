import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { runHostRoutineTiming, runRoutineTiming } from '../src/cli/routine-timing.mjs';
import { changeSchedule, guardedTimingChange, loadSchedules } from '../src/cli/schedules.mjs';
import { scheduleDefinition } from '../src/cli/checks.mjs';
import { nextOccurrence } from '../src/cli/runner.mjs';

const since = '2025-01-01T00:00:00.000Z';
const now = new Date('2026-01-15T06:00:00Z');
function fixture(t, cadence = 'daily') {
  const root = mkdtempSync(join(tmpdir(), 'routine-timing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  const dir = join(root, 'routines', cadence);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'test.md');
  const metadata = { id: 'exact', title: 'Test timing', enabled: false, enabledAt: since,
    at: '07:00', timezone: 'Europe/Paris', harness: 'pi', effort: 'low', cwd: root,
    context: [], memoryPolicy: { focus: 'delta' }, ...(cadence === 'annual' ? { events: [{ id: 'first', label: 'First', date: '12-25', daysBefore: 2, scheduledSince: since }] } : {}) };
  writeFileSync(file, `---\n${JSON.stringify(metadata)}\n---\nKeep this prompt.\n`);
  const read = () => loadSchedules(root).schedules.find(row => row.id === 'exact');
  const run = async (...args) => runHostRoutineTiming(root, [...args, '--json'], { now, save: async (id, edit) => changeSchedule(root, id, edit, now) });
  return { root, file, read, run };
}

test('exact times preview, discard, versioned save and stale refusal', async t => {
  const { file, read, run } = fixture(t);
  const original = readFileSync(file, 'utf8');
  await assert.rejects(runRoutineTiming(join(file, '..', '..', '..'), ['times', 'exact']), /host is unavailable/);
  const draft = await run('times', 'exact', '--at', '09:00', '--at', '11:00');
  assert.equal(readFileSync(file, 'utf8'), original);
  await run('times', 'exact', '--discard');
  assert.equal(readFileSync(file, 'utf8'), original);
  const receipt = await run('times', 'exact', '--at', '09:00', '--at', '11:00', '--expected-definition', draft.expectedDefinition, '--save');
  const saved = read();
  assert.deepEqual(saved.at, ['09:00', '11:00']);
  assert.equal(saved.enabled, false);
  assert.deepEqual(saved.memoryPolicy, { focus: 'delta' });
  assert.equal(saved.prompt, 'Keep this prompt.');
  assert.equal(receipt.nextOccurrence, null);
  assert.equal(receipt.previewOccurrence, nextOccurrence({ ...saved, enabled: true }, now).scheduledAt);
  await assert.rejects(run('times', 'exact', '--at', '08:00', '--expected-definition', draft.expectedDefinition, '--save'), /changed/i);
  assert.deepEqual(read().at, ['09:00', '11:00']);
  const window = await run('times', 'exact', '--from', '10:00', '--to', '12:00', '--spacing', '60');
  await run('times', 'exact', '--from', '10:00', '--to', '12:00', '--spacing', '60', '--expected-definition', window.expectedDefinition, '--save');
  assert.deepEqual(read().window, { start: '10:00', end: '12:00', everyMinutes: 60 });
  assert.equal(read().at, undefined);
});

test('a home guard or a write racing the final definition comparison refuses without overwriting', async t => {
  const { root, file, read } = fixture(t);
  const original = readFileSync(file, 'utf8');
  const edit = { at: '08:00', expectedDefinition: scheduleDefinition(read()) };
  assert.throws(() => changeSchedule(root, 'exact', guardedTimingChange(edit, () => {
    assert.equal(readdirSync(dirname(file)).filter(name => name.endsWith('.tmp')).length, 1);
    throw Error('home changed');
  }), now), /home changed/);
  assert.deepEqual(readdirSync(dirname(file)), ['test.md']);
  assert.equal(readFileSync(file, 'utf8'), original);
  const concurrent = original.replace('Keep this prompt.', 'Concurrent prompt edit.');
  assert.throws(() => changeSchedule(root, 'exact', guardedTimingChange(edit, () => writeFileSync(file, concurrent)), now), /definition changed/i);
  assert.equal(readFileSync(file, 'utf8'), concurrent);
  assert.deepEqual(readdirSync(dirname(file)), ['test.md']);
  assert.throws(() => changeSchedule(root, 'exact', { delete: edit.expectedDefinition }), /definition changed/i);
  assert.equal(readFileSync(file, 'utf8'), concurrent);
});

test('annual edits validate calendar, preserve unrelated values and stamp changed rows', async t => {
  const { file, read, run } = fixture(t, 'annual');
  const original = readFileSync(file, 'utf8');
  const draft = await run('events', 'exact');
  await assert.rejects(run('events', 'exact', '--event', 'bad', 'Bad', '02-30', '0', '--expected-definition', draft.expectedDefinition, '--save'), /month and day/);
  assert.equal(readFileSync(file, 'utf8'), original);
  await run('events', 'exact', '--event', 'second', 'Leap day', '02-29', '3', '--remove', 'first', '--at', '10:00', '--expected-definition', draft.expectedDefinition, '--save');
  const saved = read();
  assert.equal(saved.enabled, false);
  assert.equal(saved.at, '10:00');
  assert.deepEqual(saved.events, [{ id: 'second', label: 'Leap day', date: '02-29', daysBefore: 3, scheduledSince: now.toISOString() }]);
  await assert.rejects(run('events', 'exact', '--event', 'third', 'Third', '01-01', '0', '--expected-definition', draft.expectedDefinition, '--save'), /changed/i);
});
