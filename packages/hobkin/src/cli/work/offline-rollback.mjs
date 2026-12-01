import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

// Runs in the guest, in a fresh process for each checkout. Import the *active* runtime, not the verifier's copy.
const probe = `
  import assert from 'node:assert/strict';
  import { initialize, loadConfig } from './packages/hobkin/src/cli/config.mjs';
  import { HobkinRuntime } from './packages/hobkin/src/cli/runtime.mjs';
  import { fileItem, readItems, readMode } from './packages/hobkin/src/cli/work/store.mjs';
  const [action, root, marker] = process.argv.slice(1);
  const config = action === 'seed' ? initialize(root, { cwd: process.cwd() }) : loadConfig(root);
  const runtime = await HobkinRuntime.open(root, config);
  try {
    if (action === 'seed') {
      fileItem(root, 'recovery', { key: marker, kind: 'fix', title: marker, brief: 'Recovery probe' });
      assert.equal(await runtime.admit({ id: marker, kind: 'background' }), true);
      await runtime.finish(marker, { status: 'completed', text: marker, cost: null });
    }
    assert.equal(readMode(root).enabled, false);
    assert.equal(readItems(root, 'recovery').find(item => item.key === marker)?.title, marker);
    assert.equal((await runtime.state()).runs[marker]?.result?.text, marker);
    console.log(JSON.stringify({ marker, runtime: process.versions.bun ? 'bun' : 'node' }));
  } finally { await runtime.close(); }
`;

/** Guest only. Owner has already bound and exported both commits and installed each tree's frozen dependencies. */
export async function rehearseCheckoutPair({ scratch, candidate, prior, env, candidateRuntime, priorRuntime }) {
  const active = join(scratch, 'active');
  const records = join(scratch, 'recovery-home');
  await mkdir(records);
  const marker = randomUUID();
  for (const [action, tree, runtime] of [['seed', candidate, candidateRuntime], ['recover', prior, priorRuntime]]) {
    await rename(tree, active);
    try {
      const { stdout } = await exec(runtime, ['--input-type=module', '-e', probe, action, records, marker], {
        cwd: active, env, timeout: 60000, maxBuffer: 1024 * 1024,
      });
      assert.deepEqual(JSON.parse(stdout.trim()), { marker, runtime: runtime.endsWith('/bun') ? 'bun' : 'node' });
    } finally { await rename(active, tree); }
  }
}

