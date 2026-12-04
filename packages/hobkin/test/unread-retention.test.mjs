import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepUnread, readUnread, forgetUnread } from '../src/cli/unread.mjs';

const words = ['first', 'second'];
const actions = [[], ['first'], ['second'], words, [...words].reverse(), 'open', 'forget'];

function checkTrace(root, trace, open = readUnread) {
  let expected = new Set();
  for (const action of trace) {
    if (action === 'forget') {
      forgetUnread(root);
      expected = new Set();
    } else if (action === 'open') {
      assert.deepEqual(open(root).map(entry => entry.text), [...expected]);
    } else {
      keepUnread(root, action);
      expected = new Set([...expected, ...action]);
    }
    assert.deepEqual(readUnread(root).map(entry => entry.text), [...expected]);
  }
}

test('bounded unread retention matches Keep, Open and Forget traces', () => {
  const root = mkdtempSync(join(tmpdir(), 'unread-retention-'));
  try {
    for (const first of actions) for (const second of actions) for (const third of actions) {
      forgetUnread(root);
      checkTrace(root, [first, second, third]);
    }
    forgetUnread(root);
    assert.throws(() => checkTrace(root, [['first'], 'open'], () => []), assert.AssertionError);
    forgetUnread(root);
    assert.throws(() => checkTrace(root, [words, 'open'], root => readUnread(root).reverse()), assert.AssertionError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
