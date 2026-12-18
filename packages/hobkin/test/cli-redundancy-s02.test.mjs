import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnedAgents } from '../src/cli/owned-agents.mjs';
import { createOwnedLifecycle } from '../src/cli/owned-agent-lifecycle.mjs';
import { loadWorkflows, readWorkflowSwitches, switchWorkflow } from '../src/cli/workflows.mjs';
import { autoFitCategory, reportCategory } from '../src/cli/routine-categories.mjs';
import { UsageLedger } from '../src/cli/usage.mjs';
import { markPosted, recordSessionEnd, recordSessionStart, sessionReports, sessionsToPost } from '../src/cli/session-log.mjs';
import { readReportIds, reportReadStates, Telemetry, trackingSince } from '../src/cli/telemetry.mjs';
import { deletedReportIds, deleteReports, saveReport } from '../src/cli/reports.mjs';
import { readBoard, readValue, readValues, writeBoard } from '../src/cli/widgets.mjs';
import { readProfile, updateProfile } from '../src/cli/profile.mjs';
import { readSetupFacts, writeSetupFacts } from '../src/cli/setup-facts.mjs';
import { createTurnMetrics } from '../src/cli/turn-metrics.mjs';
import { presidentialBrief } from '../src/cli/presidential-brief.mjs';
import { listTemplates } from '../src/cli/routine-templates.mjs';
import { findAnswerRule, readStandingRules, saveStandingRule } from '../src/cli/standing-rules.mjs';
import { reviewActionGuidance } from '../src/cli/review-command.mjs';
import { curate, experienceContext } from '../src/reflection-core.mjs';
import { moodFor } from '../src/cli/mood.mjs';
import { readUiSettingsFile } from '../src/cli/ui-settings-reader.mjs';
import { isGuardedKind } from '../src/cli/outward.mjs';
import { providerObservation } from '../src/cli/setup-signin-contract.mjs';
import { keptPrompt } from '../src/cli/prompt-parts.mjs';
import { nextOccurrence } from '../src/cli/runner.mjs';

function tempHome(t) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-s02-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'runtime'), { recursive: true, mode: 0o700 });
  return root;
}

test('s02-01: owned-agents & lifecycle preserve exact ordering while avoiding O(R*(R+C)) scans', async () => {
  const published = [];
  let startCount = 0;
  const resolvers = new Map();
  const tree = createOwnedAgents({
    maxRunning: 2,
    maxQueued: 8,
    adapter: {
      start(agent) {
        startCount += 1;
        const d = Promise.withResolvers();
        resolvers.set(agent.id, d);
        return { cancel: async () => true, result: d.promise };
      },
    },
  });

  // Register 200 historical helperless roots + 2 roots with helpers in specific registration order.
  tree.registerRoot({ id: 'root-a', allowHelpers: true });
  for (let i = 0; i < 200; i += 1) tree.registerRoot({ id: `empty-${i}`, allowHelpers: false });
  tree.registerRoot({ id: 'root-b', allowHelpers: true });

  // Spawn on root-b FIRST, then root-a: listAll() must preserve root registration order (root-a before root-b).
  const hb1 = tree.spawn('root-b', { name: 'b-helper-1', allowHelpers: false });
  const ha1 = tree.spawn('root-a', { name: 'a-helper-1', allowHelpers: false });
  const hb2 = tree.spawn('root-b', { name: 'b-helper-2', allowHelpers: false });

  assert.equal(tree.occupiedCount(), 2);
  assert.equal(hb2.status, 'queued');
  assert.deepEqual(tree.listAll().map(n => n.name), ['a-helper-1', 'b-helper-1', 'b-helper-2']);
  assert.deepEqual(tree.listActive().map(n => n.name), ['a-helper-1', 'b-helper-1', 'b-helper-2']);

  // Settle hb1 -> queued hb2 drains and starts automatically.
  resolvers.get(hb1.id).resolve('done-b1');
  await new Promise(r => setImmediate(r));
  assert.equal(startCount, 3);
  assert.equal(tree.occupiedCount(), 2);
  assert.deepEqual(tree.listActive().map(n => n.name), ['a-helper-1', 'b-helper-2']);

  resolvers.get(ha1.id).resolve('done-a1');
  resolvers.get(hb2.id).resolve('done-b2');
  await new Promise(r => setImmediate(r));
  assert.equal(tree.occupiedCount(), 0);
  assert.deepEqual(tree.listActive(), []);

  // Verify lifecycle notify() publishes performance once per child in root registration order.
  const lifecycle = createOwnedLifecycle({
    maxRunning: 2,
    onPerformance: payload => { published.push(payload.id); },
  });
  const ext = () => ({
    start(identity) {
      const d = Promise.withResolvers();
      resolvers.set(`ext:${identity.id}`, d);
      return { cancel: async () => true, result: d.promise, snapshot: () => ({ performance: { schemaVersion: 1 } }) };
    },
  });
  const r1 = lifecycle.register({ id: 'life-1', binding: { model: 'a/b', effort: 'low' }, allowHelpers: true, external: ext() });
  for (let i = 0; i < 100; i += 1) lifecycle.register({ id: `life-empty-${i}`, binding: { model: 'a/b', effort: 'low' }, allowHelpers: false });
  const r2 = lifecycle.register({ id: 'life-2', binding: { model: 'a/b', effort: 'low' }, allowHelpers: true, external: ext() });
  const c2 = r2.request({ action: 'spawn', name: 'c2', brief: 'work 2' });
  const c1 = r1.request({ action: 'spawn', name: 'c1', brief: 'work 1' });
  assert.deepEqual(lifecycle.rows().map(r => r.id), [c1.id, c2.id]);
  resolvers.get(`ext:${c2.id}`).resolve('ok');
  resolvers.get(`ext:${c1.id}`).resolve('ok');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(published.length, 2);
  assert.deepEqual(new Set(published), new Set([c1.id, c2.id]));
  await lifecycle.close();
});

