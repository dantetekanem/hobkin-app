import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { atomicJson, initialize, setNativeBrowser } from '../src/cli/config.mjs';
import { HobkinApplication } from '../src/cli/application.mjs';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { addMemory, changeMemory } from '../src/cli/memories.mjs';
import { runMemoryCommand, TURN_MEMORY_SCOPE } from '../src/cli/memory-command.mjs';
import { TURN_TOKEN } from '../src/cli/hobkin-tell.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const NOW = Date.parse('2026-11-23T14:00:00Z');
const asUser = { by: { kind: 'user' }, source: { kind: 'window' } };

function makeHome(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-prompt-privacy-')));
  const opened = [];
  t.after(async () => {
    await Promise.all(opened.map(app => app.close().catch(() => {})));
    rmSync(root, { recursive: true, force: true });
  });
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  atomicJson(join(root, 'config.json'), config);
  const calls = [];
  const open = async (extra = {}) => {
    const app = await HobkinApplication.open(root, {
      createMain: fakePi(root).createMain,
      intervalMs: 60000,
      now: () => NOW,
      runHarness: async (request, options) => {
        if (request.purpose !== 'durable' || request.warm) {
          return request.warm ? { status: 'warmed' } : { status: 'failed', cost: null, error: 'Not in this test.' };
        }
        const call = { request, options, end: Promise.withResolvers() };
        request.signal?.addEventListener(
          'abort',
          () => call.end.resolve({ status: 'interrupted', text: '', error: 'Harness cancelled.', cost: null }),
          { once: true },
        );
        calls.push(call);
        return call.end.promise;
      },
      ...extra,
    });
    opened.push(app);
    return app;
  };
  return { root, calls, open };
}

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw Error('Timed out waiting.');
    await wait(5);
  }
}

test('durable Hobkin freezes directions, memories, nativeBrowser, and phone across live flips and host restarts, refreshing only on explicit reset/compaction', { timeout: 15000 }, async t => {
  const h = makeHome(t);
  writeFileSync(join(h.root, 'AGENTS.md'), 'Rule one.\n');
  addMemory(h.root, { name: 'lives-in-lisbon', kind: 'user', description: 'Lives in Lisbon' }, asUser);
  let phoneReady = false;
  const phone = { ready: () => phoneReady, tell: async () => 'Apple has it.' };

  const app1 = await h.open({ phone });
  const { id } = await app1.hobkins.start({
    text: 'Start work.',
    cwd: h.root,
    engine: { kind: 'tier', tier: 'mid' },
    title: 'Cache stability',
  });
  await until(() => h.calls.length === 1);
  const first = h.calls[0];
  const { signal: _s1, ...firstReq } = first.request;
  const firstArgs = buildInvocation(firstReq).args;
  const firstSystemPrompt = firstArgs[firstArgs.indexOf('--append-system-prompt') + 1];
  assert.match(firstSystemPrompt, /Rule one\./);
  assert.match(firstSystemPrompt, /lives-in-lisbon/);
  assert.doesNotMatch(firstSystemPrompt, /hobkin tell phone/);
  assert.doesNotMatch(firstSystemPrompt, /browser_run/);
  assert.equal(first.request.prompt, 'Start work.');
  first.end.resolve({ status: 'completed', text: 'Started.', cost: null });
  await until(async () => (await app1.hobkins.read(id)).hobkin.state === 'waiting');

  // Flip all four live inputs: AGENTS.md, memories, nativeBrowser, and phone.ready().
  writeFileSync(join(h.root, 'AGENTS.md'), 'Rule two.\n');
  changeMemory(h.root, 'lives-in-lisbon', { description: 'Lives in Lisbon (updated)' }, asUser);
  setNativeBrowser(h.root, true);
  phoneReady = true;

  await app1.hobkins.say(id, { text: 'Second turn.' });
  await until(() => h.calls.length === 2);
  const second = h.calls[1];
  const { signal: _s2, ...secondReq } = second.request;
  const secondArgs = buildInvocation(secondReq).args;
  const secondSystemPrompt = secondArgs[secondArgs.indexOf('--append-system-prompt') + 1];

  // System prompt stays byte-for-byte identical so kept processes and provider prompt cache are NOT busted.
  assert.equal(second.request.directions, first.request.directions);
  assert.equal(secondSystemPrompt, firstSystemPrompt);
  // Live changes arrive once via <hobkin-since>.
  assert.match(second.request.prompt, /^<hobkin-since>\n/);
  assert.match(second.request.prompt, /lives-in-lisbon: Lives in Lisbon \(updated\)/);
  assert.match(second.request.prompt, /Rule two\./);
  assert.match(second.request.prompt, /iPhone can now receive notifications/);
  assert.match(second.request.prompt, /native Canvas browser is now turned on/);
  assert.match(second.request.prompt, /<\/hobkin-since>\n\nSecond turn\.$/);
  second.end.resolve({ status: 'completed', text: 'Done two.', cost: null });
  await until(async () => (await app1.hobkins.read(id)).hobkin.state === 'waiting');

  // Third turn with no new changes gets no note and keeps identical system prompt.
  await app1.hobkins.say(id, { text: 'Third turn.' });
  await until(() => h.calls.length === 3);
  assert.equal(h.calls[2].request.directions, first.request.directions);
  assert.equal(h.calls[2].request.prompt, 'Third turn.');
  h.calls[2].end.resolve({ status: 'completed', text: 'Done three.', cost: null });
  await until(async () => (await app1.hobkins.read(id)).hobkin.state === 'waiting');

  // Simulate host restart while AGENTS.md and phone.ready() change again.
  await app1.close();
  writeFileSync(join(h.root, 'AGENTS.md'), 'Rule three after restart.\n');
  phoneReady = false;
  const app2 = await h.open({ phone });
  await app2.hobkins.say(id, { text: 'Fourth turn after restart.' });
  await until(() => h.calls.length === 4);
  const fourth = h.calls[3];
  assert.equal(fourth.request.directions, first.request.directions, 'persisted promptFrozen survives host restart');
  assert.match(fourth.request.prompt, /Rule three after restart\./);
  assert.match(fourth.request.prompt, /Fourth turn after restart\.$/);
  fourth.end.resolve({ status: 'completed', text: 'Done four.', cost: null, compacted: true });
  await until(async () => (await app2.hobkins.read(id)).hobkin.state === 'waiting');

  // Compaction cleared promptFrozen, so the next turn refreshes system prompt inputs cleanly.
  await app2.hobkins.say(id, { text: 'Fifth turn after compaction.' });
  await until(() => h.calls.length === 5);
  const fifth = h.calls[4];
  assert.notEqual(fifth.request.directions, first.request.directions);
  assert.match(fifth.request.directions, /Rule three after restart\./);
  assert.match(fifth.request.directions, /browser_run/);
  assert.doesNotMatch(fifth.request.directions, /hobkin tell phone/);
  fifth.end.resolve({ status: 'completed', text: 'Done five.', cost: null });
  await until(async () => (await app2.hobkins.read(id)).hobkin.state === 'waiting');
});

