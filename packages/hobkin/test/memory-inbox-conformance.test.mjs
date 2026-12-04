import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remember, inboxToTell, markInboxHeard } from '../src/cli/inbox.mjs';
import { readMemories } from '../src/cli/memories.mjs';

const compare = (saved, heard, count) => assert.equal(count, saved && !heard ? 1 : 0);

test('a saved memory remains news until its inbox receipt is acknowledged', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-inbox-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const entries = () => inboxToTell(root, now);
  compare(false, false, entries().length);
  const result = remember(root, { words: ['Prefers novels'], from: 'Reading session' }, now, { env: {} });
  assert.ok(result.memory);
  assert.equal(readMemories(root).memories.length, 1);
  compare(true, false, entries().length);
  const news = entries();
  compare(true, false, entries().length);
  markInboxHeard(root, news);
  compare(true, true, entries().length);
});

test('inbox comparator rejects repeating acknowledged news', () => assert.throws(() => compare(true, true, 1)));
