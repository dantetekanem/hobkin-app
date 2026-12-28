import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONTEXT_EVENT, clearSessionFileBytesCache, contextReading, createContexts, lastContext, piCompactionSettings, piContextMeter, piReading, sessionFileBytes } from '../src/cli/context-meter.mjs';

const usage = (tokens, contextWindow = 272000) => ({ tokens, contextWindow, percent: tokens === null ? null : tokens / contextWindow * 100 });
const settings = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
const settle = () => new Promise(resolve => setImmediate(resolve));

/** An ask for Pi's stats that answers only when the test says, in order. */
function asking() {
  const waiting = [];
  const ask = () => {
    const answer = Promise.withResolvers();
    waiting.push(answer);
    return answer.promise;
  };
  return { ask, waiting, answer: async stats => { waiting.shift().resolve(stats); await settle(); } };
}

test("a Pi reading is Pi's own context usage, with when it compacts from its settings", () => {
  assert.equal(CONTEXT_EVENT, 'hobkin_context');
  assert.deepEqual(piReading(usage(122944), { auto: true, compaction: settings }),
    { engine: 'pi', tokens: 122944, window: 272000, auto: true, compactAt: 255616, keepRecent: 20000 });
  assert.deepEqual(piReading(usage(null), { auto: true, compaction: settings }),
    { engine: 'pi', tokens: null, window: 272000, auto: true, compactAt: 255616, keepRecent: 20000 }, 'after a compaction the count is unknown');
  assert.deepEqual(piReading(usage(1000.6), { compaction: { ...settings, enabled: false } }),
    { engine: 'pi', tokens: 1001, window: 272000, auto: false, compactAt: 255616, keepRecent: 20000 }, "with no state Pi's settings say whether it compacts");
  assert.deepEqual(piReading(usage(10, 8000), { auto: true, compacting: true, compaction: settings }),
    { engine: 'pi', tokens: 10, window: 8000, auto: true, compacting: true, compactAt: 0, keepRecent: 20000 }, 'a window smaller than the reserve compacts at once');
  assert.deepEqual(piReading(usage(5000)), { engine: 'pi', tokens: 5000, window: 272000, auto: null }, 'settings it could not read leave their numbers out');
  assert.equal(piReading(undefined), null, 'Pi gives no usage without a model');
  assert.equal(piReading({ tokens: 5, contextWindow: 0, percent: null }), null, 'nor with a window it does not know');
});

test("Pi's compaction settings are read as its own Pi reads them, by folder and model", async t => {
  const home = mkdtempSync(join(tmpdir(), 'hobkin-context-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, 'agent');
  const cwd = join(home, 'project');
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(cwd, '.pi'), { recursive: true });
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { reserveTokens: 30000, modelOverrides: { 'test/big': { keepRecentTokens: 50000 } } } }));
  assert.deepEqual(await piCompactionSettings(cwd, { provider: 'test', id: 'model' }, agentDir), { enabled: true, reserveTokens: 30000, keepRecentTokens: 20000 });
  assert.deepEqual(await piCompactionSettings(cwd, { provider: 'test', id: 'big' }, agentDir), { enabled: true, reserveTokens: 30000, keepRecentTokens: 50000 });
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { reserveTokens: 'lots' } }));
  assert.equal(await piCompactionSettings(cwd, { provider: 'test', id: 'model' }, agentDir), null, 'settings Pi would refuse give no numbers');
});

test('the meter asks Pi when the turn starts and after each reply, one ask at a time, and tells each reading that changed', async () => {
  const { ask, waiting, answer } = asking();
  const told = [];
  const meter = piContextMeter({ ask, settings, auto: true, emit: reading => told.push(reading) });
  meter.start();
  assert.equal(waiting.length, 1);
  meter.observe({ type: 'message_end', message: { role: 'user' } });
  meter.observe({ type: 'message_end', message: { role: 'toolResult' } });
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  assert.equal(waiting.length, 1, 'replies that end while an ask is out wait for it');
  await answer({ contextUsage: usage(10000) });
  assert.equal(waiting.length, 1, 'then one more ask goes for all of them');
  await answer({ contextUsage: usage(12000) });
  assert.equal(waiting.length, 0);
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  await answer({ contextUsage: usage(12000) });
  assert.deepEqual(told.map(reading => reading.tokens), [10000, 12000], 'a reading that did not change is not told again');
  assert.deepEqual(told[1], { engine: 'pi', tokens: 12000, window: 272000, auto: true, compactAt: 255616, keepRecent: 20000 });
});

test('a compaction shows while it runs, and after it the count is unknown until the next reply', async () => {
  const { ask, answer } = asking();
  const told = [];
  const meter = piContextMeter({ ask, settings: Promise.resolve(settings), auto: true, emit: reading => told.push(reading) });
  meter.start();
  await answer({ contextUsage: usage(250000) });
  meter.observe({ type: 'compaction_start', reason: 'threshold' });
  assert.equal(told.at(-1).compacting, true);
  assert.equal(told.at(-1).tokens, 250000);
  meter.observe({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false });
  await answer({ contextUsage: usage(null) });
  assert.deepEqual(told.at(-1), { engine: 'pi', tokens: null, window: 272000, auto: true, compactAt: 255616, keepRecent: 20000 });
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  await answer({ contextUsage: usage(31000) });
  assert.equal(told.at(-1).tokens, 31000);
});

