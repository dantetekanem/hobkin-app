import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryList, memorySave, memoryForget, memoryUndo } from '../src/cli/memory-window.mjs';

const undo = (current, after, before) => current === after ? { ok: true, current: before } : { ok: false, current };

test('memory changes and undo conform to a sequential version trace', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const current = () => memoryList(root).memories[0]?.version ?? null;
  const form = { name: 'reading', kind: 'preference', description: 'Reads novels' };
  const add = memorySave(root, form);
  assert.equal(add.saved, true);
  const change = memorySave(root, { ...form, description: 'Reads poetry', version: add.memory.version });
  assert.equal(change.saved, true);
  assert.deepEqual(change.memory.added, add.memory.added);
  for (const [record, before, after] of [[add, null, add.memory.version], [change, add.memory.version, change.memory.version]]) {
    const expected = undo(current(), after, before);
    const result = memoryUndo(root, { change: record.change });
    assert.deepEqual({ ok: result.ok, current: current() }, expected);
  }
  const forgot = memoryForget(root, { name: form.name, version: current() });
  assert.equal(forgot.forgot, true);
  assert.equal(current(), null);
  assert.equal(memoryUndo(root, { change: forgot.change }).ok, true);
  assert.equal(current(), add.memory.version);
});

test('comparator rejects an undo over a newer version', () => {
  assert.throws(() => assert.deepEqual({ ok: true, current: null }, undo('v2', 'v1', null)));
});
