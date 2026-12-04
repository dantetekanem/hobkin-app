import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMemory, memorySnapshot, recallMemories } from '../src/cli/memories.mjs';

const compare = (until, today, listed, recalled) => {
  assert.equal(listed, until === null || until >= today);
  assert.equal(recalled, true);
};

test('a passed day leaves the index but remains available in recall', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-expiry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const items = [['undated', null], ['event-day', '2026-11-23']];
  for (const [name, until] of items) addMemory(root, { name, until, description: name, kind: 'date' }, { by: { kind: 'user' } });
  for (const today of ['2026-11-22', '2026-11-23', '2026-11-24']) {
    const now = Date.parse(`${today}T12:00:00Z`);
    const index = memorySnapshot(root, { now, by: null });
    for (const [name, until] of items) {
      compare(until, today, index.entries.some(entry => entry.name === name), recallMemories(root, { name }, { now }).length === 1);
      assert.equal(index.index.includes(`- ${name}:`), until === null || until >= today);
    }
  }
});

test('expiry comparator rejects listing a passed day', () => assert.throws(() => compare('2026-11-23', '2026-11-24', true, true)));
