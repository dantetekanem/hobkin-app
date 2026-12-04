import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMemory, changeMemory } from '../src/cli/memories.mjs';
import { memoryList, memorySave } from '../src/cli/memory-window.mjs';

const expected = (unconfirmed, keep) => unconfirmed && !keep;

test('ordinary edits leave confirmation unchanged and a window save keeps the memory', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-confirmation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const form = { name: 'reading', kind: 'preference', description: 'Reads novels' };
  const actor = { by: { kind: 'user' } };
  const added = addMemory(root, form, { ...actor, unconfirmed: true });
  assert.equal(added.memory.unconfirmed, true);
  const flag = () => Boolean(memoryList(root).memories[0].unconfirmed);
  let previous = flag();
  const edit = changeMemory(root, form.name, { description: 'Reads poetry' }, actor);
  assert.equal(flag(), expected(previous, false));
  previous = flag();
  const kept = memorySave(root, { ...form, version: edit.memory.version });
  assert.equal(kept.saved, true);
  assert.equal(flag(), expected(previous, true));
  changeMemory(root, form.name, { description: 'Reads fiction' }, actor);
  assert.equal(flag(), expected(false, false));
});

test('confirmation comparator rejects keeping on an ordinary edit', () => assert.throws(() => assert.equal(false, expected(true, false))));
