import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryList, memoryNowChange } from '../src/cli/memory-window.mjs';

const allowed = (current, supplied, next) => supplied === current
  ? { ok: true, value: next }
  : { ok: false, value: current };

test('Right now replaces only the list version the user read', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-now-trace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const initial = memoryList(root);
  const first = memoryNowChange(root, { action: 'add', text: 'Read a book', version: initial.nowVersion });
  assert.equal(first.ok, true);
  const versions = new Map([[initial.nowVersion, 'empty'], [first.nowVersion, 'Read a book']]);
  for (const supplied of [initial.nowVersion, first.nowVersion]) {
    const before = memoryList(root);
    const result = memoryNowChange(root, { action: 'replace', item: before.now[0], text: 'Walk outside', version: supplied });
    assert.deepEqual({ ok: result.ok, value: memoryList(root).now[0] }, allowed(versions.get(before.nowVersion), versions.get(supplied), 'Walk outside'));
  }
});

test('the comparator rejects replacing a list after its version changed', () => {
  assert.throws(() => assert.deepEqual({ ok: true, value: 'Walk outside' }, allowed('Read a book', 'empty', 'Walk outside')));
});
