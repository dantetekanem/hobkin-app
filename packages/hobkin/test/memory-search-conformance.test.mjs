import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMemory, recallMemories } from '../src/cli/memories.mjs';

test('runtime recall includes a memory precisely when each word matches a field', t => {
  for (let mask = 0; mask < 64; mask++) {
    const root = mkdtempSync(join(tmpdir(), 'memory-search-trace-'));
    try {
      const fields = ['name', 'description', 'text'].map((field, index) => [field, ...['oak', 'elm'].filter((_, word) => mask & (1 << (index * 2 + word)))].join('-'));
      addMemory(root, { name: fields[0], description: fields[1], text: fields[2], kind: 'user' }, { by: { kind: 'user' } });
      const expected = [0, 1].every(word => [0, 1, 2].some(field => mask & (1 << (field * 2 + word))));
      assert.equal(recallMemories(root, { words: 'oak elm' }).length === 1, expected, `mask ${mask}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
