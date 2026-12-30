import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize, loadConfig } from '../src/cli/config.mjs';
import { formatSchedule, loadSchedules } from '../src/cli/schedules.mjs';
import { nextOccurrence } from '../src/cli/runner.mjs';
import { readRoutineInventory } from '../src/cli/routine-reader-store.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';

function fixture(t, initializedAt = new Date().toISOString()) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-routine-reader-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root, now: initializedAt });
  const write = (id, extra = {}, filename = id) => {
    const { cadence = 'daily', ...metadata } = extra;
    const schedule = { id, title: `Routine ${id}`, at: '17:00', timezone: 'Pacific/Auckland', enabled: true,
      cwd: root, context: [], harness: 'pi', effort: 'low', ...metadata, cadence, prompt: 'SECRET raw routine instructions' };
    writeFileSync(join(root, 'routines', cadence, `${filename}.md`), formatSchedule(schedule));
  };
  return { root, write };
}
const snapshot = root => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name)).toString('base64')]));

test('native schedule dates use the canonical timezone calendar, reports match exact schedule IDs, no private fields escape', async t => {
  const { root, write } = fixture(t);
  write('check');
  write('off', { enabled: false });
  atomicJson(join(root, 'runtime/view.json'), { version: 1, reports: [
    { id: 'published:1', title: 'Published title', scheduleId: 'check', at: '2025-05-01T00:00:00.000Z', body: 'SECRET body' },
    { id: 'not-this', title: 'Published title', scheduleId: 'check-other', at: '2025-05-02T00:00:00.000Z', body: 'SECRET body' },
  ] });
  const before = snapshot(root);
  const actual = await readRoutineInventory(root);
  assert.equal(actual.status, 'available');
  const row = actual.routines.find(row => row.id === 'check');
  const schedule = loadSchedules(root).schedules.find(row => row.id === 'check');
  assert.equal(row.state, 'scheduled');
  assert.equal(row.enabled, true);
  assert.equal(row.cadence, 'daily');
  assert.equal(row.nextOccurrence, nextOccurrence(schedule, new Date(), { notBefore: loadConfig(root).initializedAt }).scheduledAt);
  assert.deepEqual(row.reports, [{ id: 'published:1', title: 'Published title', date: '2025-05-01T00:00:00.000Z', showCommand: 'reports show published:1' }]);
  const off = actual.routines.find(row => row.id === 'off');
  assert.equal(off.state, 'disabled');
  assert.equal(off.enabled, false);
  assert.equal(off.cadence, 'daily');
  assert.doesNotMatch(JSON.stringify(actual), /SECRET|hobkin-routine-reader-|check-other/);
  assert.deepEqual(snapshot(root), before);
});

test('duplicate native IDs are ambiguous, malformed files are broken, absent or malformed home is unavailable', async t => {
  const { root, write } = fixture(t);
  write('same');
  write('same', {}, 'different-name');
  writeFileSync(join(root, 'routines/daily/broken.md'), 'SECRET BAD CONTENT');
  const { routines } = await readRoutineInventory(root);
  assert.equal(routines.filter(row => row.state === 'ambiguous').length, 1);
  assert.equal(routines.find(row => row.id === 'same').nextOccurrence, null);
  assert.equal(routines.filter(row => row.state === 'broken').length, 1);
  assert.doesNotMatch(JSON.stringify(routines), /SECRET|hobkin-routine-reader-/);
  assert.deepEqual(await readRoutineInventory(join(root, 'missing')), { status: 'unavailable', routines: [] });
});

test('persisted failed attempts create a hold without opening the mutable runtime', async t => {
  const { root, write } = fixture(t);
  write('held');
  const config = loadConfig(root);
  const runtime = await HobkinRuntime.open(root, config);
  try {
    await runtime.change(state => {
      for (const id of ['one', 'two']) state.runs[id] = { id, scheduleId: 'held', status: 'failed', finishedAt: new Date().toISOString(), result: { text: 'PRIVATE failure detail' } };
    });
  } finally { await runtime.close(); }
  const before = snapshot(root);
  const { routines } = await readRoutineInventory(root);
  const held = routines.find(row => row.id === 'held');
  assert.equal(held.state, 'held');
  assert.equal(held.enabled, true);
  assert.equal(held.cadence, 'daily');
  assert.ok(Date.parse(held.nextOccurrence) > Date.now());
  assert.doesNotMatch(JSON.stringify(held), /PRIVATE/);
  assert.deepEqual(snapshot(root), before);
});

