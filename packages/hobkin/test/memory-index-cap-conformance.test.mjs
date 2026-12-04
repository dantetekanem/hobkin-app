import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMemory, memoryIndex } from '../src/cli/memories.mjs';

function compare(index, names, cap) {
  assert.ok(Buffer.byteLength(index) <= cap, 'byte cap');
  const listed = [...index.matchAll(/^- ([^:]+):/gm)].map(match => match[1]);
  assert.deepEqual(listed, names.slice(0, listed.length), 'ordered prefix');
  if (listed.length < names.length) assert.match(index, new RegExp(`${names.length - listed.length} more were left out\\.$`));
}

test('bounded index keeps an ordered prefix and accounts for omitted memories', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-index-cap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = Array.from({ length: 40 }, (_, i) => `entry-${String(i).padStart(2, '0')}`);
  for (const [i, name] of names.entries()) {
    addMemory(root, { name, description: `${name} ${String.fromCodePoint(0x4e00 + i).repeat(100)}`, kind: 'user' }, { by: { kind: 'user' }, now: 1000 });
  }
  for (const cap of [4096, 8192]) compare(memoryIndex(root, { maxBytes: cap, by: null }), names, cap);
  assert.throws(() => compare('x'.repeat(4097), names, 4096), /byte cap/);
});