test('s02-02: loadWorkflows caches switches and workflows-seen.json across unchanged ticks', t => {
  const root = tempHome(t);
  const wfDir = join(root, 'wf');
  mkdirSync(wfDir, { recursive: true });
  writeFileSync(join(wfDir, 'daily.md'), '---\n{"title":"Daily","at":"09:00","timezone":"UTC"}\n---\nDo daily work.\n');
  switchWorkflow(root, 'demo/daily', true, new Date('2026-11-01T00:00:00Z'));

  const folders = [{ id: 'demo', folder: wfDir, tools: [] }];
  const defaults = { model: 'openai/gpt-5', effort: 'low', cwd: root };
  const first = loadWorkflows(root, folders, defaults, Date.parse('2026-11-01T08:00:00Z'));
  assert.equal(first.schedules.length, 1);
  assert.equal(first.schedules[0].enabled, true);

  // Warm cache on second call (workflows-seen.json was just written on first call).
  loadWorkflows(root, folders, defaults, Date.parse('2026-11-01T08:00:01Z'));

  const origParse = JSON.parse;
  const origStringify = JSON.stringify;
  let parses = 0;
  let stringifies = 0;
  JSON.parse = (...args) => { parses += 1; return origParse(...args); };
  JSON.stringify = (...args) => { stringifies += 1; return origStringify(...args); };
  try {
    for (let i = 0; i < 10; i += 1) {
      const res = loadWorkflows(root, folders, defaults, Date.parse('2026-11-01T08:00:02Z') + i * 1000);
      assert.equal(res.schedules.length, 1);
    }
  } finally {
    JSON.parse = origParse;
    JSON.stringify = origStringify;
  }
  assert.equal(parses, 0, 'unchanged ticks should not re-parse workflow switches or seen files');
  assert.equal(stringifies, 10, 'only 1 defaultsKey stringify per loadWorkflows tick');

  // External change invalidates cache immediately.
  switchWorkflow(root, 'demo/daily', false, new Date('2026-11-01T09:00:00Z'));
  assert.equal(readWorkflowSwitches(root).switches['demo/daily'].enabled, false);
  const after = loadWorkflows(root, folders, defaults, Date.parse('2026-11-01T09:00:01Z'));
  assert.equal(after.schedules[0].enabled, false);
});

test('s02-03: autoFitCategory and reportCategory compile zero RegExps at runtime', () => {
  const OriginalRegExp = globalThis.RegExp;
  let compilations = 0;
  globalThis.RegExp = function CountingRegExp(...args) {
    compilations += 1;
    return new OriginalRegExp(...args);
  };
  try {
    for (let i = 0; i < 50; i += 1) {
      const r1 = autoFitCategory({ id: 'home-assistant-health', title: 'Home Assistant', prompt: 'Check zigbee and mqtt' });
      const r2 = reportCategory({ scheduleId: 'deleted-fincol', title: 'Wealthsimple billing invoice' }, new Map());
      assert.equal(r1.category, 'home');
      assert.equal(r2, 'finances');
    }
  } finally {
    globalThis.RegExp = OriginalRegExp;
  }
  assert.equal(compilations, 0);
});

