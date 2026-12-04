import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryList, memorySave } from '../src/cli/memory-window.mjs';

const compare = (refuse, saved, count) => {
  assert.equal(saved, !refuse);
  assert.equal(count, refuse ? 0 : 1);
};

test('the window refuses a classified synthetic secret without creating a memory', t => {
  for (const [description, refuse] of [['Password: example-only-123', true], ['Reads novels', false]]) {
    const root = mkdtempSync(join(tmpdir(), 'memory-validation-'));
    try {
      const result = memorySave(root, { name: 'example', kind: 'preference', description });
      compare(refuse, result.saved, memoryList(root).memories.length);
      if (refuse) assert.match(result.message, /secret/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('validation comparator rejects saving a classified secret', () => assert.throws(() => compare(true, true, 1)));
