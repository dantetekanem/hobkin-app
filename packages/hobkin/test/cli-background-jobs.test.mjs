import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BackgroundJobs } from '../src/cli/background-jobs.mjs';

function fixture(t, handlers, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const errors = [];
  const jobs = new BackgroundJobs(handlers, { now: Date.now, onError: (key, error) => errors.push([key, error.message]), ...options });
  t.after(() => jobs.close());
  const pass = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  return { jobs, pass, errors };
}

test('a burst has one deadline, the newest input and a bounded set of job names', async t => {
  const sent = [];
  const { jobs, pass } = fixture(t, { dashboard: value => sent.push(value), pulse: () => sent.push('pulse') });
  jobs.push('dashboard', 25, 'first');
  jobs.push('pulse', 100);
  await pass(20);
  for (let i = 0; i < 1000; i++) jobs.push('dashboard', 25, i);
  assert.throws(() => jobs.push('per-file-name'), /unknown/i);
  await pass(5);
  assert.deepEqual(sent, [999]);
  jobs.push('pulse', 5);
  await pass(5);
  assert.deepEqual(sent, [999, 'pulse']);
  await pass(100);
  assert.deepEqual(sent, [999, 'pulse']);
});

test('a push during a running job leaves one trailing pass; independent urgent work does not wait', async t => {
  const gate = Promise.withResolvers();
  const sent = [];
  const { jobs, pass } = fixture(t, {
    mail: () => sent.push('mail'),
    dashboard: async value => { sent.push(value); if (value === 1) await gate.promise; return value; },
  });
  const first = jobs.runNow('dashboard', 1);
  assert.equal(jobs.running('dashboard'), first);
  for (let i = 2; i <= 500; i++) jobs.push('dashboard', 10, i);
  await pass(50);
  await jobs.runNow('mail');
  assert.deepEqual(sent, [1, 'mail']);
  gate.resolve();
  assert.equal(await first, 1);
  await pass(0);
  assert.deepEqual(sent, [1, 'mail', 500]);
  assert.equal(jobs.pending('dashboard'), false);
});

test('one urgent drain takes pending signals once; simultaneous explicit waits share the trailing result', async t => {
  const gate = Promise.withResolvers();
  let n = 0;
  const { jobs, pass } = fixture(t, { mail: async () => { n++; await gate.promise; return n; } });
  jobs.push('mail', 25);
  const first = jobs.runNow('mail');
  const next = jobs.runNow('mail');
  assert.equal(next, jobs.runNow('mail'));
  gate.resolve();
  assert.equal(await first, 1);
  await pass(0);
  assert.equal(await next, 2);
  await pass(30);
  assert.equal(n, 2);
});

test('capacity is bounded; oldest deadline wins before priority ties and a failure never strands another job', async t => {
  const sent = [];
  const gate = Promise.withResolvers();
  const { jobs, errors, pass } = fixture(t, {
    mail: () => sent.push('mail'),
    activity: () => sent.push('activity'),
    dashboard: () => { sent.push('dashboard'); throw Error('bad view'); },
    slow: () => gate.promise,
  }, { limit: 1 });
  const first = jobs.runNow('slow');
  jobs.push('activity', 20);
  jobs.push('dashboard', 5);
  jobs.push('mail', 20);
  await pass(50);
  assert.deepEqual(sent, []);
  gate.resolve();
  await first;
  await pass(0);
  await pass(0);
  await pass(0);
  assert.deepEqual(sent, ['dashboard', 'mail', 'activity']);
  assert.deepEqual(errors, [['dashboard', 'bad view']]);
  await assert.rejects(jobs.runNow('dashboard'), /bad view/);
  assert.equal(errors.length, 1, 'direct callers handle their own failures');
});

test('cancelling withdraws a signal; shutdown rejects queued callers, drains active work and fences late producers', async t => {
  const sent = [];
  const gate = Promise.withResolvers();
  const { jobs, pass } = fixture(t, { mail: () => gate.promise, activity: () => sent.push('activity') });
  jobs.push('activity', 25);
  jobs.cancel('activity');
  await pass(25);
  const active = jobs.runNow('mail');
  const waiting = jobs.runNow('mail');
  jobs.push('activity', 20);
  let stopped = false;
  const closing = jobs.close().then(() => { stopped = true; });
  await assert.rejects(waiting, /closed/i);
  jobs.push('activity', 0);
  await assert.rejects(jobs.runNow('activity'), /closed/i);
  await pass(100);
  assert.equal(stopped, false);
  gate.resolve();
  await Promise.all([active, closing]);
  assert.deepEqual(sent, []);
});
