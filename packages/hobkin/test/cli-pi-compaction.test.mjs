import assert from 'node:assert/strict';
import test from 'node:test';
import { compact, shouldCompact, estimateTokens } from '@earendil-works/pi-coding-agent';
import { compactionLog, durableCompaction } from '../src/cli/pi-compaction.mjs';

const model = { provider: 'openai-codex', api: 'openai-codex-responses', contextWindow: 272000 };
const settings = { enabled: true, reserveTokens: 16384 };
const message = { role: 'user', content: 'Keep the request.', timestamp: 1 };
const preparation = { messagesToSummarize: [message], turnPrefixMessages: [], tokensBefore: 256173,
  firstKeptEntryId: 'tail', fileOps: { read: new Set(), written: new Set(), edited: new Set() } };
const ok = { stopReason: 'stop', content: [{ type: 'text', text: 'Saved.' }] };
const error = errorMessage => ({ stopReason: 'error', content: [], errorMessage });
const policy = Object.freeze({ enabled: true, baseDelayMs: 1, maxRetries: 3 });

const split = { ...preparation, isSplitTurn: true, turnPrefixMessages: [{ ...message, content: 'Latest correction.' }] };
const largeSplit = { ...split, messagesToSummarize: [{ ...message, content: 'x'.repeat(800000) }] };

function fixture({ reason = 'threshold', selected = model, retry = policy, input = preparation } = {}) {
  const controller = new AbortController();
  let now = 0, timer;
  const calls = [], retries = [], prompts = [];
  const guard = durableCompaction({ compact, shouldCompact, estimateTokens }, {
    now: () => now,
    setTimer(fn, ms) {
      assert.equal(timer, undefined);
      timer = { fn, due: now + ms, refresh() { this.due = now + ms; } };
      return timer;
    },
    clearTimer(handle) { assert.equal(handle, timer); timer = undefined; },
  });
  const advance = ms => { now += ms; if (timer && timer.due <= now) timer.fn(); };
  const due = tokens => guard.shouldCompact(tokens, model.contextWindow, settings);
  const run = respond => {
    guard.observe({ type: 'compaction_start', reason });
    const stream = (_, context, options) => {
      calls.push(options);
      prompts.push(JSON.stringify(context.messages));
      return { result: () => respond(options, calls.length) };
    };
    return guard.compact(input, selected, undefined, undefined, undefined, controller.signal, 'high', stream,
      undefined, retry, { onRetryScheduled: (...args) => retries.push(args) });
  };
  return { guard, advance, due, run, calls, retries, prompts, controller, pending: () => Boolean(timer) };
}

test('one request covers both sides of a split, in order, without changing the cut or duplicating file lists', async () => {
  const prior = 'Original ask and progress.';
  const input = Object.freeze({ ...split, previousSummary: `${prior}\n\n<read-files>\na.ts\n</read-files>`,
    fileOps: { read: new Set(['a.ts']), written: new Set(['a.ts']), edited: new Set(['b.ts']) } });
  const f = fixture({ input });
  const usage = { totalTokens: 123 };
  const saved = await f.run(() => ({ ...ok, usage }));
  assert.equal(f.calls.length, 1);
  const [prompt] = f.prompts;
  for (const text of [prior, message.content, split.turnPrefixMessages[0].content]) assert.equal(prompt.split(text).length, 2);
  assert.ok(prompt.indexOf(message.content) < prompt.indexOf('Latest correction.'));
  assert.ok(saved.summary.startsWith(prior));
  assert.ok(saved.summary.includes('Saved.'));
  assert.equal(saved.summary.split('a.ts').length, 2);
  assert.deepEqual(saved.details, { readFiles: [], modifiedFiles: ['a.ts', 'b.ts'] });
  assert.equal(saved.firstKeptEntryId, input.firstKeptEntryId);
  assert.equal(saved.tokensBefore, input.tokensBefore);
  assert.deepEqual(saved.usage, usage);
});

test('the first split and an oversized previous checkpoint each consolidate with one call', async () => {
  for (const previousSummary of [undefined, 'Earlier work. '.repeat(5000)]) {
    const f = fixture({ input: { ...split, previousSummary } });
    const saved = await f.run(() => ok);
    assert.equal(f.calls.length, 1);
    assert.equal(saved.summary, 'Saved.');
    if (previousSummary) assert.ok(f.prompts[0].includes(previousSummary));
  }
});

test('incremental checkpoints reuse history only once, even on retry, and never silently cut older text', async () => {
  const prior = 'Older details.\n\n<read-files>\nnot-in-inventory\n</read-files>';
  const f = fixture({ input: { ...preparation, previousSummary: prior } });
  const result = await f.run((options, n) => n === 1 ? error('timeout') : ok);
  assert.equal(f.calls.length, 2);
  assert.ok(result.summary.startsWith(prior));
  assert.equal(result.summary.split('Older details.').length, 2);
  assert.equal(f.calls[1].transport, 'sse');
});

test('an empty or truncated update cannot pass off prior history and the file list as a new checkpoint', async () => {
  for (const stopReason of ['stop', 'length']) {
    const f = fixture({ input: { ...split, previousSummary: 'Earlier work.' } });
    await assert.rejects(f.run(() => ({ stopReason, content: [{ type: 'text', text: stopReason === 'stop' ? ' ' : 'Partial' }] })));
    assert.equal(f.calls.length, 1);
  }
});

