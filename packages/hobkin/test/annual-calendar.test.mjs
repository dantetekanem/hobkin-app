import assert from 'node:assert/strict';
import test from 'node:test';
import { annualSlots } from '../src/cli/annual.mjs';

function calendar(date, daysBefore, today) {
  const since = '2025-01-01T00:00:00.000Z';
  const definition = {
    id: 'gifts', enabledAt: since,
    events: [{ id: 'occasion', label: 'Gift', date, daysBefore, scheduledSince: since }],
  };
  return annualSlots(definition, today, [], null, ({ year, month, day }) => {
    const scheduledAt = new Date(Date.UTC(year, month - 1, day, 9)).toISOString();
    return { scheduledAt, localDate: scheduledAt.slice(0, 10) };
  }, 8).map(slot => [slot.occasion.date, slot.localDate]);
}

test('calendar dates subtract whole days across a year boundary', () => {
  const rows = calendar('01-02', 10, { year: 2026, month: 12, day: 1 });
  assert.deepEqual(rows[0], ['2027-01-02', '2026-12-23']);
});

test('calendar dates skip non-leap century years and preserve a leap-day lead', () => {
  const rows = calendar('02-29', 1, { year: 2096, month: 3, day: 1 });
  assert.deepEqual(rows, [['2104-02-29', '2104-02-28']]);
});

test('calendar dates count calendar days across spring daylight saving weekend', () => {
  const rows = calendar('03-09', 2, { year: 2026, month: 1, day: 1 });
  assert.deepEqual(rows[0], ['2026-03-09', '2026-03-07']);
});
