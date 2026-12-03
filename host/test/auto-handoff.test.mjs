import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { autoLaunchHandlers } from '../src/auto-launch.ts';
import { runCommand } from '../src/commands.ts';
import { initialize, atomicJson } from 'hobkin/src/cli/config.mjs';
import { Hobkins } from 'hobkin/src/cli/hobkins.mjs';
import { HobkinRuntime } from 'hobkin/src/cli/runtime.mjs';
import { chooseProject } from 'hobkin/src/cli/work/store.mjs';
import { tickPool } from 'hobkin/src/cli/pool/coordinator.mjs';
import { readJobs } from 'hobkin/src/cli/pool/jobs.mjs';
import { createLink } from 'hobkin/src/cli/pool/link.mjs';
import { allowProject, pairMachine } from 'hobkin/src/cli/pool/machines.mjs';
import { initWorker } from 'hobkin/src/cli/pool/worker-home.mjs';

const fast = fileURLToPath(new URL('./fixtures/auto-fast-pi.mjs', import.meta.url));
const workerMain = fileURLToPath(new URL('../../packages/hobkin/test/fixtures/pool-profile-worker.mjs', import.meta.url));

// No real model, credentials, SSH destination or socket server. Both the Fast RPC and detached worker cross process boundaries.
test('Auto first Send → signed worker handoff → follow-up in the same conversation, without reseeding', { timeout: 30000 }, async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-auto-window-')));
  const root = join(base, 'coordinator'), cwd = join(base, 'Atlas'), home = join(base, 'worker'), log = join(base, 'fast-calls');
  let runtime;
  t.after(async () => { try { await runtime?.close(); } finally { rmSync(base, { recursive: true, force: true }); } });
  mkdirSync(cwd);
  const env = { HOME: base, TMPDIR: base, PATH: process.env.PATH, PI_OFFLINE: '1', PI_CODING_AGENT_DIR: join(base, 'pi'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '--template='); writeFileSync(join(cwd, 'readme'), 'sample'); git('add', 'readme');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@test.invalid', 'commit', '-qm', 'sample');
  const revision = git('rev-parse', 'HEAD');
  const config = initialize(root, { cwd, legacySources: [] });
  const model = { model: 'openai/gpt-4.1', effort: 'off' };
  Object.assign(config, { tiers: { fast: model, mid: model }, launcher: { command: [process.execPath, fast], env: { ...env, ROUTE_LOG: log } } });
  atomicJson(join(root, 'config.json'), config);
  chooseProject(root, cwd, 'important');
  runtime = await HobkinRuntime.open(root, config, {});
  const chats = new Hobkins({ root, runtime, config: () => config, runner: {} });
  await chats.open();
  const app = { runtime, hobkins: chats };
  const handlers = () => autoLaunchHandlers(() => app, true, () => false);
  async function send(handler, request) {
    const result = await runCommand(handler, 'hobkin.auto', request, { from: 'window', before: async () => null, after() {} });
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.value;
  }
  const peer = await initWorker(home, { name: 'studio' });
  const transport = createLink({ workerMain, env });
  const sent = [];
  const link = { call(machine, header, source) {
    if (header.op === 'accept-profile') sent.push({ id: header.job.id, source: Boolean(source), brief: header.job.brief });
    return transport.call(machine, header, source);
  } };
  const machine = await pairMachine(root, { name: 'studio', link: { kind: 'local', home }, code: peer.pairingCode }, { link });
  allowProject(root, 'studio', cwd);
  async function finish(id) {
    await chats.tick();
    const first = await tickPool({ root, link, pollMs: 0 });
    assert.equal(first.sent.length, 1, JSON.stringify(readJobs(root).map(j => [j.state, j.reason])));
    assert.deepEqual((await tickPool({ root, link, pollMs: 0 })).ended, first.sent);
    await chats.tick();
    return chats.read(id);
  }
  const window = handlers();
  const basic = await send(window, { requestId: randomUUID(), text: 'Two plus two?', allowExternal: false });
  assert.equal(basic.kind, 'started');
  assert.equal((await chats.read(basic.id)).turns[0].reply, 'Four.');
  assert.equal(readJobs(root).length, 0);
  // Seed once. Compare the same prompt, tier, committed input and worker on both timed paths.
  const pinned = { cwd, machine, engine: { kind: 'tier', tier: 'mid' } };
  const seed = await chats.startWorkspaceOnCompute({ ...pinned, text: 'Please remember seed', workspace: { name: 'AtlasDev', source: 'project', testing: false } });
  assert.match((await finish(seed.id)).turns[0].reply, /Saved seed/);
  const args = { requestId: randomUUID(), text: 'For Atlas, please remember amber', allowExternal: true };
  const manualAt = performance.now();
  const manual = await chats.startWorkspaceOnCompute({ ...pinned, text: args.text, workspace: { name: 'AtlasDev', source: 'existing', testing: false } });
  assert.match((await finish(manual.id)).turns[0].reply, /Saved amber/);
  const manualMs = performance.now() - manualAt;
  const autoAt = performance.now();
  const routed = await send(window, args);
  assert.equal(routed.kind, 'started', JSON.stringify(routed));
  const one = await finish(routed.id);
  const autoMs = performance.now() - autoAt;
  assert.equal(one.hobkin.machine.name, 'studio');
  assert.match(one.turns[0].reply, /Saved amber/);
  assert.deepEqual(await send(handlers(), args), routed, 'host reconnect finds original admission');
  await chats.sayOnCompute(routed.id, { text: 'Recall the first answer.', noteId: randomUUID() }, one.hobkin.machine);
  const two = await finish(routed.id);
  assert.match(two.turns[1].reply, /I recalled amber and read it/);
  assert.deepEqual(sent.map(s => s.source), [true, false, false, false]);
  assert.equal(new Set(sent.map(s => s.id)).size, 4);
  assert.deepEqual(readJobs(root).map(j => [j.executions, j.revision]), Array.from({ length: 4 }, () => [1, revision]));
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s)), ['Two plus two?', args.text]);
  assert.equal(git('status', '--porcelain'), '');
  console.info(`First reply, local fixture only: manual ${Math.round(manualMs)} ms, Auto ${Math.round(autoMs)} ms.`);
});