test('a turn with no earlier messages keeps Pi’s single prefix request and untouched prior history', async () => {
  const f = fixture({ input: { ...split, messagesToSummarize: [], previousSummary: 'Earlier work.' } });
  const saved = await f.run(() => ok);
  assert.equal(f.calls.length, 1);
  assert.equal(saved.summary, 'Earlier work.\n\n---\n\n**Turn Context (split turn):**\n\nSaved.');
});

test('an idle Codex summary retries inside the same compaction, on SSE, without restarting the finished half', async () => {
  const f = fixture({ input: largeSplit });
  const saved = await f.run((options, n) => {
    if (n === 1) return ok;
    if (n === 2) {
      f.advance(90000);
      return { stopReason: 'aborted', content: [{ type: 'text', text: 'Partial' }] };
    }
    return ok;
  });
  assert.equal(saved.firstKeptEntryId, 'tail');
  assert.equal(saved.summary, 'Saved.\n\n---\n\n**Turn Context (split turn):**\n\nSaved.');
  assert.deepEqual(f.calls.map(x => x.transport), [undefined, undefined, 'sse']);
  assert.deepEqual(f.calls.map(x => x.signal.aborted), [false, true, false]);
  assert.deepEqual(f.retries.map(([attempt, max]) => [attempt, max]), [[1, 1]]);
  assert.equal(f.controller.signal.aborted, false);
  assert.equal(f.pending(), false);
});

test('heartbeats cannot keep a stalled request alive and a late result cannot replace the retry', async () => {
  const f = fixture({ input: largeSplit });
  const late = Promise.withResolvers();
  const saved = await f.run(async (options, n) => {
    if (n === 1) {
      f.advance(80000);
      await options.onProviderStreamEvent({ type: 'response.in_progress' });
      f.advance(10000);
      assert.ok(options.signal.aborted);
      return late.promise;
    }
    late.resolve({ stopReason: 'stop', content: [{ type: 'text', text: 'Superseded' }] });
    return ok;
  });
  assert.doesNotMatch(saved.summary, /Superseded/);
  assert.deepEqual(f.calls.map(x => x.transport), [undefined, 'sse', undefined]);
  assert.equal(f.pending(), false);
});

test('progress keeps a slow summary alive; stopping the turn never retries or saves partial text', async () => {
  const f = fixture();
  assert.equal((await f.run(async options => {
    for (let i = 0; i < 4; i++) {
      f.advance(80000);
      await options.onProviderStreamEvent({ type: 'response.output_text.delta' });
      assert.equal(options.signal.aborted, false);
    }
    return ok;
  })).summary, 'Saved.');
  assert.equal(f.pending(), false);
  const stopped = fixture();
  await assert.rejects(stopped.run(options => {
    stopped.controller.abort();
    assert.equal(options.signal.aborted, true);
    return { stopReason: 'aborted', content: [] };
  }), { name: 'AbortError' });
  assert.equal(stopped.pending(), false);
  assert.equal(stopped.calls.length, 1);
  assert.ok(stopped.due(258373));
});

test('after exhaustion the next small tool batch cannot start another compaction; pressure, time or a new turn can', async () => {
  for (const reset of ['time', 'agent_settled', 'agent_start', 'pressure']) {
    const f = fixture();
    assert.ok(f.due(256173));
    await assert.rejects(f.run(() => error('WebSocket idle timeout')), /timeout/);
    f.guard.observe({ type: 'compaction_end', reason: 'threshold', errorMessage: 'Summary failed' });
    assert.equal(f.calls.length, 2);
    f.advance(17000);
    assert.equal(f.due(258373), false);
    assert.ok(f.guard.shouldCompact(258373, 260000, settings));
    assert.ok(f.guard.shouldCompact(253000, 272000, { ...settings, reserveTokens: 40000 }));
    if (reset === 'time') f.advance(43000);
    else if (reset !== 'pressure') f.guard.observe({ type: reset });
    assert.ok(f.due(reset === 'pressure' ? 258400 : 258373));
    assert.equal(f.due(255616), false);
    assert.equal(f.guard.shouldCompact(272000, 272000, { ...settings, enabled: false }), false);
  }
});

test('the attempt log ignores branch retries, counts independent attempts and never copies content', () => {
  const facts = [];
  const observe = compactionLog((_, event) => facts.push(event), () => 10);
  observe({ type: 'summarization_retry_scheduled', errorMessage: 'private' });
  observe({ type: 'compaction_start', reason: 'private' });
  observe({ type: 'compaction_end', aborted: true, errorMessage: 'private' });
  observe({ type: 'compaction_start', reason: 'threshold' });
  observe({ type: 'compaction_end', errorMessage: 'private' });
  assert.deepEqual(facts, [
    { attempt: 1, reason: 'unknown' },
    { attempt: 1, reason: 'unknown', status: 'cancelled', ms: 0, retries: 0 },
    { attempt: 2, reason: 'threshold' },
    { attempt: 2, reason: 'threshold', status: 'failed', cause: 'unknown', ms: 0, retries: 0 },
  ]);
});

test('no new retries for opt-outs or quota failures; manual, overflow and other providers keep Pi policy', async () => {
  for (const params of [{ retry: { ...policy, enabled: false } }, { retry: { ...policy, maxRetries: 0 } }, {}]) {
    const f = fixture(params);
    await assert.rejects(f.run(() => error(params.retry ? 'timeout' : 'usage limit reached')));
    assert.equal(f.calls.length, 1);
  }
  for (const params of [{ reason: 'manual' }, { reason: 'overflow' }, { selected: { ...model, provider: 'other', api: 'other' } }]) {
    const f = fixture(params);
    await f.run((options, n) => n < 3 ? error('timeout') : ok);
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.every(options => options.signal === f.controller.signal && !options.transport));
  }
});
