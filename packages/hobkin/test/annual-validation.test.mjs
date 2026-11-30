import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAnnual } from '../src/cli/annual.mjs';

const since = '2026-01-01T00:00:00.000Z';
const first = { id: 'a', label: 'Christmas', date: '12-25', daysBefore: 0, scheduledSince: since };
const second = { ...first, id: 'b', daysBefore: 365 };
const definition = { events: [first, second], at: '09:00', enabledAt: since };

test('annual occasion data accepts repeated labels with distinct IDs and both lead boundaries', () => {
  assert.doesNotThrow(() => validateAnnual(definition));
  assert.doesNotThrow(() => validateAnnual({ ...definition, events: [{ ...first, date: '02-29' }] }));
});

test('annual occasion data rejects invalid row shapes without mutating the input', () => {
  const invalidLists = [
    [], [first, first], [{ ...first, unknown: true }],
    [{ ...first, date: '02-30' }], [{ ...first, daysBefore: -1 }],
    [{ ...first, daysBefore: 366 }], [{ ...first, daysBefore: 1.5 }],
    [{ ...first, label: 'two\nlines' }], [{ ...first, scheduledSince: '' }],
    Array.from({ length: 101 }, (_, i) => ({ ...first, id: `row-${i}` })),
  ];
  for (const events of invalidLists) {
    const invalid = { ...definition, events };
    const before = structuredClone(invalid);
    assert.throws(() => validateAnnual(invalid));
    assert.deepEqual(invalid, before);
  }
});
