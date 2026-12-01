import { rmSync } from 'node:fs';
import { after } from 'node:test';

// Per-test teardown closes applications and SQLite writers before the file releases their homes.
const homes = new Set();
export function removeAfterTests(directory) { homes.add(directory); }
after(() => {
  for (const directory of homes) rmSync(directory, { recursive: true, force: true });
  homes.clear();
});
