import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { initialize } from 'hobkin/src/cli/config.mjs';
import { Hobkins } from 'hobkin/src/cli/hobkins.mjs';
import { HobkinRuntime } from 'hobkin/src/cli/runtime.mjs';
import { tickPool } from 'hobkin/src/cli/pool/coordinator.mjs';
import { readJobs } from 'hobkin/src/cli/pool/jobs.mjs';
import { createLink } from 'hobkin/src/cli/pool/link.mjs';
import { allowProject, pairMachine } from 'hobkin/src/cli/pool/machines.mjs';
import { initWorker, readJobs as workerJobs } from 'hobkin/src/cli/pool/worker-home.mjs';
import { chooseProject } from 'hobkin/src/cli/work/store.mjs';
import { poolTargetOf } from '#shared/protocol/pool.ts';
import { projectSuggestion } from '#shared/protocol/hobkin-project.ts';
import { runCommand } from '../../host/src/commands.ts';
import { hobkinHandlers } from '../../host/src/hobkins.ts';
import { afterTest, temporaryDirectory } from '../../host/test/support.ts';
import { mountView, readViews } from './view-draws.ts';

const workerMain = fileURLToPath(new URL('../../packages/hobkin/test/fixtures/pool-profile-worker.mjs', import.meta.url));
const buttons = node => node.tagName === 'BUTTON' ? [node] : node.childNodes.flatMap(buttons);

// Real command dispatch, store, checkout, wire, detached worker and Pi sessions; no socket, SSH, provider or real home.
test('the normal worker chat admits only the displayed project after the in-chat click and keeps answering in that project', { timeout: 30000 }, async t => {
  const base = realpathSync(temporaryDirectory(t));
  const root = join(base, 'coordinator'), cwd = join(base, 'sample'), workerHome = join(base, 'worker');
  mkdirSync(cwd);
  const env = { HOME: base, TMPDIR: base, PATH: process.env.PATH, PI_OFFLINE: '1', PI_CODING_AGENT_DIR: join(base, 'pi'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '--template='); writeFileSync(join(cwd, 'config.txt'), 'pinned'); git('add', 'config.txt');
  git('-c', 'user.name=fixture', '-c', 'user.email=local@test.invalid', 'commit', '-qm', 'sample');
  const revision = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'local-only'), 'not part of the offer');
  const config = initialize(root, { cwd, legacySources: [] });
  chooseProject(root, cwd, 'important');
  const runtime = await HobkinRuntime.open(root, config, {});
  afterTest(t, () => runtime.close());
  const chats = new Hobkins({ root, home: base, runtime, config: () => config, runner: {} });
  await chats.open();
  const handlers = hobkinHandlers({ app: () => ({ hobkins: chats }), data: () => root, home: base, externalCompute: true, modelProblem: () => null });
  const invoke = async (name, args) => {
    const result = await runCommand(handlers, name, args, { from: 'window', before: async () => null, after() {} });
    if (!result.ok) throw Error(result.error.message);
    return result.value;
  };
  const peer = await initWorker(workerHome, { name: 'studio' });
  const link = createLink({ workerMain, env });
  const paired = await pairMachine(root, { name: 'studio', link: { kind: 'local', home: workerHome }, code: peer.pairingCode }, { link });
  const machine = poolTargetOf(paired);
  const engine = { kind: 'pi', model: 'openai/gpt-4.1', effort: 'off' };
  const { id, run } = await invoke('hobkin.start', { cwd: '~', engine, machine, workspace: { name: 'workspace', source: 'empty', testing: false } });
  assert.equal(run, null);
  assert.deepEqual(readJobs(root), []);

  const finish = async () => {
    await chats.tick();
    assert.equal((await tickPool({ root, link, pollMs: 0 })).sent.length, 1);
    await tickPool({ root, link, pollMs: 0 });
    await chats.tick();
    return (await chats.read(id)).turns.at(-1);
  };
  await invoke('hobkin.say', { id, expectedWorker: machine, text: 'Inspect the handoff sample.' });
  const first = await finish();
  assert.deepEqual(projectSuggestion(first.reply), { project: 'sample', task: 'Please remember amber.' });
  await assert.rejects(invoke('hobkin.projectOffer', { id, fromRun: first.run }), /eligible|access|allowed/);
  allowProject(root, 'studio', cwd);

  readViews({
    'lib/host/client.ts': { runCommand: invoke },
    'lib/host/hooks.ts': { useHost: select => select({ home: root, epoch: 1 }) },
    'lib/host/pool.ts': { usePoolVisibility: () => ({ status: 'unavailable', snapshot: null }) },
  });
  const { ProjectHandoff } = await import('../src/features/hobkins/ProjectHandoff.tsx');
  const card = await mountView(() => createElement(ProjectHandoff, { id, fromRun: first.run, allowChildren: false }));
  try {
    assert.ok(card.container.textContent.includes(revision.slice(0, 8)), card.container.textContent);
    assert.equal(readJobs(root).length, 1, 'an offer did not send source');
    const copy = buttons(card.container).find(button => button.textContent === 'Copy sample to studio and continue');
    assert.ok(copy);
    await card.change(() => copy.click());
    assert.equal((await chats.read(id)).hobkin.turns, 2, card.container.textContent);
  } finally { await card.unmount(); }

  assert.match((await finish()).reply, /Saved amber on worker/);
  await invoke('hobkin.say', { id, expectedWorker: machine, text: 'What did you save?' });
  assert.match((await finish()).reply, /recalled amber and read it/);
  assert.deepEqual((await chats.read(id)).hobkin.engine, engine);
  const jobs = Object.values(await workerJobs(workerHome)).sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt));
  assert.deepEqual(jobs.map(j => [j.revision, j.executions]), [[null, 1], [revision, 1], [revision, 1]]);
  assert.notEqual(jobs[0].sessionId, jobs[1].sessionId);
  assert.equal(jobs[1].sessionId, jobs[2].sessionId);
  const j = jobs[1], files = join(workerHome, 'threads', j.coordinator, j.pairingId, j.profile.thread, 'workspace', j.profile.workspaceName);
  assert.equal(readFileSync(join(files, 'config.txt'), 'utf8'), 'pinned');
  assert.equal(existsSync(join(files, 'local-only')), false);
  assert.equal(git('status', '--porcelain'), '?? local-only');
});
