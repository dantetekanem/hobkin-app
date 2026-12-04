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

async function fixture(t, reply, { missing = null, autoresearch = true } = {}) {
  const home = realpathSync(temporaryDirectory(t));
  const root = join(home, 'state'), main = join(home, 'app'), cwd = join(home, 'render-100');
  mkdirSync(main);
  const git = (...args) => execFileSync('git', ['-C', main, ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=local@test.invalid', 'commit', '--allow-empty', '-qm', 'baseline');
  git('worktree', 'add', '-q', '-b', 'render-100', cwd);
  const config = initialize(root, { cwd: main, legacySources: [] });
  chooseProject(root, main, 'important');
  const runtime = await HobkinRuntime.open(root, config, {});
  afterTest(t, () => runtime.close());
  const received = [];
  const chats = new Hobkins({ root, home, runtime, config: () => config, warms: false, autoresearchMissing: async () => missing, runner: {
    inboxes: new Map(), startTracked: (request, effect) => ({ work: runtime.dispatch(request, effect) }),
    runHarness: async request => {
      received.push(request);
      return { status: 'completed', text: request.cwd === home ? reply({ home, cwd, task }) : 'Experiment ran.', sessionId: crypto.randomUUID() };
    },
  } });
  await chats.open();
  const task = 'Make 100 streams feel like one.';
  const { id, run } = await chats.start({ cwd: home, mode: autoresearch ? 'autoresearch' : undefined, engine: { kind: 'pi', model: 'fixture/test', effort: 'low' }, text: task });
  await chats.idle();
  return { home, root, main, cwd, received, chats, id, run, task };
}

const proposal = ({ cwd, task }) => 'Starting in the worktree.\n```hobkin-experiment\n' + JSON.stringify({ project: 'app', worktree: cwd, task }) + '\n```';

test('the agent starts the experiment in the requested linked worktree without a window command', async t => {
  const { chats, id, home, cwd, task, received } = await fixture(t, proposal);
  await chats.idle();
  assert.deepEqual(received.map(r => r.cwd), [home, cwd]);
  assert.equal(received[1].prompt, `/autoresearch ${task}`);
  assert.equal((await chats.read(id)).turns.length, 2);
});

test('an experiment without a worktree request runs in the registered checkout', async t => {
  const { chats, home, main, received } = await fixture(t, ({ task }) => proposal({ task }));
  await chats.idle();
  assert.deepEqual(received.map(r => r.cwd), [home, main]);
});

test('the same reply in an ordinary Home conversation does not route the chat', async t => {
  const { chats, id, home, received } = await fixture(t, proposal, { autoresearch: false });
  assert.deepEqual(received.map(r => r.cwd), [home]);
  assert.equal((await chats.read(id)).hobkin.cwd, home);
});

for (const [reason, reply, missing] of [
  ['main checkout supplied as separate worktree', args => proposal({ ...args, cwd: join(args.home, 'app') }), null],
  ['unrelated checkout', args => proposal({ ...args, cwd: args.home }), null],
  ['extension unavailable', proposal, 'Missing pi-autoresearch'],
]) test(`automatic launch refuses ${reason} and explains why in the conversation`, async t => {
  const { chats, id, received } = await fixture(t, reply, { missing });
  assert.equal(received.length, 1);
  assert.match((await chats.read(id)).turns[0].reply, /Experiment did not start:/);
});

test('Start experiment carries a plain Home discussion into a linked worktree in the same Hobkin', async t => {
  const { home, root, cwd, received, chats, id, run, task } = await fixture(t, () => 'A plain reply.');
  chooseProject(root, cwd, 'important');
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
