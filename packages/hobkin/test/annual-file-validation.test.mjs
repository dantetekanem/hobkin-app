import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSchedule, loadSchedules, changeSchedule } from '../src/cli/schedules.mjs';
import { scheduleDefinition } from '../src/cli/checks.mjs';

const since = '2026-01-01T00:00:00.000Z';
const first = { id: 'one', label: 'Christmas', date: '12-25', daysBefore: 0, scheduledSince: since };
const second = { ...first, id: 'two' };
const data = { id: 'gifts', title: 'Gifts', enabled: false, enabledAt: since, at: '09:00', timezone: 'UTC', effort: 'low', harness: 'pi', cwd: '/', context: [], events: [first, second] };
const source = metadata => `---\n${JSON.stringify(metadata)}\n---\nFictional occasion list.\n`;

test('annual file format accepts two Christmas rows and rejects incompatible fields', () => {
  assert.deepEqual(parseSchedule(source(data), 'annual', 'fixture').events, data.events);
  for (const invalid of [{ extra: true }, { at: ['09:00'] }, { weekday: 2 }, { day: 25 }, { date: '2026-12-25' }, { enabledAt: undefined }]) {
    assert.throws(() => parseSchedule(source({ ...data, ...invalid }), 'annual', 'fixture'));
  }
});

test('a disabled annual file rejects invalid and stale edits but reloads a valid edit', t => {
  const root = mkdtempSync(join(tmpdir(), 'annual-file-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'routines', 'annual');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'gifts.md');
  writeFileSync(file, source(data));
  const original = readFileSync(file, 'utf8');
  const current = loadSchedules(root).schedules[0];
  assert.equal(current.enabled, false);
  for (const events of [[], [first, first], [{ ...first, date: '02-30' }], [{ ...first, daysBefore: 366 }], [{ ...first, extra: true }]]) {
    assert.throws(() => changeSchedule(root, 'gifts', { events, expectedDefinition: scheduleDefinition(current) }));
    assert.equal(readFileSync(file, 'utf8'), original);
  }

  const edited = [{ ...second, label: 'Spare gift' }, { ...first, id: 'three' }];
  const saved = changeSchedule(root, 'gifts', { events: edited, expectedDefinition: scheduleDefinition(current) }, '2026-06-01T00:00:00Z');
  assert.equal(saved.enabled, false);
  assert.deepEqual(loadSchedules(root).schedules[0].events.map(({ id, label }) => ({ id, label })), [
    { id: 'two', label: 'Spare gift' }, { id: 'three', label: 'Christmas' },
  ]);
  assert.throws(() => changeSchedule(root, 'gifts', { events: data.events, expectedDefinition: scheduleDefinition(current) }), /changed/i);
});
