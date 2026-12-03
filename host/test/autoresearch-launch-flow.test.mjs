import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { initialize } from 'hobkin/src/cli/config.mjs';
import { Hobkins } from 'hobkin/src/cli/hobkins.mjs';
import { HobkinRuntime } from 'hobkin/src/cli/runtime.mjs';
import { chooseProject } from 'hobkin/src/cli/work/store.mjs';
import { runCommand } from '../src/commands.ts';
import { hobkinHandlers } from '../src/hobkins.ts';
import { afterTest, temporaryDirectory } from './support.ts';

test('Start experiment carries a plain Home discussion into a linked worktree in the same Hobkin', async t => {
  const home = realpathSync(temporaryDirectory(t));
  const root = join(home, 'state'), main = join(home, 'app'), cwd = join(home, 'render-100');
  mkdirSync(main);
  const git = (...args) => execFileSync('git', ['-C', main, ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=local@test.invalid', 'commit', '--allow-empty', '-qm', 'baseline');
  git('worktree', 'add', '-q', '-b', 'render-100', cwd);
  const config = initialize(root, { cwd: main, legacySources: [] });
  chooseProject(root, cwd, 'important');
  const runtime = await HobkinRuntime.open(root, config, {});
  afterTest(t, () => runtime.close());
  const received = [];
  const chats = new Hobkins({ root, home, runtime, config: () => config, warms: false, runner: {
    inboxes: new Map(), startTracked: (request, effect) => ({ work: runtime.dispatch(request, effect) }),
    runHarness: async request => {
      received.push(request);
      return { status: 'completed', text: 'A plain reply.', sessionId: crypto.randomUUID() };
    },
  } });
  await chats.open();
  const task = 'Make 100 streams feel like one.';
  const { id, run } = await chats.start({ cwd: home, mode: 'autoresearch', engine: { kind: 'pi', model: 'fixture/test', effort: 'low' }, text: task });
  await chats.idle();
  const handlers = hobkinHandlers({ app: () => ({ hobkins: chats }), data: () => root, home, autoresearchMissing: async () => null });
  const result = await runCommand(handlers, 'hobkin.startExperiment', { id, fromRun: run, project: 'render-100', task }, { from: 'window', before: async () => null, after() {} });
  assert.equal(result.ok, true, JSON.stringify(result));
  await chats.idle();
  assert.deepEqual(received.map(r => r.cwd), [home, cwd]);
  assert.equal(received[1].prompt, `/autoresearch ${task}`);
  const { hobkin, turns } = await chats.read(id);
  assert.equal(hobkin.cwd, cwd);
  assert.equal(turns.length, 2);
});
