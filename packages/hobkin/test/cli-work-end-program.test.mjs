import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { test } from 'node:test';
import * as cleanup from '../src/cli/work/end-program.mjs';

// Only this made-up kernel can receive a signal. A pid and its group are reusable; an id belongs to one lifetime.
const SELF = 500;
const PROGRAM = 600;
const row = (pid, parent, group = pid) => ({ pid, parent, group, id: BigInt(pid), parentId: BigInt(parent), version: pid + 10 });
function machine() {
  const child = { pid: PROGRAM, exitCode: null, signalCode: null };
  const rows = new Map([
    row(400, 1), row(SELF, 400), row(PROGRAM, SELF), row(601, PROGRAM, PROGRAM), row(610, 601), row(611, 610, 610),
    row(620, 1, PROGRAM), // reparented, still in the group
    row(700, SELF), // another direct child, not the one we started
    row(800, 1, PROGRAM), row(801, 800), // unrelated, even with the same group and temp folder
  ].map(entry => [entry.pid, { ...entry, TMPDIR: '/shared' }]));
  const sent = [];
  const system = {
    self: SELF,
    isolated: () => true,
    read: pid => rows.get(pid),
    children: pid => [...rows.values()].filter(entry => entry.parent === pid).map(entry => entry.pid),
    send(token) {
      assert.ok(token instanceof Uint32Array && token.length === 8);
      const pid = token[5];
      assert.ok(pid > 1 && pid <= 0x7fffffff);
      // Emulate the kernel's atomic comparison, not a second JS check followed by kill(pid).
      if (rows.get(pid)?.version === token[7]) sent.push(pid);
    },
  };
  const bind = () => cleanup.guardProgram(child, system);
  return { rows, child, sent, system, bind };
}

test('only the pinned child and its verified descendants are stopped, once each, even across groups', () => {
  const { bind, sent, rows } = machine();
  const stop = bind();
  rows.set(612, row(612, 611));
  stop();
  stop();
  assert.deepEqual(sent, [612, 611, 610, 601, PROGRAM]);
});

test('exit, signal, missing identity, ambiguous parentage or reuse even by a sibling disarms cleanup', () => {
  for (const change of [
    ({ system }) => { system.isolated = () => false; },
    ({ child }) => { child.exitCode = 0; },
    ({ child }) => { child.signalCode = 'SIGTERM'; },
    ({ child }) => { child.pid = 700; },
    ({ rows }) => rows.delete(PROGRAM),
    ({ rows }) => rows.delete(SELF),
    ({ rows }) => { rows.get(PROGRAM).group = SELF; },
    ({ rows }) => { rows.get(PROGRAM).parent = 1; },
    ({ rows }) => { rows.get(PROGRAM).parentId = 1n; },
    ({ rows }) => { rows.get(PROGRAM).id += 1000n; rows.get(PROGRAM).version++; },
    ({ rows }) => { rows.get(PROGRAM).version = 0; },
  ]) {
    const m = machine();
    const stop = m.bind();
    change(m);
    stop();
    assert.deepEqual(m.sent, [], String(change));
  }
});

test('the private control pipe stops only its own run; an unisolated launch cannot be armed later', async () => {
  for (const isolated of [false, true]) {
    const m = machine();
    m.system.isolated = () => isolated;
    const stdin = new PassThrough();
    cleanup.watchProgram(m.child, m.system, stdin);
    m.system.isolated = () => true;
    const closed = new Promise(resolve => stdin.once('end', resolve));
    cleanup.endProgram({ stdin });
    await closed;
    assert.deepEqual(m.sent, isolated ? [611, 610, 601, PROGRAM] : []);
  }
});

test('a missing spawn identity cannot be acquired later; invalid numbers never reach the kernel', () => {
  const m = machine();
  m.rows.delete(PROGRAM);
  const stop = m.bind();
  m.rows.set(PROGRAM, row(PROGRAM, SELF));
  stop();
  assert.deepEqual(m.sent, []);
  for (const pid of [undefined, null, 0, 1, -1, -PROGRAM, 1.5, NaN, Infinity, '600', SELF, 400, 0x100000000 + PROGRAM]) {
    const bad = machine();
    bad.child.pid = pid;
    bad.bind()();
    assert.deepEqual(bad.sent, [], String(pid));
  }
});

test('an unverified edge excludes its whole branch; a process list is never authority', () => {
  const { bind, rows, sent, system } = machine();
  rows.get(610).parentId = 999n;
  const list = system.children;
  system.children = pid => [...list(pid), 800, 1, -1, SELF, PROGRAM];
  bind()();
  assert.deepEqual(sent, [601, PROGRAM]);
});

test('an identity change after discovery skips the stale target without sending even to the fake kernel', () => {
  const { bind, rows, system, sent } = machine();
  const list = system.children;
  system.children = pid => {
    if (pid === 611) rows.get(610).version++;
    return list(pid);
  };
  bind()();
  assert.deepEqual(sent, [611, 601, PROGRAM]);
});

test('pid reuse even at delivery cannot redirect a token; refusal never retries by pid', () => {
  const { bind, rows, system, sent } = machine();
  const deliver = system.send;
  const attempted = [];
  system.send = token => {
    const pid = token[5];
    attempted.push(pid);
    if (pid === 610) throw Error('denied');
    rows.set(pid, { ...row(pid, 1), id: 9000n, version: 9010 });
    deliver(token);
  };
  bind()();
  assert.deepEqual(attempted, [611, 610, 601, PROGRAM]);
  assert.deepEqual(sent, []);
});

test('every launch requires its own actual private home and temp, not shared paths or links', t => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-suite-')));
  t.after(() => rmSync(at, { recursive: true, force: true }));
  const env = { HOME: join(at, 'home'), TMPDIR: join(at, 'tmp') };
  for (const path of Object.values(env)) mkdirSync(path, { mode: 0o700 });
  assert.equal(cleanup.isolated(at, env), true);
  for (const bad of [{}, { HOME: env.HOME }, { TMPDIR: env.TMPDIR }, { ...env, HOME: process.env.HOME }, { ...env, TMPDIR: tmpdir() }]) {
    assert.equal(cleanup.isolated(at, bad), false);
  }
  rmSync(env.TMPDIR, { recursive: true });
  symlinkSync(tmpdir(), env.TMPDIR);
  assert.equal(cleanup.isolated(at, env), false);
});
