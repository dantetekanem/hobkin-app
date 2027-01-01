import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackgroundCommands } from '../src/cli/background-commands.mjs';
import { executeShell } from '../src/cli/shell.mjs';

const owner = { kind: 'hobkin', id: '0123abcd' };
const other = { kind: 'run', id: owner.id };
const cwd = process.cwd();
const start = { action: 'start', name: 'Copy files', command: 'copy', note: 'Check the size.' };

function fixture(t) {
  const calls = [], wakes = [], changes = [];
  let now = 10000;
  const runner = new BackgroundCommands({ now: () => now, onChange: (command, note) => {
    changes.push(now);
    if (note) wakes.push([command, note]);
  },
    shell: (options, { onChunk }) => {
      const done = Promise.withResolvers();
      calls.push({ ...options, onChunk, end(result) { done.resolve(result); return done.promise; } });
      return done.promise;
    } });
  const act = (params, as = owner) => runner.manage(as, cwd, params);
  t.after(async () => {
    for (const call of calls) call.end({ code: 0 });
    await runner.close();
  });
  return { act, calls, changes, wakes, runner, advance: ms => { now += ms; } };
}

test('start returns before exit, output is bounded per stream and status is private to the conversation', async t => {
  const { act, calls, changes, wakes, runner } = fixture(t);
  const { command } = act(start);
  const { id } = command;
  assert.match(id, /^[a-f0-9]{16}$/);
  assert.equal(command.state, 'running');
  assert.equal(calls[0].cwd, cwd);
  assert.equal(calls[0].command, 'copy');
  calls[0].onChunk('stdout', Buffer.alloc(20000, 97));
  for (const byte of Buffer.from('📦')) calls[0].onChunk('stdout', Buffer.from([byte]));
  calls[0].onChunk('stderr', Buffer.from('\x1b[31mpassword=hidden\x1b[0m\n\x1b[33mwarning\x1b[0m'));
  const out = act({ action: 'output', id });
  assert.equal(out.truncated, true);
  assert.equal(out.stdout, 'a'.repeat(16380) + '📦');
  assert.match(out.stderr, /warning/);
  assert.doesNotMatch(out.stderr, /hidden|\x1b/);
  assert.equal(changes.length, 1, 'output chunks never cause a snapshot');
  assert.deepEqual(act({ action: 'list' }, other), { commands: [] });
  for (const action of ['status', 'output', 'stop', 'restart']) assert.throws(() => act({ action, id }, other), /no background command/i);
  assert.throws(() => act({ action: 'restart', id }), /ended/);
  assert.equal(calls.length, 1);
  assert.deepEqual(runner.view(), [command]);
  assert.doesNotMatch(JSON.stringify(runner.view()), /hidden|warning|"copy"|Check the size/);
  assert.equal(calls[0].signal.aborted, false);
  calls[0].end({ code: 3 });
  await runner.idle();
  const ended = act({ action: 'status', id }).command;
  assert.equal(ended.state, 'failed');
  assert.equal(ended.exitCode, 3);
  assert.deepEqual(wakes, [[ended, start.note]]);
  assert.equal(changes.length, 2);
  assert.throws(() => act({ action: 'stop', id }), /ended/);
  const next = act({ action: 'restart', id }).command;
  assert.notEqual(next.id, id);
  assert.equal(calls[1].command, 'copy');
  assert.equal(act({ action: 'output', id: next.id }).stdout, '');
  assert.equal(act({ action: 'status', id }).command.state, 'failed');
});

test('unchanged immutable command rows are reused across snapshots, then invalidated on every transition and expiry', async t => {
  const { act, runner, calls, advance } = fixture(t);
  const empty = runner.view();
  const { id } = act(start).command;
  const live = runner.view();
  assert.notEqual(live, empty);
  assert.throws(() => { live[0].owner.id = 'mistake'; }, TypeError);
  assert.throws(() => { live[0].state = 'failed'; }, TypeError);
  for (let i = 0; i < 100; i++) {
    calls[0].onChunk('stdout', Buffer.from('progress'));
    assert.equal(runner.view(), live);
  }
  act({ action: 'stop', id });
  const stopping = runner.view();
  calls[0].end({ code: 0 });
  await runner.idle();
  const stopped = runner.view();
  assert.deepEqual([live, stopping, stopped].map(rows => rows[0].state), ['running', 'stopping', 'stopped']);
  advance(3600001);
  assert.deepEqual(runner.view(), []);
});

test('stop wins a racing exit, owner end and shutdown leave no work to wake or repeat', async t => {
  const { act, calls, runner, wakes } = fixture(t);
  const { id } = act(start).command;
  const theirs = act(start, other).command;
  assert.equal(act({ action: 'stop', id }).command.state, 'stopping');
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[1].signal.aborted, false);
  assert.throws(() => act({ action: 'restart', id }), /ended/);
  runner.endOwner(other);
  assert.equal(calls[1].signal.aborted, true);
  calls[0].end({ code: 0 });
  calls[1].end({ code: null, signal: 'SIGTERM' });
  await runner.idle();
  assert.equal(act({ action: 'status', id }).command.state, 'stopped');
  assert.throws(() => act({ action: 'output', id: theirs.id }, other), /no background command/i);
  act(start);
  const closing = runner.close();
  assert.equal(calls[2].signal.aborted, true);
  assert.throws(() => act(start), /closing/);
  calls[2].end({ code: 0 });
  await closing;
  assert.deepEqual(wakes, []);
});