test('s02-04: UsageLedger.sync performs zero deep-clones or full-ledger JSON.stringify on unchanged state', t => {
  const root = tempHome(t);
  const epoch = '2026-11-01T00:00:00.000Z';
  const ledger = UsageLedger.open(root, epoch);
  const runs = {};
  for (let i = 0; i < 200; i += 1) {
    runs[`run-${i}`] = {
      id: `run-${i}`,
      harness: 'pi',
      sessionId: `sess-${i}`,
      status: 'completed',
      finishedAt: new Date(Date.parse(epoch) + i * 1000).toISOString(),
      result: {
        freshSession: true,
        sessionId: `sess-${i}`,
        cost: { usd: 0.01, cumulative: true, kind: 'estimate', sessionId: `sess-${i}` },
      },
    };
  }
  const state = { runs };
  const first = ledger.sync(state);
  assert.ok(Math.abs(first.usd - 2.0) < 1e-9);

  const origParse = JSON.parse;
  const origStringify = JSON.stringify;
  let parses = 0;
  let stringifies = 0;
  JSON.parse = (...args) => { parses += 1; return origParse(...args); };
  JSON.stringify = (...args) => { stringifies += 1; return origStringify(...args); };
  try {
    for (let i = 0; i < 20; i += 1) {
      const snap = ledger.sync(state);
      assert.ok(Math.abs(snap.usd - 2.0) < 1e-9);
    }
  } finally {
    JSON.parse = origParse;
    JSON.stringify = origStringify;
  }
  assert.equal(parses, 0, 'no-op sync should perform zero JSON.parse calls');
  assert.equal(stringifies, 0, 'no-op sync should perform zero JSON.stringify calls');

  // Conflicting receipt still throws identically.
  const conflicting = {
    runs: {
      ...runs,
      'run-5': {
        ...runs['run-5'],
        result: { ...runs['run-5'].result, cost: { usd: 99, cumulative: true, kind: 'estimate', sessionId: 'sess-5' } },
      },
    },
  };
  assert.throws(() => ledger.sync(conflicting), /conflicting cost receipt/i);
  assert.ok(Math.abs(ledger.snapshot().usd - 2.0) < 1e-9, 'failed sync leaves ledger untouched');
});

test('s02-05 & s02-06 & s02-08: session-log, telemetry, and deletedReportIds cache unchanged files', t => {
  const root = tempHome(t);
  const reportFile = join(root, 'runtime', 'handoffs', 'sess-a.report.md');
  mkdirSync(join(root, 'runtime', 'handoffs'), { recursive: true, mode: 0o700 });
  writeFileSync(reportFile, 'Found 2 issues in CI.\n', { mode: 0o600 });
  recordSessionStart(root, { name: 'sess-a', title: 'CI check', report: reportFile }, 1000);
  recordSessionEnd({ name: 'sess-a', report: reportFile, outcome: 'completed' }, 2000);

  const toPost = sessionsToPost(root);
  assert.equal(toPost.length, 1);
  assert.equal(toPost[0].said, 'Found 2 issues in CI.');
  markPosted(root, toPost);
  saveReport(root, 'session:sess-a', 'Found 2 issues in CI.\n');

  const tel = Telemetry.open(root, 1000);
  tel.recordCaughtUp(['r1', 'r2', 'r3', 'r4', 'r5'], 'catch-up:1', 2000);
  tel.recordReportRead({ id: 'r2', dwellMs: 5000 }, 3000);
  deleteReports(root, ['session:sess-a']);

  // Warm caches.
  assert.equal(deletedReportIds(root).has('session:sess-a'), true);
  assert.equal(sessionReports(root, deletedReportIds(root)).length, 0);
  assert.equal(reportReadStates(root).get('r2'), 'read');
  assert.equal(trackingSince(root), 1000);

  const origParse = JSON.parse;
  let parses = 0;
  JSON.parse = (...args) => { parses += 1; return origParse(...args); };
  try {
    for (let i = 0; i < 10; i += 1) {
      assert.equal(deletedReportIds(root).has('session:sess-a'), true);
      assert.equal(sessionsToPost(root).length, 0);
      assert.equal(sessionReports(root, deletedReportIds(root)).length, 0);
      assert.equal(reportReadStates(root).get('r1'), 'caught-up');
      assert.equal(readReportIds(root).has('r2'), true);
      assert.equal(trackingSince(root), 1000);
    }
  } finally {
    JSON.parse = origParse;
  }
  assert.equal(parses, 0, 'repeated unchanged reads should not re-parse JSON/JSONL files');

  // Verify chmod invalidates deletedReportIds immediately.
  chmodSync(join(root, 'runtime', 'deleted-reports.json'), 0o644);
  assert.throws(() => deletedReportIds(root), /private bounded regular file/i);
});

