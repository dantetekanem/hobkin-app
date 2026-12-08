import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkDirector } from '../src/cli/work/director.mjs';
import { applyExactControl, inspectExactControl } from '../src/cli/work/exact-control.mjs';
import { chooseProject, fileItem, paths, readMode, requestAllowance, writeMode, writeState, pendingCancels } from '../src/cli/work/store.mjs';
import { planWork } from '../src/cli/work/plan.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'work-control-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const clock = Date.now();
  writeMode(root, { enabled: true, autoPick: false, lastDiscoveryAt: new Date(clock).toISOString() });
  chooseProject(root, '/disposable/api', 'important', clock);
  mkdirSync(paths(root, 'api').directory, { recursive: true });
  writeFileSync(paths(root, 'api').project, '# Disposable');
  const at = new Date(clock).toISOString();
  writeState(root, 'api', { lastLensAt: at, lastIdeasAt: at, lastSignalsAt: at, lastMachinesAt: at });
  const key = `item:api:${fileItem(root, 'api', { key: 'fix', kind: 'fix', title: 'Fix fixture', brief: 'A fixture only.', impact: 'high', effort: 'small' }, clock).id}`;
  const running = [];
  // Same admission and plan as the production director, with only the final start sink injected.
  const director = Object.assign(Object.create(WorkDirector.prototype), {
    root, now: () => clock, planWork, runtime: {}, proofItems: new Set(), running: () => running,
    outlook: () => ({ running, checks: 0, lastStartAt: clock }),
    startDo(project, item, cost) { running.push({ id: 'work:fixture:1', planKey: cost.planKey, slug: project.slug, item: item.id }); },
  });
  return { root, key, director, running };
}
const guard = () => {};

test('Run next only files the exact pick; Start now admits a single exact ID using the real plan', t => {
  const { root, key, director, running } = fixture(t);
  const pick = { action: 'run-next', row: key };
  assert.ok(inspectExactControl(root, director, pick));
  assert.equal(inspectExactControl(root, director, { ...pick, row: key.slice(0, -1) }), null);
  assert.deepEqual(applyExactControl(root, director, pick, guard), { status: 'queued' });
  assert.deepEqual(readMode(root).queueNext, [key]);
  assert.deepEqual(running, []);
  const started = applyExactControl(root, director, { action: 'start-now', row: key }, guard);
  assert.deepEqual(started, { status: 'started', startedId: 'work:fixture:1' });
  assert.equal(running.length, 1);
  assert.deepEqual(readMode(root).queueNow, []);
  assert.deepEqual(readMode(root).queueNext, []);
});

test('held Start now neither starts a successor nor leaves a deferred now mark', t => {
  const { root, key, director, running } = fixture(t);
  writeMode(root, { pausedAt: new Date().toISOString() });
  assert.equal(applyExactControl(root, director, { action: 'start-now', row: key }, guard).status, 'held');
  assert.deepEqual(readMode(root).queueNow, []);
  assert.deepEqual(running, []);
});

test('allowance and cancellation are exact, one current request or run only', t => {
  const { root, director, running } = fixture(t);
  const asked = requestAllowance(root, { proposed: 30, used: 10, limit: 15 }).allowanceRequest;
  const answer = { action: 'allow', requestAt: asked.at, accept: true };
  assert.ok(inspectExactControl(root, director, answer));
  applyExactControl(root, director, answer, guard);
  assert.equal(readMode(root).raisedTo, 30);
  assert.equal(inspectExactControl(root, director, answer), null);
  running.push({ id: 'work:fixture:allowed' }, { id: 'work:fixture:successor' });
  assert.equal(inspectExactControl(root, director, { action: 'cancel', run: 'work:fixture' }), null);
  const cancel = { action: 'cancel', run: 'work:fixture:allowed' };
  assert.ok(inspectExactControl(root, director, cancel));
  applyExactControl(root, director, cancel, guard);
  assert.deepEqual(pendingCancels(root), [{ run: cancel.run, decline: false }]);
  assert.equal(inspectExactControl(root, director, cancel), null);
});