test('owner cleanup removes completed and running work in one update and checks each live owner once', async t => {
  const { runner, act, changes, calls } = fixture(t);
  act(start);
  calls[0].end({ code: 0 });
  await runner.idle();
  act(start);
  act(start);
  const kept = act(start, other).command;
  const before = changes.length;
  const looked = [];
  runner.reap(subject => { looked.push(subject); return subject.kind === 'run'; });
  assert.deepEqual(looked, [owner, other]);
  assert.equal(changes.length, before + 1);
  assert.deepEqual(runner.view(), [kept]);
  assert.deepEqual(calls.map(c => c.signal.aborted), [false, true, true, false]);
  runner.endOwner(owner);
  assert.equal(changes.length, before + 1);
});

test('only valid shell requests start; stops count against admission until reaped and finished output expires', async t => {
  const { act, runner, calls, advance } = fixture(t);
  for (const bad of [{}, { ...start, name: ' ' }, { ...start, cwd: '/' }, { ...start, command: ' ' }, { ...start, command: 'bad\0command' },
    { ...start, command: 'x'.repeat(65537) }, { ...start, note: 1 }, { ...start, owner: other }, { ...start, action: 'list' }]) {
    assert.throws(() => act(bad));
  }
  assert.equal(calls.length, 0);
  const commands = Array.from({ length: 5 }, () => act({ action: 'start', command: 'true' }).command);
  act({ action: 'stop', id: commands[0].id });
  assert.throws(() => act(start), /limit|at most/i);
  for (const call of calls) call.end({ code: 0 });
  await runner.idle();
  assert.equal(runner.view().length, 5);
  advance(3600001);
  assert.deepEqual(act({ action: 'list' }), { commands: [] });
  assert.throws(() => act({ action: 'restart', id: commands[0].id }), /no background command/i);
});

test('the home cap counts all owners; recent history evicts ended commands and keeps the oldest live one', async t => {
  const { runner, act, calls } = fixture(t);
  const quiet = { action: 'start', command: 'true' };
  const first = act(quiet).command;
  for (let i = 1; i < 20; i++) act(quiet, { kind: 'run', id: String(i) });
  assert.throws(() => act(quiet, other), /20 background commands/);
  assert.equal(calls.length, 20);
  const ended = runner.view()[1];
  await Promise.all(calls.slice(1).map(call => call.end({ code: 0 })));
  for (let i = 0; i < 90; i++) {
    act(quiet);
    await calls.at(-1).end({ code: 0 });
  }
  assert.equal(runner.view().length, 100);
  assert.deepEqual(runner.view()[0], first);
  assert.equal(runner.window('output', ended.id).ok, false);
});

test('real shell: a noisy command stays alive, in the agent folder, without inherited Hobkin credentials, and stops as a group', { timeout: 8000 }, async t => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'background-')));
  const ready = Promise.withResolvers();
  const runner = new BackgroundCommands({ env: { ...process.env, HOBKIN_TURN: 'no', HOBKIN_SCHEDULE_TOKEN: 'no', HOBKIN_RUN: 'no' },
    shell: (options, { onChunk }) => executeShell(options, { onChunk: (channel, chunk) => {
      onChunk(channel, chunk);
      if (channel === 'stderr' && chunk.toString().includes('ready')) ready.resolve();
    } }) });
  t.after(async () => { await runner.close(); rmSync(folder, { recursive: true, force: true }); });
  const act = params => runner.manage(owner, folder, params);
  const { id } = act({ action: 'start', command: `test -z "$HOBKIN_TURN$HOBKIN_SCHEDULE_TOKEN$HOBKIN_RUN" || exit 55
    head -c 1200000 /dev/zero | tr '\\0' a
    (trap '' TERM; exec sleep 60) &
    echo "$PWD:$!:ready" >&2
    wait` }).command;
  await ready.promise;
  const { command, stderr } = act({ action: 'output', id });
  assert.equal(command.state, 'running');
  assert.equal(stderr.split(':')[0], folder);
  const pid = Number(stderr.split(':')[1]);
  assert.ok(pid > 1);
  act({ action: 'stop', id });
  await runner.idle();
  assert.equal(act({ action: 'status', id }).command.state, 'stopped');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const failed = act({ action: 'start', command: 'echo done; echo error >&2; exit 7' }).command;
  await runner.idle();
  const result = act({ action: 'output', id: failed.id });
  assert.deepEqual([result.stdout, result.stderr, result.command.exitCode], ['done\n', 'error\n', 7]);
  const success = act({ action: 'start', command: 'true' }).command;
  await runner.idle();
  assert.equal(act({ action: 'status', id: success.id }).command.state, 'succeeded');
});