test('s02-10, s02-20, s02-24, s02-25, s02-27: widgets, profile, setup-facts, turn-metrics, prompts, standing-rules, review-command cache cleanly', t => {
  const root = tempHome(t);
  writeBoard(root, [
    { id: 'clock-1', kind: 'clock', size: 'third', zone: 'America/Toronto' },
    { id: 'cmd-1', kind: 'command', size: 'half', title: 'Status', run: 'echo ok', every: '5m' },
  ]);
  mkdirSync(join(root, 'widgets', 'values'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'widgets', 'values', 'cmd-1.json'), JSON.stringify({
    version: 1, id: 'cmd-1', key: 'abc', at: '2026-11-01T00:00:00.000Z', ms: 10, error: null, body: { view: 'stat', value: 'ok' }, bodyAt: '2026-11-01T00:00:00.000Z',
  }));
  updateProfile(root, { name: 'Leo', call: 'Leo' });
  writeSetupFacts(root, [{ about: 'Role', said: 'Engineer' }]);
  saveStandingRule(root, { kind: 'answer', match: { kind: 'triage', asker: 'routine:daily' }, then: { answer: 'skip', label: 'Skip' }, said: 'Skip daily triage.' });
  mkdirSync(join(root, 'client', 'reviews'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'client', 'reviews', 'agents.json'), JSON.stringify({ 'rev-1': { hobkin: 'hob-1', ended: false } }));

  // Warm caches.
  assert.equal(readBoard(root).widgets.length, 2);
  assert.equal(readValue(root, 'cmd-1').body.value, 'ok');
  assert.equal(readValues(root)['cmd-1'].body.value, 'ok');
  assert.equal(readProfile(root).name, 'Leo');
  assert.equal(readSetupFacts(root).facts.length, 1);
  assert.ok(presidentialBrief().length > 100);
  assert.ok(listTemplates(root).templates.length > 0);
  assert.equal(readStandingRules(root).length, 1);
  assert.ok(reviewActionGuidance(root, 'hob-1').includes('rev-1'));

  const origParse = JSON.parse;
  const origStringify = JSON.stringify;
  let parses = 0;
  let stringifies = 0;
  JSON.parse = (...args) => { parses += 1; return origParse(...args); };
  JSON.stringify = (...args) => { stringifies += 1; return origStringify(...args); };
  try {
    for (let i = 0; i < 10; i += 1) {
      assert.equal(readBoard(root).widgets.length, 2);
      assert.equal(readValues(root)['cmd-1'].body.value, 'ok');
      assert.equal(readProfile(root).name, 'Leo');
      assert.equal(readSetupFacts(root).facts.length, 1);
      assert.equal(findAnswerRule(root, { kind: 'triage', asker: 'routine:daily', choices: [{ value: 'skip', label: 'Skip' }] }).id.length, 8);
      assert.ok(reviewActionGuidance(root, 'hob-1').includes('rev-1'));
      assert.equal(reviewActionGuidance(root, 'other'), '');
      assert.ok(presidentialBrief().length > 100);
      assert.ok(listTemplates(root).templates.length > 0);
    }

    // s02-24: 200 streaming message_update deltas -> only 1 JSON.stringify for responseKey!
    stringifies = 0;
    const metrics = createTurnMetrics({ runId: 'run-1', sessionId: 'sess-1' });
    const identity = { runId: 'run-1', sessionId: 'sess-1' };
    const msg = { role: 'assistant', provider: 'anthropic', model: 'claude', timestamp: 12345, responseId: 'resp-1' };
    metrics.observe({ type: 'message_start', message: msg }, identity);
    for (let i = 0; i < 200; i += 1) {
      metrics.observe({ type: 'message_update', message: msg, assistantMessageEvent: { type: 'text_delta', delta: 'a' } }, identity);
    }
    const beforeEndStringifies = stringifies;
    metrics.observe({ type: 'message_end', message: { ...msg, usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } }, durationMs: 50 } }, identity);
    assert.equal(beforeEndStringifies, 1, '200 streaming deltas should serialize responseKey once');
    assert.equal(metrics.finish(identity).responses, 1);
  } finally {
    JSON.parse = origParse;
    JSON.stringify = origStringify;
  }
  assert.equal(parses, 0, 'cached reads should perform zero JSON.parse calls');
});