test('slow SQLite receipt reads log only timings and run three queries regardless of routine count', async t => {
  const { root, write } = fixture(t);
  write('one');
  const runtime = await HobkinRuntime.open(root, loadConfig(root));
  try {
    await runtime.change(state => { state.runs.private = { id: 'private', scheduleId: 'one', status: 'completed' }; });
  } finally { await runtime.close(); }
  const inspect = async step => {
    let time = 0;
    const warnings = [];
    const result = await readRoutineInventory(root, {
      receiptDiagnostics: { clock: () => (time += step), warn: line => warnings.push(line) },
    });
    assert.equal(result.status, 'available');
    assert.equal(result.routines.find(row => row.id === 'one').state, 'scheduled');
    return warnings;
  };
  assert.deepEqual(await inspect(1), []);
  const slow = ['Hobkin SQLite routine receipts: 3 queries; documents=110ms, base=110ms, deltas=110ms'];
  assert.deepEqual(await inspect(110), slow);
  for (let n = 0; n < 24; n++) write(`more-${n}`);
  assert.deepEqual(await inspect(110), slow);
});

test('annual leap-day notice uses timezone-aware reminder date and excludes an admitted occurrence', async t => {
  const initializedAt = '2025-01-01T00:00:00.000Z';
  const now = new Date('2026-03-01T12:00:00Z');
  const { root, write } = fixture(t, initializedAt);
  write('annual', { cadence: 'annual', enabledAt: initializedAt, timezone: 'Pacific/Auckland', at: '17:00',
    events: [{ id: 'occasion', label: 'SECRET occasion label', date: '02-29', daysBefore: 1, scheduledSince: initializedAt }] });
  const row = (await readRoutineInventory(root, { now })).routines.find(row => row.id === 'annual');
  assert.equal(row.enabled, true);
  assert.equal(row.cadence, 'annual');
  assert.equal(row.nextOccurrence, '2028-02-28T04:00:00.000Z');
  assert.doesNotMatch(JSON.stringify(row), /SECRET/);
  const runtime = await HobkinRuntime.open(root, loadConfig(root));
  try {
    await runtime.change(state => {
      const id = 'annual:annual:occasion:2028';
      state.runs[id] = { id, scheduleId: 'annual', status: 'completed', scheduledAt: row.nextOccurrence, finishedAt: '2028-02-28T04:01:00.000Z' };
    });
  } finally { await runtime.close(); }
  const admitted = (await readRoutineInventory(root, { now })).routines.find(row => row.id === 'annual');
  assert.equal(admitted.nextOccurrence, '2032-02-28T04:00:00.000Z');
});

test('unreadable run history never becomes a guessed schedule and unavailable reports are distinguishable', async t => {
  const { root, write } = fixture(t);
  write('enabled');
  write('disabled', { enabled: false });
  mkdirSync(join(root, 'runtime'), { recursive: true });
  writeFileSync(join(root, 'runtime/hobkin.sqlite'), 'PRIVATE corrupt receipts');
  writeFileSync(join(root, 'runtime/view.json'), 'PRIVATE corrupt reports');
  const before = snapshot(root);
  const { status, routines } = await readRoutineInventory(root);
  assert.equal(status, 'available');
  const enabled = routines.find(row => row.id === 'enabled');
  assert.equal(enabled.state, 'unavailable');
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.cadence, 'daily');
  assert.equal(enabled.nextOccurrence, null);
  assert.equal(enabled.reportsAvailable, false);
  const disabled = routines.find(row => row.id === 'disabled');
  assert.equal(disabled.state, 'disabled');
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.cadence, 'daily');
  assert.doesNotMatch(JSON.stringify(routines), /PRIVATE/);
  assert.deepEqual(snapshot(root), before);
});

test('an active runtime WAL supplies committed admissions without opening another runtime owner', async t => {
  const initializedAt = '2025-01-01T00:00:00.000Z';
  const now = new Date('2026-01-01T09:30:00.000Z');
  const { root, write } = fixture(t, initializedAt);
  write('daily', { at: '09:00', timezone: 'UTC' });
  const runtime = await HobkinRuntime.open(root, loadConfig(root));
  try {
    const id = 'daily:2026-01-01';
    await runtime.change(state => {
      state.runs[id] = { id, scheduleId: 'daily', status: 'completed', scheduledAt: '2026-01-01T09:00:00.000Z', finishedAt: '2026-01-01T09:01:00.000Z' };
    });
    const before = await runtime.state();
    const { routines } = await readRoutineInventory(root, { now });
    assert.equal(routines[0].nextOccurrence, '2026-01-02T09:00:00.000Z');
    assert.deepEqual(await runtime.state(), before);
  } finally { await runtime.close(); }
});

test('incomplete migration fails closed before any read from the old home', async t => {
  const { root, write } = fixture(t);
  write('old');
  mkdirSync(join(root, 'migration'));
  const before = snapshot(root);
  assert.deepEqual(await readRoutineInventory(root), { status: 'unavailable', routines: [] });
  assert.deepEqual(snapshot(root), before);
});
