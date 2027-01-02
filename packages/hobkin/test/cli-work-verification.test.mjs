import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { planBatch, summarize } from '../src/cli/work/verification/planner.mjs';
import { readVerification, writeVerification } from '../src/cli/work/verification/evidence.mjs';
import { inspectBatch, runBatch, replayFinding } from '../src/cli/work/verification/worker.mjs';

const head = 'b'.repeat(40);
const rule = (id, estimateMs = 500) => ({ id, digest: id.repeat(64), engine: 'hegel', rule: 'Keep this rule', actions: ['restart'], files: ['subject.ts'], estimateMs });
const one = rule('a');
const two = rule('b');
const passed = { state: 'passed', cases: 16 };
function fixture(t, rules = [one, two]) {
  const root = mkdtempSync(join(tmpdir(), 'verification-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const approvals = Object.fromEntries(rules.map(row => [row.id, row.digest]));
  return { root, slug: 'demo', repo: root, head, rules, approvals: () => approvals, check: async () => passed };
}

test('one planning ceiling for the change, measured locally and never a deadline', () => {
  const rules = [rule('a', 7000), rule('b', 5500), rule('c', 4000)];
  assert.deepEqual(planBatch(rules, {}).map(r => r.id), ['c', 'b']);
  assert.deepEqual(planBatch(rules, { [one.digest]: 100 }).map(r => r.id), ['a', 'c', 'b']);
  assert.deepEqual(planBatch([rule('d', 10001)], {}), []);
  assert.deepEqual(summarize([1000, 3000, 2000, 4000, 6500, 100, 1000, 1200, 800, 1100]), {
    count: 10, medianMs: 1150, p90Ms: 4000, medianUnder2s: true, p90Under5s: true,
  });
});

test('an overrun is still a pass; another idle visit cannot reset the same change’s allowance', async t => {
  const options = fixture(t);
  let ms = 100;
  const seen = [];
  const check = async ({ rule }) => { seen.push(rule.id); ms += 12000; return passed; };
  const first = await runBatch({ ...options, now: () => ms, check });
  assert.deepEqual(first.rows.map(r => r.state), ['passed', 'pending']);
  assert.equal(first.rows[0].durationMs, 12000);
  assert.equal(first.rows[1].manual, true);
  const again = await runBatch({ ...options, now: () => ms, check });
  assert.equal(again.started, 0);
  assert.deepEqual(seen, ['a']);
  const next = await runBatch({ ...options, rules: [two], explicitRule: 'b', now: () => ms, check });
  assert.deepEqual(next.rows.map(r => r.state), ['passed', 'passed']);
  await runBatch({ ...options, check });
  assert.deepEqual(seen, ['a', 'b']);
  assert.deepEqual(inspectBatch({ ...options, head: 'c'.repeat(40) }).rows, []);
});

test('only one worker owns the home, yields to foreground work and never treats stalled as failed', async t => {
  const options = fixture(t);
  let free = true;
  const running = await runBatch({ ...options, idle: () => free, check: async () => {
    assert.equal((await runBatch({ ...options, slug: 'other' })).busy, true);
    const later = inspectBatch({ ...options, now: () => Date.now() + 3600000 });
    assert.equal(later.rows[0].state, 'stalled');
    free = false;
    return passed;
  } });
  assert.deepEqual(running.rows.map(r => r.state), ['passed', 'pending']);
  assert.equal((await runBatch(options)).rows[1].state, 'passed');
});

test('restart recovers a claimed rule, preserves prior evidence, and discards revoked or changed approvals', async t => {
  const options = fixture(t);
  writeVerification(options.root, options.slug, head, [
    { id: 'a', digest: one.digest, state: 'passed', durationMs: 6 },
    { id: 'b', digest: two.digest, state: 'running', pid: 2147483646, startedAt: 0 },
  ]);
  assert.equal(inspectBatch(options).rows[1].state, 'interrupted');
  const seen = [];
  await runBatch({ ...options, check: async ({ rule }) => { seen.push(rule.id); return passed; } });
  assert.deepEqual(seen, ['b']);
  options.approvals().a = 'c'.repeat(64);
  delete options.approvals().b;
  assert.deepEqual(inspectBatch(options).rows, []);
  assert.deepEqual(readVerification(options.root, options.slug, head), [], 'the consumer requires local approval');
});

test('planned work shares the ceiling; a rule above it is pending until requested by name', async t => {
  const options = fixture(t, [rule('a', 5200), rule('b', 5100), rule('c', 11000)]);
  const first = await runBatch(options);
  assert.deepEqual(first.rows.map(row => row.state), ['pending', 'passed', 'pending']);
  const next = await runBatch(options);
  assert.deepEqual(next.rows.map(row => row.state), ['passed', 'passed', 'pending']);
  assert.equal(next.rows[2].manual, true);
  const single = await runBatch({ ...options, rules: [options.rules[2]], explicitRule: 'c' });
  assert.equal(single.rows[2].state, 'passed');
});

test('a partly used ceiling survives a new worker and does not charge time spent waiting for an idle turn', async t => {
  const options = fixture(t, [rule('a', 1000), rule('b', 2000), rule('c', 3000)]);
  let clock = 0;
  const run = () => runBatch({ ...options, now: () => clock, idle: () => clock !== 7500,
    check: async ({ rule }) => { clock += rule.id === 'a' ? 7500 : 2000; return passed; } });
  const first = await run();
  assert.equal(first.started, 1);
  clock += 90000;
  const next = await run();
  assert.deepEqual(next.rows.map(row => row.state), ['passed', 'passed', 'pending']);
  assert.equal(next.rows[2].manual, true);
  assert.equal((await run()).started, 0);
});

test('a rule revoked before launch stays unexecuted and invisible even to the same batch', async t => {
  const options = fixture(t);
  const seen = [];
  const batch = await runBatch({ ...options, check: async ({ rule }) => {
    seen.push(rule.id);
    delete options.approvals().b;
    return passed;
  } });
  assert.deepEqual(seen, ['a']);
  assert.deepEqual(batch.rows.map(row => row.id), ['a']);
});

test('a replay must reproduce the same counterexample and cannot erase a confirmed finding', async t => {
  const options = fixture(t, [one]);
  const broken = { state: 'violated', trace: ['restart'] };
  const calls = [];
  const check = async ({ replay }) => { calls.push(replay); return broken; };
  const observed = await runBatch({ ...options, check });
  assert.equal(observed.rows[0].state, 'violated');
  assert.deepEqual(observed.rows[0].trace, ['restart']);
  assert.equal((await replayFinding({ ...options, id: 'a', check })).reproduced, true);
  assert.deepEqual(calls.at(-1), ['restart']);
  assert.equal((await replayFinding({ ...options, id: 'a' })).reproduced, false);
  assert.equal(inspectBatch(options).rows[0].state, 'violated');
  delete options.approvals().a;
  await assert.rejects(replayFinding({ ...options, id: 'a' }), /approved/);
});

test('runner trouble and malformed output are not violations or silent passes; retry is explicit', async t => {
  const options = fixture(t);
  let count = 0;
  const check = async () => {
    if (++count === 1) throw Error('private fixture contents');
    return { state: 'violated' };
  };
  const result = await runBatch({ ...options, check });
  assert.deepEqual(result.rows.map(r => r.state), ['interrupted', 'interrupted']);
  assert.ok(!JSON.stringify(result).includes('private fixture contents'));
  await runBatch({ ...options, check });
  assert.equal(count, 2);
  assert.deepEqual((await runBatch({ ...options, retry: true })).rows.map(r => r.state), ['passed', 'passed']);
});

test('AbortSignal and bounded timeoutMs interrupt a hung rule and release the verification lock cleanly', async t => {
  const options = fixture(t, [one]);
  const controller = new AbortController();
  let sawSignal = null;
  const abortedRun = await runBatch({
    ...options,
    signal: controller.signal,
    check: ({ signal }) => new Promise(resolve => {
      sawSignal = signal;
      signal.addEventListener('abort', () => resolve({ state: 'interrupted', reason: 'aborted' }), { once: true });
      setTimeout(() => controller.abort(), 30);
    }),
  });
  assert.ok(sawSignal?.aborted);
  assert.equal(abortedRun.rows[0].state, 'interrupted');

  // Lock must be released; a bounded timeoutMs also interrupts a hung rule and frees the lock.
  const timedOutRun = await runBatch({
    ...options,
    retry: true,
    timeoutMs: 40,
    check: ({ signal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve({ state: 'interrupted', reason: 'timed out' }), { once: true });
    }),
  });
  assert.equal(timedOutRun.rows[0].state, 'interrupted');
  assert.match(timedOutRun.rows[0].reason, /timed out/i);

  // Subsequent run acquires the lock cleanly and passes.
  const recovered = await runBatch({ ...options, retry: true, check: async () => passed });
  assert.equal(recovered.busy, undefined);
  assert.equal(recovered.rows[0].state, 'passed');
});