test('s02-12, s02-31, s02-32, s02-33, s02-35: pure computation, reflection trimming, ui-settings buffer sizing, and nextOccurrence', t => {
  const root = tempHome(t);
  writeFileSync(join(root, 'ui-settings.json'), JSON.stringify({ sound: true }), { mode: 0o600 });

  // s02-33: readUiSettingsFile does not allocate 1 MiB for tiny files.
  const origAlloc = Buffer.alloc;
  let bigAllocs = 0;
  Buffer.alloc = (size, ...rest) => {
    if (size > 65536) bigAllocs += 1;
    return origAlloc(size, ...rest);
  };
  try {
    const read = readUiSettingsFile(root);
    assert.equal(read.values.sound, true);
  } finally {
    Buffer.alloc = origAlloc;
  }
  assert.equal(bigAllocs, 0);

  // s02-31: experienceContext trims oversized collections without iterative full-object JSON.stringify.
  const evidence = [];
  for (let i = 0; i < 80; i += 1) {
    evidence.push({ id: `ev-${i}`, text: 'x'.repeat(200), kind: 'user', provider: 'openai', at: '2026-11-01T00:00:00Z' });
  }
  const state = { evidence, questions: [], lessons: [], decisions: [], assessments: [] };
  const origStringify = JSON.stringify;
  let fullSerializations = 0;
  JSON.stringify = (value, ...rest) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'omittedHistory')) fullSerializations += 1;
    return origStringify(value, ...rest);
  };
  let ctx;
  try {
    ctx = experienceContext(state, 'openai', 4000);
  } finally {
    JSON.stringify = origStringify;
  }
  assert.equal(fullSerializations, 1, 'experienceContext should serialize full context only once');
  assert.ok(Buffer.byteLength(JSON.stringify(ctx)) <= 4000);
  assert.equal(ctx.omittedHistory, true);
  assert.ok(ctx.evidence.length > 0 && ctx.evidence.length < 80);

  // s02-31: curate with indexed lookups.
  curate(state, {
    assessments: [{ taskId: 't1', signal: 'helpful', basis: 'explicit', reason: 'good', evidenceIds: ['ev-0', 'ev-1'] }],
    lessons: [{ id: 'l1', action: 'upsert', text: 'do x', confidence: 'supported', evidenceIds: ['ev-0'] }],
    decisions: [{ id: 'd1', action: 'create', proposal: 'make y', successSignal: 'ok', evidenceIds: ['ev-1'] }],
    answers: [],
  }, ['ev-0', 'ev-1'], '2026-11-01T01:00:00Z');
  assert.equal(state.assessments.length, 1);
  assert.equal(state.lessons.length, 1);
  assert.equal(state.decisions.length, 1);

  // s02-32 & s02-35: moodFor, isGuardedKind, providerObservation, keptPrompt.
  assert.equal(moodFor({ event: 'said', text: 'Thanks so much!' }).mood, 'love');
  assert.equal(moodFor({ event: 'turn', status: 'completed', text: 'Could you clarify what you mean?' }).mood, 'confused');
  assert.equal(isGuardedKind('send-email'), true);
  assert.equal(isGuardedKind('work:commit-time'), true);
  assert.equal(isGuardedKind('calendar-read'), false);
  assert.deepEqual(
    providerObservation({ providers: [{ id: 'openai', connected: true, apiKey: true }], models: [{ provider: 'openai', id: 'gpt-5' }] }),
    [{ id: 'openai', connected: true, routes: ['api-key'], modelAvailable: true }],
  );
  const kp = keptPrompt({
    memory: () => ['a', 'b'],
    decided: () => ['d1'],
  });
  kp.memory();
  assert.equal(kp.news(), null);

  // s02-12: nextOccurrence with 500 historical runs finds exact next slot.
  const schedule = { id: 'daily-check', cadence: 'daily', enabled: true, at: ['09:00', '17:00'], timezone: 'UTC' };
  const histRuns = [];
  for (let i = 0; i < 500; i += 1) {
    histRuns.push({ id: `old-${i}`, scheduleId: 'daily-check', scheduledAt: new Date(Date.parse('2026-01-01T09:00:00Z') + i * 3600000).toISOString() });
  }
  histRuns.push({ id: 'today-morning', scheduleId: 'daily-check', scheduledAt: '2026-11-01T09:00:00.000Z' });
  const next = nextOccurrence(schedule, new Date('2026-11-01T10:00:00Z'), { runs: histRuns });
  assert.equal(next.scheduledAt, '2026-11-01T17:00:00.000Z');
});
