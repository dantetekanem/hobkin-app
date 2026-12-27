import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryIndex } from '../src/cli/memory-index.mjs';

test('a Finder launch can run the Bun-installed qmd with no node or qmd on PATH', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-finder-'));
  const before = { PATH: process.env.PATH, BUN_INSTALL: process.env.BUN_INSTALL };
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  process.env.PATH = '/usr/bin:/bin';
  process.env.BUN_INSTALL = join(root, 'Bun installation');
  mkdirSync(join(root, 'runtime'));
  const bin = join(process.env.BUN_INSTALL, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'qmd'), '#!/usr/bin/env node\nconsole.log(process.argv.at(-1), process.env.INDEX_PATH)', { mode: 0o755 });
  assert.equal((await new MemoryIndex({ root }).qmd('status')).trim(), 'status ' + join(root, 'runtime/.qmd/index.sqlite'));
});
