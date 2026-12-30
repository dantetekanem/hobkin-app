import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, initialize, loadConfig, validateConfig } from '../src/cli/config.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { LAUNCHER_KINDS, launcherFilterArgs } from '../src/cli/launcher-profile.mjs';
import { loadSkillExtension } from '../src/cli/load-skill-extension.mjs';
import { toolLoadingExtension } from '../src/cli/tool-loading-extension.mjs';
import { codeToolGuardExtension } from '../src/cli/code-tool-crash.mjs';
import { handshakeRetryExtension } from '../src/cli/handshake-retry-extension.mjs';
import { folderChangesExtension } from '../src/cli/folder-changes-extension.mjs';
import { cacheNoticeExtension } from '../src/cli/cache-notice-extension.mjs';

const launcher = { command: ['my-pi-launcher', 'pi'], managedExtensions: true };
const excluded = { main: ['delegate_task', 'queue_*'], routine: ['delegate_task'], durable: ['mcp__fixture__*'], session: ['draft_notes'], work: ['fetch_page'] };

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'hobkin-launcher-profile-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function request(t, extra = {}) {
  const cwd = folder(t);
  return {
    id: 'f094b0ba-036c-4abc-9198-745fd1226765', harness: 'pi', cwd, model: 'test/model', effort: 'medium', prompt: 'Check.',
    sessionFile: join(cwd, 'job.jsonl'), launcher, launcherExcludeTools: excluded, ...extra,
  };
}

/** The tools a run's Pi is told to leave out, or null when it is told none. */
function leftOut(invocation) {
  const at = invocation.args.indexOf('--exclude-tools');
  return at === -1 ? null : invocation.args[at + 1];
}

test('each kind of agent leaves out the tools the user listed for it, and a kind with no list leaves out none', () => {
  assert.deepEqual(LAUNCHER_KINDS, ['main', 'routine', 'durable', 'session', 'work']);
  assert.deepEqual(launcherFilterArgs('main', excluded), ['--exclude-tools', 'delegate_task,queue_*']);
  assert.deepEqual(launcherFilterArgs('durable', excluded), ['--exclude-tools', 'mcp__fixture__*']);
  assert.deepEqual(launcherFilterArgs('routine', { main: ['delegate_task'] }), []);
  assert.deepEqual(launcherFilterArgs('session', { session: [] }), []);
  assert.deepEqual(launcherFilterArgs('work', undefined), [], 'nothing is left out until the user lists it');
  assert.throws(() => launcherFilterArgs('background', excluded), /kind/);
});

test('config.json keeps the lists by kind, and refuses one for another kind or a name Pi could not take', t => {
  const root = folder(t);
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  assert.equal(config.launcherExcludeTools, undefined);
  atomicJson(join(root, 'config.json'), { ...config, launcherExcludeTools: excluded });
  assert.deepEqual(loadConfig(root).launcherExcludeTools, excluded);
  const many = Array.from({ length: 101 }, (_, index) => `tool_${index}`);
  for (const bad of [null, [], 'delegate_task', { background: ['delegate_task'] }, { main: 'delegate_task' }, { main: ['delegate_task,queue_*'] },
    { main: ['two words'] }, { main: [''] }, { main: [7] }, { main: many }]) {
    assert.throws(() => validateConfig({ ...config, launcherExcludeTools: bad }), /launcherExcludeTools/, JSON.stringify(bad));
  }
});

test("a run through a launcher leaves out its kind's tools, and a run with no launcher, no tools or a compatibility check leaves out none", t => {
  assert.equal(leftOut(buildInvocation(request(t))), 'delegate_task', 'a routine or a delegated job');
  assert.equal(leftOut(buildInvocation(request(t, { untilDone: true }))), 'draft_notes', 'a session job');
  assert.equal(leftOut(buildInvocation(request(t, { purpose: 'durable' }))), 'mcp__fixture__*');
  assert.equal(leftOut(buildInvocation(request(t, { purpose: 'work-do' }))), 'fetch_page');
  assert.equal(leftOut(buildInvocation(request(t, { purpose: 'compatibility-check' }))), null);
  assert.equal(leftOut(buildInvocation(request(t, { purpose: 'reflection' }))), null);
  assert.equal(leftOut(buildInvocation(request(t, { launcher: undefined }))), null);
  assert.equal(leftOut(buildInvocation(request(t, { launcherExcludeTools: undefined }))), null);
});

test("a run through a launcher loads load_skill, the code tool guard and the tool loading beside the launcher's own extensions", t => {
  const { args } = buildInvocation(request(t));
  assert.deepEqual(args.filter((_, at) => args[at - 1] === '--extension'), [loadSkillExtension, codeToolGuardExtension, handshakeRetryExtension, cacheNoticeExtension, folderChangesExtension, toolLoadingExtension]);
  assert.equal(args.includes('--no-extensions'), false);
});
