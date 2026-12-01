import { removeAfterTests } from './helpers/fixture-home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { HobkinRunner, nextOccurrence, dueOccurrence } from '../src/cli/runner.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { changeSchedule, parseSchedule, loadSchedules } from '../src/cli/schedules.mjs';
import { scheduleDefinition } from '../src/cli/checks.mjs';

const start = '2026-01-01T00:00:00.000Z';
const event = (id, date = '01-02', daysBefore = 10) => ({ id, label: `Gift ${id}`, date, daysBefore, scheduledSince: start });
const base = { id: 'gifts', title: 'Gift reminders', enabled: true, enabledAt: start, at: '09:00', timezone: 'UTC', effort: 'low', harness: 'pi', context: [], events: [event('a'), event('b')] };
const source = fields => `---\n${JSON.stringify(fields)}\n---\nRemind me about the named occasion.\n`;
function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'annual-')));
  removeAfterTests(root);
  const config = { ...initialize(root, { cwd: root }), initializedAt: start };
  const dir = join(root, 'routines/annual');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'gifts.md');
  writeFileSync(file, source({ ...base, cwd: root }));
  const current = () => loadSchedules(root).schedules[0];
  return { root, config, file, current };
}

test('annual mutations validate before writing and stamp only added or rescheduled rows', t => {
  const { root, file, current } = home(t);
  const edit = (events, now) => changeSchedule(root, 'gifts', { events, expectedDefinition: scheduleDefinition(current()) }, now);
  const rows = base.events.map(({ scheduledSince, ...row }) => row);
  const now = '2026-12-27T00:00:00.000Z';
  const unchanged = readFileSync(file, 'utf8');
  for (const events of [[], [rows[0], rows[0]], [{ ...rows[0], date: '02-30' }], [{ ...rows[0], surprise: true }], [{ ...rows[0], daysBefore: -1 }]]) {
    assert.throws(() => edit(events, now));
    assert.equal(readFileSync(file, 'utf8'), unchanged);
  }
  const old = scheduleDefinition(current());
  const updated = edit([{ ...rows[1], label: 'Renamed' }, { ...rows[0], daysBefore: 12 }, { ...rows[0], id: 'c' }], now);
  assert.deepEqual(updated.events.map(e => e.scheduledSince), [start, now, now]);
  assert.throws(() => changeSchedule(root, 'gifts', { events: rows, expectedDefinition: old }), /changed/i);
  const due = dueOccurrence(updated, now);
  assert.equal(due.occasion.label, 'Renamed');
  assert.equal(dueOccurrence(updated, now, { runs: [due] }), null);
  assert.equal(dueOccurrence({ ...updated, enabledAt: now }, now), null);
  assert.equal(dueOccurrence(updated, '2027-01-03T00:00:00Z'), null);
});

test('annual forecast uses valid occasion years and subtracts calendar days in the routine zone', () => {
  const schedule = parseSchedule(source({ ...base, cwd: '/', timezone: 'America/Toronto', events: [event('leap', '02-29', 0)] }), 'annual', 'test');
  assert.equal(nextOccurrence(schedule, '2096-03-01T12:00:00Z').scheduledAt, '2104-02-29T14:00:00.000Z');
  assert.equal(nextOccurrence({ ...schedule, events: [event('dst', '03-09', 2)] }, start).scheduledAt, '2026-03-07T14:00:00.000Z');
});

test('hold release admits still-useful catch-up once and skips expired occasions', async t => {
  const { root, config, current } = home(t);
  const runtime = await HobkinRuntime.open(root, config);
  t.after(() => runtime.close());
  const definition = scheduleDefinition(current());
  let clock = '2027-01-01T10:00:00Z';
  const release = '2027-01-02T09:00:00.000Z';
  await runtime.change(state => {
    for (const day of ['2026-12-31', '2027-01-01']) {
      state.runs[day] = { id: day, kind: 'background', scheduleId: 'gifts', definition, status: 'failed', finishedAt: day + 'T09:00:00Z' };
    }
  });
  const runner = new HobkinRunner({ root, runtime, config, now: () => new Date(clock), runHarness: async () => ({ status: 'completed', text: 'ok' }) });
  await runner.tick();
  const held = (await runner.snapshot()).schedules[0].nextRun;
  assert.equal(held.state, 'held');
  assert.equal(held.until, release);
  assert.equal(held.at, release);
  assert.equal(held.occasion.label, 'Gift a');
  clock = release;
  await runner.tick();
  await Promise.all(runner.jobs.values());
  assert.equal(Object.values((await runtime.state()).runs).filter(run => run.occasion).length, 1);
  clock = '2027-01-03T00:01:00Z';
  await runner.tick();
  assert.equal(Object.values((await runtime.state()).runs).filter(run => run.occasion).length, 1);
});

test('late same-time occasions serialize and survive restart; manual run consumes neither', async t => {
  const { root, config } = home(t);
  const prompts = [];
  async function open() {
    const runtime = await HobkinRuntime.open(root, config);
    const runner = new HobkinRunner({ root, runtime, config, now: () => new Date('2026-12-27T00:00:00Z'), runHarness: async ({ prompt }) => {
      prompts.push(JSON.parse(prompt).input?.occasion?.label ?? null);
      return { status: 'completed', text: 'ok' };
    } });
    return { runner, runtime };
  }
  let { runner, runtime } = await open();
  try {
    await runner.trigger('gifts', 'manual');
    await Promise.all(runner.jobs.values());
    await runner.tick();
    await Promise.all(runner.jobs.values());
    assert.equal((await runner.snapshot()).schedules[0].nextRun.at, '2026-12-23T09:00:00.000Z');
    await runtime.close();
    ({ runner, runtime } = await open());
    await runner.tick();
    await Promise.all(runner.jobs.values());
    await runner.tick();
    assert.deepEqual(prompts, [null, 'Gift a', 'Gift b']);
    const runs = Object.values((await runtime.state()).runs).filter(run => run.occasion);
    assert.deepEqual(runs.map(run => run.occasion.date), ['2027-01-02', '2027-01-02']);
  } finally { await runtime.close(); }
});
