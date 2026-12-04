import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suggestMemory, inboxToTell, markInboxHeard } from '../src/cli/inbox.mjs';
import { readMemories } from '../src/cli/memories.mjs';

const compare = (pending, count) => assert.equal(count, pending ? 1 : 0);

test('a repeated pending suggestion has one inbox entry and no stored memory', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-suggestion-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const request = { from: 'Reading job', runId: 'reading-job', memory: { kind: 'preference', description: 'Reads novels' } };
  const now = Date.now();
  const entries = () => inboxToTell(root, now);
  compare(false, entries().length);
  const first = suggestMemory(root, request, now);
  compare(true, entries().length);
  assert.equal(suggestMemory(root, request, now).id, first.id);
  compare(true, entries().length);
  assert.equal(entries()[0].from, request.from);
  markInboxHeard(root, entries());
  compare(false, entries().length);
  assert.notEqual(suggestMemory(root, request, now).id, first.id);
  compare(true, entries().length);
  assert.deepEqual(readMemories(root).memories, []);
});

test('suggestion comparator rejects duplicate pending entries', () => assert.throws(() => compare(true, 2)));
