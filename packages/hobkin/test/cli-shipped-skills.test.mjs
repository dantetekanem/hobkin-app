import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkills } from '@earendil-works/pi-coding-agent';
import { SHIPPED_SKILLS, TLA_SKILL } from '../src/cli/skills-extension.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { initialize } from '../src/cli/config.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const skillFile = name => fileURLToPath(new URL(`../src/skills/${name}/SKILL.md`, import.meta.url));

test('Pi discovers each packaged skill by default without diagnostics', t => {
  const agentDir = mkdtempSync(join(tmpdir(), 'hobkin-shipped-skills-'));
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));

  const { skills, diagnostics } = loadSkills({ cwd: agentDir, agentDir, skillPaths: SHIPPED_SKILLS, includeDefaults: false });

  assert.deepEqual(skills.map(({ name, filePath }) => ({ name, filePath })), [
    { name: 'tla-plus', filePath: TLA_SKILL },
    { name: 'hegel', filePath: skillFile('hegel') },
    { name: 'copywriting', filePath: skillFile('copywriting') },
    { name: 'stop-slop', filePath: skillFile('stop-slop') },
    { name: 'eli5', filePath: skillFile('eli5') },
    { name: 'pre-deploy-check', filePath: skillFile('pre-deploy-check') },
  ]);
  assert.deepEqual(diagnostics, []);
});

test('main and durable Pi load only shipped skills and individually linked Hobkin picks', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-skill-selection-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, 'test-agent');
  for (const name of ['picked', 'unpicked']) {
    const folder = join(agentDir, 'skills', name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: Test skill.\n---\n`);
  }
  const config = initialize(root, { cwd: root });
  const selection = join(root, 'skills');
  mkdirSync(selection, { recursive: true });
  const shipped = ['copywriting', 'eli5', 'hegel', 'pre-deploy-check', 'stop-slop', 'tla-plus'];
  for (const pick of [false, true]) {
    if (pick) {
      symlinkSync(join(agentDir, 'skills/picked'), join(selection, 'picked'));
      writeFileSync(join(selection, '.DS_Store'), '');
    }
    const expected = pick ? [...shipped, 'picked'].sort() : shipped;
    const main = await fakePi(root).createMain({ root, config });
    try { assert.deepEqual(main.resourceLoader.getSkills().skills.map(s => s.name).sort(), expected); }
    finally { main.dispose(); }

    const { command, args } = buildInvocation({ id: crypto.randomUUID(), cwd: root, harness: 'pi', purpose: 'durable',
      warm: true, model: null, effort: 'medium', extensions: [], sessionFile: join(root, 'durable.jsonl') }, root);
    const reply = execFileSync(command, args, { cwd: root, encoding: 'utf8', timeout: 10000,
      env: { ...process.env, HOME: root, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', PI_TELEMETRY: '0' },
      input: '{"type":"get_commands"}\n' });
    const { data } = JSON.parse(reply.trim());
    assert.deepEqual(data.commands.filter(c => c.source === 'skill').map(c => c.name).sort(), expected.map(name => `skill:${name}`));
  }
});
