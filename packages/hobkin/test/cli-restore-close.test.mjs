import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initialize } from '../src/cli/config.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';

for (const fail of [false, true]) {
  test(`restore keeps the home locked after closing SQLite and unlocks on ${fail ? 'failure' : 'success'}`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'hobkin-restore-lock-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const config = initialize(root, { cwd: root });
    const open = () => HobkinRuntime.open(root, config, {});
    const writer = await open();
    let called = false;
    const closing = writer.close({ beforeUnlock: async () => {
      called = true;
      await assert.rejects(open(), /already running/);
      if (fail) throw Error('restore failed');
    } });
    if (fail) await assert.rejects(closing, /restore failed/);
    else await closing;
    assert.ok(called);
    const next = await open();
    await next.close();
  });
}
