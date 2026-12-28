import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ProofResultIndex } from '../src/cli/proof/result-index.mjs';

test('a large graph is parsed once across list readers and launches, never reused after replacement', t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-proof-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'proofs', 'one');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'result.json');
  const write = outcome => {
    writeFileSync(file + '.tmp', JSON.stringify({ outcome, stats: { distinct: 7 }, graph: { label: 'x'.repeat(200_000) } }));
    renameSync(file + '.tmp', file);
  };
  let reads = 0;
  const open = () => new ProofResultIndex(root, path => { reads++; return readFileSync(path, 'utf8'); });
  let index = open();
  const read = () => index.read('one', statSync(file, { bigint: true }));
  write('holds');
  read().stats.distinct = 0;
  assert.deepEqual(read(), { outcome: 'holds', stats: { distinct: 7 } });
  assert.equal(reads, 1);
  index.save(new Set(['one']));
  index = open();
  assert.equal(read().outcome, 'holds');
  assert.equal(reads, 1);
  write('error');
  assert.equal(read().outcome, 'error');
  assert.equal(reads, 2);
  index.save(new Set(['one']));
  writeFileSync(index.file, readFileSync(index.file, 'utf8').replace('error', 'holds'));
  index = open();
  assert.equal(read().outcome, 'error');
  assert.equal(reads, 3, 'a corrupted index is disposable');
  index.save(new Set());
  assert.ok(!readFileSync(index.file, 'utf8').includes('error'));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).graph.label.length, 200_000);

  index = open();
  writeFileSync(file, '{"outcome":"broken"}');
  assert.equal(read().outcome, 'broken');
  assert.equal(read().outcome, 'broken');
  assert.equal(reads, 4, 'small records share a source read during startup too');
  index.save(new Set(['one']));
  assert.ok(!readFileSync(index.file, 'utf8').includes('broken'), 'small records stay out of the disk cache');
});