test('a successful compaction clears immediately, even with an old read pending and a missing refresh', async () => {
  const { ask, waiting, answer } = asking();
  const told = [];
  const meter = piContextMeter({ ask, settings, emit: reading => told.push(reading) });
  meter.start();
  await answer({ contextUsage: usage(250000), cost: 2 });
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  meter.observe({ type: 'compaction_start' });
  meter.observe({ type: 'compaction_end', aborted: false });
  assert.deepEqual(told.at(-1), { ...told[0], tokens: null });
  assert.equal(waiting.length, 1);
  await answer({ contextUsage: usage(258338) });
  assert.equal(waiting.length, 1, 'one refresh follows the old read');
  await answer(null);
  assert.equal(told.length, 3, 'neither reply restores the pre-compaction count');
  assert.deepEqual(await meter.finish(null), { ...told[0], tokens: null });
});

test('cancelled and failed compactions restore the last count without waiting for stats', async () => {
  for (const outcome of [{ aborted: true }, { aborted: false, errorMessage: 'Timed out' }]) {
    const { ask, waiting, answer } = asking();
    const told = [];
    const meter = piContextMeter({ ask, settings, emit: reading => told.push(reading) });
    meter.start();
    await answer({ contextUsage: usage(258338), cost: 2 });
    meter.observe({ type: 'compaction_start' });
    meter.observe({ type: 'compaction_end', ...outcome });
    assert.deepEqual(told.at(-1), told[0]);
    waiting.shift().reject(Error('No stats'));
    await settle();
    assert.deepEqual(await meter.finish(null), told[0]);
  }
});

test('a late refresh cannot clear the next compaction or survive its successful end', async () => {
  const { ask, answer } = asking();
  const told = [];
  const meter = piContextMeter({ ask, settings, emit: reading => told.push(reading) });
  meter.start();
  await answer({ contextUsage: usage(258338) });
  meter.observe({ type: 'compaction_start' });
  meter.observe({ type: 'compaction_end', aborted: true });
  meter.observe({ type: 'compaction_start' });
  await answer({ contextUsage: usage(259000) });
  assert.deepEqual(told.at(-1), { ...told[0], tokens: 259000, compacting: true });
  meter.observe({ type: 'compaction_end', aborted: false });
  await answer(null);
  assert.deepEqual(told.at(-1), { ...told[0], tokens: null });
});

test('finishing during compaction never saves a live indicator on the turn', async () => {
  const told = [];
  const meter = piContextMeter({ ask: async () => ({ contextUsage: usage(258338) }), settings, emit: reading => told.push(reading) });
  await meter.start();
  meter.observe({ type: 'compaction_start' });
  assert.deepEqual(await meter.finish(null), told[0]);
  assert.equal(told.length, 2, 'finishing does not emit another live reading');
});

test('an ask that fails or finds nothing changes nothing and fails nothing', async () => {
  let calls = 0;
  const told = [];
  const answers = [() => { throw Error('Pi is gone.'); }, () => null, () => ({ contextUsage: usage(9000) })];
  const meter = piContextMeter({ ask: async () => answers[calls++](), settings: Promise.reject(Error('unreadable')), auto: true, emit: reading => told.push(reading) });
  meter.start();
  await settle();
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  await settle();
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  await settle();
  assert.equal(calls, 3);
  assert.deepEqual(told, [{ engine: 'pi', tokens: 9000, window: 272000, auto: true }]);
});

test("once the turn has finished nothing more is told, and its last reading is Pi's final one", async () => {
  const { ask, answer } = asking();
  const told = [];
  const meter = piContextMeter({ ask, settings, auto: true, emit: reading => told.push(reading) });
  meter.start();
  await answer({ contextUsage: usage(40000) });
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  assert.deepEqual(await meter.finish({ contextUsage: usage(42000) }),
    { engine: 'pi', tokens: 42000, window: 272000, auto: true, compactAt: 255616, keepRecent: 20000 });
  await answer({ contextUsage: usage(41000) });
  meter.observe({ type: 'compaction_start' });
  meter.observe({ type: 'message_end', message: { role: 'assistant' } });
  await settle();
  assert.deepEqual(told.map(reading => reading.tokens), [40000]);
  assert.equal((await piContextMeter({ ask, settings, emit: () => {} }).finish(null)), null, 'a turn with no reading has none');
  const kept = piContextMeter({ ask: async () => ({ contextUsage: usage(7000) }), settings, auto: true, emit: () => {} });
  kept.start();
  await settle();
  assert.equal((await kept.finish(undefined)).tokens, 7000, 'without final stats the last reading stays');
});

