import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordEvent, recordRunFinished, readEvents } from '../src/cli/events.mjs';
import { main } from '../src/cli/main.mjs';
import { modelsReport, formatModelsReport } from '../src/cli/models-report.mjs';

const day = 86400000;
const fixture = t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-model-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const event = (type, facts, age = day) => recordEvent(root, type, facts, now - age);
  const finish = (id, extra = {}, age = day) => event('run_finished', { id, engine: 'pi', model: 'a', effort: 'high', status: 'completed', tokenBasis: 'run', tokens: 150, ...extra }, age);
  return { root, now, event, finish };
};

test('only exact finished runs receive outcomes; default hides ids', async t => {
  const { root, now, event, finish } = fixture(t);
  finish('work:project:do:run', {}, 40 * day);
  event('done_merged', { runId: 'work:project:do:run' });
  for (const [id, type] of [['back', 'done_sent_back'], ['no', 'done_declined'], ['quit', 'turn_abandoned']]) {
    finish(id);
    event(type, type === 'turn_abandoned' ? { id } : { runId: id });
  }
  finish('failure', { status: 'failed' });
  finish('idle');
  event('run_finished', { id: 'legacy', status: 'completed' });
  event('run_performance', { runId: 'legacy', model: 'not-a-binding' });
  event('run_performance', { runId: 'dispatch-only', model: 'not-a-binding' });
  event('done_merged', { runId: 'older' });
  event('done_merged', { project: 'project', item: 'adopted' });
  const report = modelsReport(root, { now });
  const a = report.rows.find(row => row.model === 'a');
  const unknown = report.rows.find(row => row.model === 'unknown');
  assert.deepEqual([a.landed, a.sent_back, a.declined, a.abandoned, a.failed, a.unused], [1, 1, 1, 1, 1, 1]);
  assert.equal(a.runs.length, 6);
  assert.equal(a.medianFresh, 150);
  assert.equal(a.rate, null);
  assert.deepEqual(unknown.runs, ['legacy']);
  assert.equal(unknown.unused, 1);
  assert.equal(report.uncredited.length, 2);
  assert.match(formatModelsReport(report), /too few to rate/);
  assert.doesNotMatch(formatModelsReport(report), /work:project:do:run|dispatch-only|not-a-binding/);
  assert.match(formatModelsReport(report, { explain: true }), /landed: work:project:do:run/);
  const printed = [];
  await main(['models', 'report', '--days', '30', '--explain', '--home', root], { write: chunk => printed.push(chunk) });
  assert.match(printed.join(''), /Models report, 30 days:.*local events only/);
  assert.match(printed.join(''), /landed: work:project:do:run/);
  assert.equal(modelsReport(root, { days: 999, now }).days, 180);
});

test('20 distinct decided runs unlock a rate and missing costs are not invented', t => {
  const { root, now, event, finish } = fixture(t);
  for (let i = 0; i < 20; i++) {
    const runId = `r${i}`;
    finish(runId, i === 0 ? { tokens: undefined } : {});
    event(i < 10 ? 'done_merged' : 'done_sent_back', { runId });
  }
  const [row] = modelsReport(root, { now }).rows;
  assert.equal(row.rate, 0.5);
  assert.equal(row.decided, 20);
  assert.equal(row.fresh.length, 9);
  assert.match(formatModelsReport(modelsReport(root, { now })), /50\.0%/);
});

test('history without named decisions is explicitly uncredited', t => {
  const { root, now, event, finish } = fixture(t);
  finish('work:legacy');
  event('done_merged', { project: 'project', item: 'item' });
  assert.match(formatModelsReport(modelsReport(root, { now })), /Nothing in this window names the run that produced it, so nothing is credited yet/);
});

test('finished receipts count a diagnosed provider limit but not a tool rate limit', t => {
  const { root } = fixture(t);
  for (const cause of ['usage_limit', 'unknown']) {
    recordRunFinished(root, { id: cause, kind: 'background', status: 'failed', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
      result: { routineFailure: { cause }, error: cause === 'unknown' ? 'Mail tool returned 429.' : 'Pi did not finish a response (error).' } });
  }
  assert.deepEqual(readEvents(root).map(row => row.limited), [true, undefined]);
});

test('finished receipts retain actual bindings and omit model-less ones', t => {
  const { root } = fixture(t);
  const run = { id: 'receipt', kind: 'background', harness: 'pi', model: 'pi/model', effort: 'high', status: 'completed', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() };
  recordRunFinished(root, run);
  recordRunFinished(root, { ...run, id: 'routed', harness: 'claude', result: { performance: { engine: 'claude', model: 'sonnet', effort: 'low' } } });
  recordRunFinished(root, { ...run, id: 'script', result: { noModel: true } });
  const rows = readEvents(root);
  const binding = ({ model, effort, engine }) => [model, effort, engine];
  assert.deepEqual(rows.map(binding), [['pi/model', 'high', 'pi'], ['sonnet', 'low', 'claude'], [undefined, undefined, undefined]]);
});
