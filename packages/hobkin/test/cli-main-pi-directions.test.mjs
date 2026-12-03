import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { fakePi } from './helpers/pi-session.mjs';

// The main chat reads no context files of its own, so it is the one agent that would miss the user's Pi AGENTS.md. It
// gets that file as Pi reads it, live and once, and never hobkin's AGENTS.md, which reaches it in its directions.
test("the main chat reads Pi's own AGENTS.md once, and no other context file", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-main-pi-directions-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = initialize(root, { cwd: root });
  writeFileSync(join(root, 'AGENTS.md'), '# Hobkin directions\n\n- Hobkin only.\n');
  const pi = fakePi(root);
  const agentDir = join(root, 'test-agent');
  mkdirSync(agentDir, { recursive: true });

  const read = async () => {
    const main = await pi.createMain({ root, config });
    try { return main.resourceLoader.getAgentsFiles().agentsFiles; } finally { main.dispose(); }
  };

  assert.deepEqual(await read(), [], 'no Pi AGENTS.md, nothing to read');

  writeFileSync(join(agentDir, 'AGENTS.md'), '- Prove claims.\n');
  assert.deepEqual(await read(), [{ path: join(agentDir, 'AGENTS.md'), content: '- Prove claims.\n' }]);

  // Read again for each conversation, so an edit to Pi's file reaches the next one.
  writeFileSync(join(agentDir, 'AGENTS.md'), '- Prove claims.\n- Cite sources.\n');
  assert.deepEqual((await read()).map(file => file.content), ['- Prove claims.\n- Cite sources.\n']);
});