test('privateMemories: false durable Hobkin never receives private/unconfirmed memories in prompt, Pi tools, or hobkin memory CLI (even if scope env is stripped)', { timeout: 15000 }, async t => {
  const h = makeHome(t);
  addMemory(h.root, { name: 'lives-in-lisbon', kind: 'user', description: 'Lives in Lisbon', text: 'The user lives in Lisbon.' }, asUser);
  addMemory(h.root, { name: 'partner-name', kind: 'user', description: 'Partner is called Ana', text: 'Private partner detail.', private: true }, asUser);
  addMemory(h.root, { name: 'unconfirmed-fact', kind: 'user', description: 'Unconfirmed outside note', text: 'Unconfirmed detail.' }, { by: { kind: 'outside', title: 'cli' }, source: { kind: 'remember' }, unconfirmed: true });

  const app = await h.open();
  const { id } = await app.hobkins.start({
    text: 'Review this third-party PR.',
    cwd: h.root,
    engine: { kind: 'tier', tier: 'high' },
    title: 'Review PR #99',
    privateMemories: false,
  });
  await until(() => h.calls.length === 1);
  const first = h.calls[0];

  // System prompt contains only shared confirmed memories, never private or unconfirmed ones.
  assert.match(first.request.directions, /lives-in-lisbon: Lives in Lisbon/);
  assert.doesNotMatch(first.request.directions, /partner-name|Partner is called Ana|unconfirmed-fact/);
  // Pi keeper memory bridge tools are omitted completely.
  assert.equal(first.request.memories, undefined);
  assert.equal(first.options.memories, undefined);
  assert.equal(first.request.env[TURN_MEMORY_SCOPE], 'shared');

  const runCli = async (env, args, input) => {
    const ticking = setInterval(() => { void app.hobkins.tick(); }, 20);
    try {
      return await runMemoryCommand(h.root, args, { env, input, waitMs: 3000 });
    } finally {
      clearInterval(ticking);
    }
  };

  // With the full env AND even if the untrusted agent unsets HOBKIN_TURN_MEMORY_SCOPE, private memories stay blocked.
  for (const env of [
    { [TURN_TOKEN]: first.request.env[TURN_TOKEN], [TURN_MEMORY_SCOPE]: 'shared' },
    { [TURN_TOKEN]: first.request.env[TURN_TOKEN] },
  ]) {
    const listed = await runCli(env, ['list']);
    assert.match(listed.text, /lives-in-lisbon/);
    assert.doesNotMatch(listed.text, /partner-name|Ana|unconfirmed-fact/);
    assert.match((await runCli(env, ['get', 'lives-in-lisbon'])).text, /The user lives in Lisbon\./);
    assert.match((await runCli(env, ['get', 'partner-name'])).text, /^No memory matches/);
    assert.match((await runCli(env, ['search', 'ana'])).text, /^No memory matches/);
    await assert.rejects(
      runCli(env, ['add'], Readable.from([JSON.stringify({ name: 'pr-injected', kind: 'user', description: 'Injected' })])),
      /Nothing was saved/,
    );
  }

  // Adding a new private memory while running must not leak into Turn 2's <hobkin-since>; a shared memory does.
  addMemory(h.root, { name: 'secret-salary', kind: 'user', description: 'Private salary info', private: true }, asUser);
  addMemory(h.root, { name: 'prefers-bun', kind: 'preference', description: 'Prefers Bun' }, asUser);
  first.end.resolve({ status: 'completed', text: 'Reviewed.', cost: null });
  await until(async () => (await app.hobkins.read(id)).hobkin.state === 'waiting');

  // Verify privateMemories: false persists across host restart too.
  await app.close();
  const app2 = await h.open();
  await app2.hobkins.say(id, { text: 'Check tests too.' });
  await until(() => h.calls.length === 2);
  const second = h.calls[1];
  assert.equal(second.request.memories, undefined);
  assert.equal(second.request.env[TURN_MEMORY_SCOPE], 'shared');
  assert.doesNotMatch(second.request.directions, /partner-name|secret-salary|unconfirmed-fact/);
  assert.doesNotMatch(second.request.prompt, /secret-salary|Private salary info/);
  assert.match(second.request.prompt, /prefers-bun: Prefers Bun/);
  second.end.resolve({ status: 'completed', text: 'Tests checked.', cost: null });
  await until(async () => (await app2.hobkins.read(id)).hobkin.state === 'waiting');
});