test('a reading from an engine is kept only when it is one', () => {
  const reading = { engine: 'claude', tokens: 5, window: null, auto: true };
  assert.deepEqual(contextReading({ ...reading, extra: 'dropped' }), reading);
  assert.deepEqual(contextReading({ ...reading, compacting: true, compactAt: 3, keepRecent: 2 }), { ...reading, compacting: true, compactAt: 3, keepRecent: 2 });
  assert.deepEqual(contextReading({ ...reading, compacting: false }), reading);
  const remembered = { ...reading, window: 1000000, windowRemembered: true };
  assert.deepEqual(contextReading(remembered), remembered, 'a window remembered from the last session on its model stays marked');
  assert.deepEqual(contextReading({ ...reading, windowRemembered: true }), reading, 'with no window, none is remembered');
  for (const bad of [null, 'reading', { ...reading, engine: 'gpt' }, { ...reading, tokens: -1 }, { ...reading, tokens: 1.5 }, { ...reading, window: 0 },
    { ...reading, auto: 'yes' }, { ...reading, compactAt: -3 }, { engine: 'pi', tokens: 1, auto: true }]) {
    assert.equal(contextReading(bad), null, JSON.stringify(bad));
  }
  for (const sessionCostUsd of [0, 0.0123]) {
    assert.deepEqual(contextReading({ ...reading, sessionCostUsd }), { ...reading, sessionCostUsd });
  }
  for (const sessionCostUsd of [null, -1, Infinity, NaN, '0.25']) {
    assert.deepEqual(contextReading({ ...reading, sessionCostUsd }), reading, 'an invalid estimate does not hide token usage');
  }
});

test('the runtime keeps each working run\'s reading and lets it go when the run stops', () => {
  const contexts = createContexts();
  assert.equal(contexts.published(), undefined, 'with none, nothing goes on the wire');
  const first = { engine: 'pi', tokens: 1000, window: 272000, auto: true };
  assert.equal(contexts.keep('session:a', first), true);
  assert.equal(contexts.keep('session:a', { ...first }), false, 'the same reading again changes nothing');
  assert.equal(contexts.keep('session:b', { engine: 'pi', tokens: 'many' }), false);
  assert.equal(contexts.keep('hobkin:0a1b2c3d:2', { engine: 'claude', tokens: 9, window: null, auto: true }), true);
  assert.deepEqual(contexts.published(), { 'session:a': first, 'hobkin:0a1b2c3d:2': { engine: 'claude', tokens: 9, window: null, auto: true } });
  contexts.endStopped({ 'session:a': { status: 'completed' }, 'hobkin:0a1b2c3d:2': { status: 'running' } });
  assert.deepEqual(Object.keys(contexts.published()), ['hobkin:0a1b2c3d:2']);
  contexts.endStopped({});
  assert.deepEqual(Object.keys(contexts.published()), ['hobkin:0a1b2c3d:2'], 'a run the state does not list yet keeps its reading');
});

test("a run's row keeps the last reading of its result, or of its wait", () => {
  const reading = { engine: 'pi', tokens: 1000, window: 272000, auto: true };
  assert.deepEqual(lastContext({ result: { context: reading } }), reading);
  assert.deepEqual(lastContext({ context: reading }), reading);
  assert.deepEqual(lastContext({ result: { context: { ...reading, tokens: 2000 } }, context: reading }).tokens, 2000);
  assert.equal(lastContext({ result: { context: { engine: 'pi' } } }), null);
  const cost = { usd: 1.3335056, kind: 'estimate', cumulative: true, sessionId: 'this-session' };
  const result = { context: reading, sessionId: cost.sessionId, cost };
  assert.deepEqual(lastContext({ result }), { ...reading, sessionCostUsd: cost.usd });
  assert.deepEqual(lastContext({ result: { ...result, cost: { ...cost, cumulative: false } } }), reading);
  assert.deepEqual(lastContext({ result: { ...result, sessionId: 'another' } }), reading);
  assert.equal(lastContext({}), null);
});

test('sessionFileBytes caches settled sizes until revision changes and throttles active stats to once per 5s', () => {
  clearSessionFileBytesCache();
  let calls = 0;
  let size = 4096;
  const stat = () => {
    calls++;
    return { size };
  };

  assert.equal(sessionFileBytes('/tmp/h1.jsonl', '1:t1', false, 1000, stat), 4096);
  assert.equal(calls, 1);

  // Settled entry does not re-stat even long after TTL while revision is unchanged.
  size = 8192;
  assert.equal(sessionFileBytes('/tmp/h1.jsonl', '1:t1', false, 999_000, stat), 4096);
  assert.equal(calls, 1);

  // Revision bump invalidates the cache immediately.
  assert.equal(sessionFileBytes('/tmp/h1.jsonl', '2:t2', false, 999_000, stat), 8192);
  assert.equal(calls, 2);

  // Active entry reuses cache within 5s, then refreshes after 5s.
  size = 12_288;
  assert.equal(sessionFileBytes('/tmp/h1.jsonl', '2:t2', true, 1_000_000, stat), 8192);
  assert.equal(calls, 2);
  assert.equal(sessionFileBytes('/tmp/h1.jsonl', '2:t2', true, 1_005_000, stat), 12_288);
  assert.equal(calls, 3);
  clearSessionFileBytesCache();
});
