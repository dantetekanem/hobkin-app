import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryList, memoryNowChange } from '../src/cli/memory-window.mjs';

const fixture = t => {
  const root = mkdtempSync(join(tmpdir(), 'right-now-native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const change = (root, action) => memoryNowChange(root, { version: memoryList(root).nowVersion, ...action });

test('native rows distinguish duplicates and undo restores their exact position only once', t => {
  const root = fixture(t);
  const path = join(root, 'memory.md');
  writeFileSync(path, '- Same\n- Middle\n- Same\n');
  const result = change(root, { action: 'replace', row: 3, item: 'Same', text: 'Different' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.now, ['Same', 'Middle', 'Different']);
  assert.match(result.receipt, /^now-[0-9a-f-]{36}$/);
  const removed = change(root, { action: 'remove', row: 2, item: 'Middle' });
  assert.deepEqual(removed.now, ['Same', 'Different']);
  assert.equal(change(root, { action: 'undo', receipt: result.receipt }).ok, false);
  const undone = change(root, { action: 'undo', receipt: removed.receipt });
  assert.equal(undone.ok, true);
  assert.deepEqual(undone.now, ['Same', 'Middle', 'Different']);
  assert.equal(change(root, { action: 'undo', receipt: removed.receipt }).ok, false);
  assert.equal(change(root, { action: 'undo', receipt: result.receipt }).ok, false, 'undo itself made a later edit');
  assert.equal(readFileSync(path, 'utf8'), '- Same\n- Middle\n- Different\n');
  assert.equal(existsSync(join(root, 'memories')), false);
});

test('a private unrelated home, stale row, old revision, and later same-content edit never receive original undo authority', t => {
  const root = fixture(t), other = fixture(t);
  const version = memoryList(root).nowVersion;
  const path = join(root, 'memory.md');
  writeFileSync(path, '- Temporary synthetic line\n');
  rmSync(path);
  assert.notEqual(memoryList(root).nowVersion, version, 'an intervening creation and removal is a later revision');
  assert.equal(memoryNowChange(root, { action: 'add', text: 'Old missing observation', version }).ok, false);
  assert.equal(change(root, { action: 'remove', row: 1, item: 'Missing' }).ok, false);
  const added = change(root, { action: 'add', text: 'Synthetic line' });
  assert.equal(added.ok, true);
  assert.equal(memoryNowChange(root, { action: 'remove', row: 1, item: 'Synthetic line', version }).ok, false);
  assert.equal(change(root, { action: 'remove', row: 1, item: 'Wrong words' }).ok, false);
  assert.equal(change(other, { action: 'undo', receipt: added.receipt }).ok, false);
  writeFileSync(join(root, 'memory.md'), '- Changed elsewhere\n');
  writeFileSync(join(root, 'memory.md'), '- Synthetic line\n');
  assert.notEqual(memoryList(root).nowVersion, added.nowVersion);
  assert.equal(change(root, { action: 'undo', receipt: added.receipt }).ok, false);
  assert.deepEqual(memoryList(root).now, ['Synthetic line']);
  mkdirSync(join(other, 'memory.md'));
  assert.equal(change(other, { action: 'add', text: 'No replacement' }).ok, false);
});
