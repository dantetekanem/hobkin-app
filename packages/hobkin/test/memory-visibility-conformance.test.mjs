import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMemory, runIndex, recallMemories } from '../src/cli/memories.mjs';

const check = (restricted, listed, recalled) => {
  assert.equal(listed, !restricted);
  assert.equal(recalled, !restricted);
};

test('routine index and recall omit restricted synthetic memories', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-visibility-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixtures = [
    { name: 'fiction', description: 'Reads novels', kind: 'preference' },
    { name: 'walks', description: 'Walks outside', kind: 'preference', private: true },
  ];
  for (const memory of fixtures) addMemory(root, memory, { by: { kind: 'user' } });
  const index = runIndex(root, undefined, { by: null });
  for (const memory of fixtures) check(Boolean(memory.private), index.includes(`- ${memory.name}:`), recallMemories(root, { name: memory.name }).length === 1);
});

test('visibility comparator rejects disclosure of a restricted synthetic entry', () => assert.throws(() => check(true, true, false)));
