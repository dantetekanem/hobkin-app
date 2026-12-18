import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mainFacts, modelFacts, modelsAt, readRuns, specsAt } from '../src/cli/work/proofs.mjs';
import {
  chooseProject, fileItem, fileManyItems, ownerView, paths, pendingCancels, readDiscovery, readItems, readLaunches, readTrust, recordDiscovery, recordLaunch, recordTokens, requestCancel,
  sessionIdOf, sessionUsage, setTrust, takeHanded, updateItem, updateManyItems, writeMode, writeOwnerView,
} from '../src/cli/work/store.mjs';
import { cardActionsToPost, recordCardAction } from '../src/cli/work/card-actions.mjs';
import { yesterdayLine } from '../src/cli/work/wins.mjs';
import { readWatch } from '../src/cli/work/watcher.mjs';
import { budgetFor, lastRunBySlug } from '../src/cli/work/budget.mjs';
import { forecastAndOutlook } from '../src/cli/work/forecast.mjs';
import { planWork } from '../src/cli/work/plan.mjs';
import { stackPlaces } from '../src/cli/work/stacks.mjs';
import { offerFor, trackRecords } from '../src/cli/work/patterns.mjs';
import { assertReview, keptReview } from '../src/cli/work/classified.mjs';
import { addGoal, changeGoal, goalRows } from '../src/cli/work/goals.mjs';
import { approvalGroups } from '../src/cli/work/groups.mjs';
import { scoreboard } from '../src/cli/work/scoreboard.mjs';
import { known, recordEvidence } from '../src/cli/work/evidence.mjs';
import { workMetrics } from '../src/cli/work/metrics.mjs';
import { checkChangeModels } from '../src/cli/work/proof-checks.mjs';

function tempDir(t, prefix = 'hobkin-s03-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function initGitRepo(dir) {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' },
  }).trim();
  git('init', '-b', 'main');
  return git;
}

test('s03-01: specsAt and modelsAt batch blob reads via git ls-tree -z and cat-file --batch with OID caching', async t => {
  const repo = tempDir(t, 'hobkin-s03-proofs-');
  const git = initGitRepo(repo);
  mkdirSync(join(repo, '_specs', 'tla', 'core'), { recursive: true });
  for (let i = 0; i < 12; i += 1) {
    const content = `---- MODULE Spec${i} ----\n\\* models: src/mod${i}.mjs\n\\* machine: Machine${i}\nVARIABLES x\n====\n`;
    writeFileSync(join(repo, '_specs', 'tla', 'core', `Spec${i}.tla`), content);
    if (i % 2 === 0) writeFileSync(join(repo, '_specs', 'tla', 'core', `Spec${i}.cfg`), 'INIT Init\nNEXT Next\n');
  }
  git('add', '.');
  git('commit', '-m', 'Add specs');
  const head = git('rev-parse', 'HEAD');

  const specs = await specsAt(repo, head);
  assert.equal(specs.length, 12);
  const s0 = specs.find(s => s.spec === '_specs/tla/core/Spec0.tla');
  const s1 = specs.find(s => s.spec === '_specs/tla/core/Spec1.tla');
  assert.equal(s0.module, 'Spec0');
  assert.deepEqual(s0.machines, ['Machine0']);
  assert.deepEqual(s0.models, ['src/mod0.mjs']);
  assert.equal(typeof s0.cfgHash, 'string');
  assert.equal(s1.cfgHash, undefined);

  const matched = await modelsAt(repo, head, ['src/mod0.mjs', '_specs/tla/core/Spec3.tla']);
  assert.equal(matched.length, 2);
  assert.deepEqual(matched.find(m => m.spec.endsWith('Spec0.tla')).covers, ['src/mod0.mjs']);
  assert.equal(matched.find(m => m.spec.endsWith('Spec0.tla')).changed, false);
  assert.equal(matched.find(m => m.spec.endsWith('Spec3.tla')).changed, true);

  // Repeat call hits OID cache with identical output.
  const specsAgain = await specsAt(repo, head);
  assert.deepEqual(specsAgain, specs);
});

test('s03-04: readRuns caches frozen snapshots across unchanged ticks and indexes mainFacts/modelFacts in O(1)', t => {
  const root = tempDir(t);
  const proofs = join(root, 'proofs');
  mkdirSync(proofs, { recursive: true });
  for (let i = 0; i < 40; i += 1) {
    const id = `20261101-0000${String(i).padStart(2, '0')}-run${i}`;
    mkdirSync(join(proofs, id), { recursive: true });
    writeFileSync(join(proofs, id, 'result.json'), JSON.stringify({
      id,
      project: 'app',
      spec: `_specs/tla/S${i}.tla`,
      specHash: `hash-${i}`,
      head: 'a'.repeat(40),
      outcome: 'holds',
      finished: `2026-11-01T00:${String(i).padStart(2, '0')}:00.000Z`,
      actions: [{ name: 'Step', count: 1 }],
      rules: [{ kind: 'invariant', status: 'holds' }],
      stats: { distinct: 5, generated: 6, queue: 0 },
    }));
  }
  // Unfinished run without result.json must not throw ENOENT on statSync.
  mkdirSync(join(proofs, '20261101-999999-unfinished'), { recursive: true });

  const first = readRuns(root);
  assert.equal(first.length, 40);
  assert.equal(Object.isFrozen(first), true);
  const second = readRuns(root);
  assert.equal(second, first, 'unchanged proofs folder should return the exact cached frozen snapshot');

  const specs = Array.from({ length: 40 }, (_, i) => ({ spec: `_specs/tla/S${i}.tla`, sha256: `hash-${i}` }));
  const facts = mainFacts(first, { slug: 'app', specs });
  assert.equal(facts.length, 40);
  assert.ok(facts.every(f => f.state === 'holds'));
  const mFacts = modelFacts(first, { slug: 'app', head: 'a'.repeat(40), specs });
  assert.equal(mFacts.length, 40);
  assert.ok(mFacts.every(f => f.state === 'holds'));

  // Non-frozen custom array falls back cleanly to linear scan.
  const mutable = [...first];
  assert.deepEqual(mainFacts(mutable, { slug: 'app', specs }), facts);
});

test('s03-05, s03-06, s03-22: cached work readers, bounded sessionIdOf, and batch item writes without post-append re-reads', t => {
  const root = tempDir(t);
  mkdirSync(join(root, 'work'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'runtime'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'runtime.lock'), '1');
  writeOwnerView(root, { running: [] });
  writeFileSync(join(root, 'work', 'watch.json'), JSON.stringify({ at: '2026-11-01T00:00:00Z', folder: '/tmp', seen: {} }));
  recordCardAction(root, { line: 'Merged x' }, 1000);
  recordDiscovery(root, { startedAt: '2026-11-01T00:00:00Z', folder: '/tmp', status: 'finished' });
  requestCancel(root, 'run-1', 1000);
  setTrust(root, 'app/fix/core', true, 1000);
  const projectDir = tempDir(t, 'hobkin-s03-proj-');
  chooseProject(root, projectDir, 'important', 1000);
  const slug = paths(root, projectDir.split('/').at(-1).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')).slug
    ?? projectDir.split('/').at(-1).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  recordLaunch(root, slug, { item: 'it1', stage: 'merged', sha: 'a'.repeat(40), mergedAt: '2026-11-01T00:00:00Z' }, 1000);

  // Warm caches.
  assert.equal(takeHanded(root).length, 0);
  assert.equal(ownerView(root).owner, true);
  assert.equal(readWatch(root).folder, '/tmp');
  assert.equal(cardActionsToPost(root).length, 1);
  assert.equal(yesterdayLine(root, Date.parse('2026-11-01T12:00:00Z')), null);
  // First call writes runtime/wins-told.json; second warms its readKeptJson cache.
  assert.equal(yesterdayLine(root, Date.parse('2026-11-01T12:00:00Z')), null);
  assert.equal(readDiscovery(root).status, 'finished');
  assert.equal(pendingCancels(root).length, 1);
  assert.equal(readLaunches(root, slug).length, 1);
  assert.equal(readTrust(root).length, 1);

  // s03-05: 0 JSON.parse calls on repeated unchanged ticks.
  const origParse = JSON.parse;
  let parses = 0;
  JSON.parse = (...args) => { parses += 1; return origParse(...args); };
  try {
    for (let i = 0; i < 10; i += 1) {
      assert.equal(takeHanded(root).length, 0);
      assert.equal(ownerView(root).owner, true);
      assert.equal(readWatch(root).folder, '/tmp');
      assert.equal(cardActionsToPost(root).length, 1);
      assert.equal(yesterdayLine(root, Date.parse('2026-11-01T12:00:00Z')), null);
  // First call writes runtime/wins-told.json; second warms its readKeptJson cache.
  assert.equal(yesterdayLine(root, Date.parse('2026-11-01T12:00:00Z')), null);
      assert.equal(readDiscovery(root).status, 'finished');
      assert.equal(pendingCancels(root).length, 1);
      assert.equal(readLaunches(root, slug).length, 1);
      assert.equal(readTrust(root).length, 1);
    }
  } finally {
    JSON.parse = origParse;
  }
  assert.equal(parses, 0, 'cached work readers should perform zero JSON.parse calls when unchanged');

  // s03-06: sessionIdOf matches sessionUsage().sessionId on a multi-MB session log without reading the full file.
  const bigSession = join(root, 'big-session.jsonl');
  const padding = `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: 'x'.repeat(2000) } })}\n`;
  writeFileSync(bigSession, `not-json\n${JSON.stringify({ id: 'sess-xyz', type: 'session' })}\n${padding.repeat(600)}`);
  assert.equal(sessionIdOf(bigSession), sessionUsage(bigSession).sessionId);
  assert.equal(sessionIdOf(bigSession), 'sess-xyz');
  assert.equal(sessionIdOf(join(root, 'missing.jsonl')), null);

  // s03-22: bulk fileManyItems + updateManyItems avoid post-append re-reads.
  const origReadFileSync = fs.readFileSync;
  let itemsReads = 0;
  fs.readFileSync = (p, ...rest) => {
    if (String(p).endsWith('items.jsonl')) itemsReads += 1;
    return origReadFileSync(p, ...rest);
  };
  try {
    const batch = Array.from({ length: 10 }, (_, i) => ({
      key: `k:${i}`, kind: 'fix', title: `Fix ${i}`, brief: `Brief ${i}`,
    }));
    const filed = fileManyItems(root, slug, batch, 2000);
    assert.equal(filed.length, 10);
    assert.equal(itemsReads, 0, 'items.jsonl did not exist yet so fileManyItems reads 0 times');
    const updated = updateManyItems(root, slug, filed.map(it => ({ id: it.id, change: { state: 'dropped' } })), 3000);
    assert.equal(updated.length, 10);
    assert.ok(updated.every(it => it.state === 'dropped'));
    assert.equal(itemsReads, 1, 'updateManyItems reads items.jsonl once and does not re-read after append');
    const one = fileItem(root, slug, { key: 'k:single', kind: 'chore', title: 'One', brief: 'Single' }, 4000);
    assert.equal(one.state, 'open');
    const upOne = updateItem(root, slug, one.id, { state: 'done', unused: undefined }, 5000);
    assert.equal(upOne.state, 'done');
    assert.equal('unused' in upOne, false);
  } finally {
    fs.readFileSync = origReadFileSync;
  }
  assert.equal(readItems(root, slug).length, 11);
});

test('s03-07 & s03-08: budgetFor caches token summaries and forecastAndOutlook runs one unified simulation', t => {
  const root = tempDir(t);
  mkdirSync(join(root, 'work'), { recursive: true, mode: 0o700 });
  const now = new Date(2026, 10, 1, 9, 0, 0).getTime(); // 09:00 local -> midnight > end (17:00 < 24:00)
  for (let i = 0; i < 50; i += 1) {
    recordTokens(root, { slug: `p${i % 5}`, lane: 'do', kind: 'do', item: `i${i}`, level: 'important', tokens: 10000, cached: 5000, startedAt: new Date(now - (i + 2) * 3600000).toISOString() }, now - (i + 1) * 3600000);
  }
  const mode = writeMode(root, { enabled: true });

  // Warm summary WeakMap.
  const b1 = budgetFor(root, mode, now, []);
  assert.ok(b1.ran.size === 50);
  assert.equal(lastRunBySlug(root).size, 5);

  const origDateParse = Date.parse;
  let dateParses = 0;
  Date.parse = (...args) => { dateParses += 1; return origDateParse(...args); };
  try {
    const b2 = budgetFor(root, mode, now, []);
    assert.equal(b2.used, b1.used);
    assert.equal(b2.ran.size, 50);
    assert.equal(lastRunBySlug(root).size, 5);
  } finally {
    Date.parse = origDateParse;
  }
  assert.equal(dateParses, 0, 'cached token summaries should perform 0 Date.parse calls on repeat ticks');

  const plan = planWork(root, { mode, now, running: [] });
  const morning = forecastAndOutlook(root, plan, { now, running: [] });
  assert.equal(morning.forecast.hours, 8);
  assert.equal(typeof morning.outlook.moreToday, 'number');

  const eveningNow = new Date(2026, 10, 1, 20, 0, 0).getTime(); // 20:00 local -> midnight <= end
  const eveningPlan = planWork(root, { mode, now: eveningNow, running: [] });
  const evening = forecastAndOutlook(root, eveningPlan, { now: eveningNow, running: [] });
  assert.equal(evening.forecast.hours, 8);
});

test('s03-09, s03-20, s03-27, s03-28, s03-29, s03-23: indexed stacks, travelling pattern cache, review normalization, goals, groups, scoreboard', t => {
  // s03-09: stacks
  const items = [
    { id: 'a1', state: 'branch', kind: 'fix', branch: 'hobkin/a', stack: 'Base stack' },
    { id: 'b1', state: 'branch', kind: 'fix', branch: 'hobkin/b' },
    { id: 'c1', state: 'branch', kind: 'fix', branch: 'hobkin/c' },
  ];
  const units = [
    { branch: 'hobkin/a', sha: '1'.repeat(40), heldBy: ['hobkin/b', 'hobkin/c'] },
    { branch: 'hobkin/b', sha: '2'.repeat(40), heldBy: ['hobkin/c'] },
    { branch: 'hobkin/c', sha: '3'.repeat(40), heldBy: [] },
  ];
  const places = stackPlaces(items, units);
  assert.deepEqual(places.get('hobkin/a'), { id: 'a1', layer: 1, of: 3, name: 'Base stack', below: null, base: null });
  assert.deepEqual(places.get('hobkin/b'), { id: 'a1', layer: 2, of: 3, name: 'Base stack', below: 'a1', base: '1'.repeat(40) });
  assert.deepEqual(places.get('hobkin/c'), { id: 'a1', layer: 3, of: 3, name: 'Base stack', below: 'b1', base: '2'.repeat(40) });

  // s03-20: travelling pattern cache iterates records.values() once across 20 branches.
  const now = Date.parse('2026-11-10T00:00:00Z');
  const records = trackRecords([
    {
      slug: 'other-proj',
      items: [{ id: 'm1', kind: 'chore', landed: { at: '2026-11-01T00:00:00Z', area: 'docs' } }],
      launches: [{ item: 'm1', stage: 'closed', outcome: 'held', closesAt: '2026-11-03T00:00:00Z' }],
    },
  ], [], now);
  let valuesCalls = 0;
  const origValues = records.values.bind(records);
  records.values = () => { valuesCalls += 1; return origValues(); };
  let checkedPrecedents = 0;
  for (let i = 0; i < 20; i += 1) {
    const offer = offerFor({
      slug: `proj-${i}`,
      item: { id: `it-${i}`, kind: 'chore', proof: 'ok', quality: { head: 'a'.repeat(40), rating: 'A' } },
      unit: { area: 'docs', sha: 'a'.repeat(40), onlyDocs: true, conflict: false, size: { additions: 5, deletions: 1 }, paths: ['README.md'] },
      gap: 'land',
      records,
      beneath: [],
    });
    if (!offer.spot) {
      assert.equal(offer.precedent?.slug, 'other-proj');
      checkedPrecedents += 1;
    }
  }
  assert.ok(checkedPrecedents >= 15);
  assert.equal(valuesCalls, 1, 'travelling precedent index should scan records.values() once per trackRecords Map');

  // s03-27: classified.mjs single-pass normalizeReview.
  const validRev = {
    kind: 'bug-fix',
    head: 'a'.repeat(40),
    scores: {
      coverage: { score: 9, evidence: 'All checks pass', facts: ['fact 1'] },
      proof: { score: 8, evidence: 'Model checked' },
      safety: { score: 9, evidence: 'Validated inputs' },
      visibility: { score: 9, evidence: 'Clear metrics' },
      rollback: { score: 8, evidence: 'Clean revert' },
    },
  };
  assert.doesNotThrow(() => assertReview(validRev));
  const kept = keptReview(validRev);
  assert.equal(kept.scores.coverage.facts[0], 'fact 1');
  assert.throws(() => keptReview({ ...validRev, rate: 9 }), /sends no rate/i);

  // s03-28: goalRows single-pass aggregation + dropWaitingTasks batch update.
  const root = tempDir(t);
  const projDir = tempDir(t, 'hobkin-s03-goals-');
  const proj = chooseProject(root, projDir, 'important', 1000);
  const g1 = addGoal(root, proj.slug, 'Ship v1', 1000);
  fileManyItems(root, proj.slug, [
    { key: 'g:1', kind: 'feature', title: 'T1', brief: 'B1', goal: g1.id },
    { key: 'g:2', kind: 'feature', title: 'T2', brief: 'B2', goal: g1.id },
  ], 1000);
  const rows = goalRows(root, proj.slug);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].tasks, { total: 2, finished: 0, working: 0 });
  const removed = changeGoal(root, proj.slug, g1.id, 'removed', 2000);
  assert.deepEqual(removed.dropped, ['T1', 'T2']);

  // s03-29: approvalGroups single-pass grouping.
  const groups = approvalGroups([
    { slug: 'b', conflict: false, head: 'a'.repeat(40), proved: true, behind: 0 },
    { slug: 'a', conflict: false, head: 'b'.repeat(40), proved: true, behind: 2 },
    { slug: 'b', conflict: false, head: 'c'.repeat(40), proved: true, behind: 0 },
    { slug: 'a', conflict: true, head: 'd'.repeat(40), proved: true, behind: 0 },
  ]);
  assert.deepEqual(groups.map(g => [g.name, g.rows.length]), [['merge', 2], ['refresh', 1], ['needs', 1]]);

  // s03-23: scoreboard single-pass counts.
  const board = scoreboard([
    { type: 'decision_filed', source: 'work' },
    { type: 'decision_answered', source: 'work' },
    { type: 'run_finished', id: 'r1', next: true },
    { type: 'run_finished', id: 'r2', triage: 'nothing' },
    { type: 'report_read', id: 'r1' },
    { type: 'question_ended', how: 'answered', ms: 1200 },
    { type: 'launch_closed', outcome: 'held' },
  ], []);
  assert.equal(board.brought.decisions, 1);
  assert.equal(board.acted.opened, 1);
  assert.equal(board.answers.under3s, 1);
  assert.equal(board.settled.nothingNew, 1);
  assert.equal(board.settled.watchesClosed, 1);
});

test('s03-10, s03-13, s03-21: evidence.jsonl cache, proof-checks running early exit, and metrics proof summary cache', async t => {
  const root = tempDir(t);
  mkdirSync(join(root, 'work'), { recursive: true, mode: 0o700 });
  writeMode(root, { enabled: true });

  // s03-10: evidence.jsonl cached via readVersioned.
  const tree = 'b'.repeat(40);
  recordEvidence(root, 'app', { check: 'test:a', tree, outcome: 'passed', source: 'ci' }, 1000);
  assert.equal(known(root, 'app', { tree, check: 'test:a' }).outcome, 'passed');
  const origOpenSync = fs.openSync;
  let evidenceOpens = 0;
  fs.openSync = (p, ...rest) => {
    if (String(p).endsWith('evidence.jsonl')) evidenceOpens += 1;
    return origOpenSync(p, ...rest);
  };
  try {
    for (let i = 0; i < 10; i += 1) {
      assert.equal(known(root, 'app', { tree, check: 'test:a' }).outcome, 'passed');
    }
  } finally {
    fs.openSync = origOpenSync;
  }
  assert.equal(evidenceOpens, 0, 'cached evidence.jsonl should not re-open on unchanged ticks');

  // s03-13: checkChangeModels returns null immediately when a check PID is running, without scanning proofs/.
  const now = Date.parse('2026-11-01T12:00:00Z');
  writeFileSync(join(root, 'work', 'proof-checks.jsonl'), `${JSON.stringify({
    at: new Date(now - 1000).toISOString(), slug: 'app', item: 'x', spec: '_specs/tla/A.tla', head: 'a'.repeat(40), pid: process.pid,
  })}\n`);
  const origReaddirSync = fs.readdirSync;
  let proofsDirReads = 0;
  fs.readdirSync = (p, ...rest) => {
    if (String(p).endsWith('proofs')) proofsDirReads += 1;
    return origReaddirSync(p, ...rest);
  };
  try {
    const started = await checkChangeModels(root, { now, survey: { app: { open: [] } } });
    assert.equal(started, null);
  } finally {
    fs.readdirSync = origReaddirSync;
  }
  assert.equal(proofsDirReads, 0, 'checkChangeModels should exit before scanning proofs/ when a check is already running');

  // s03-21: workMetrics caches stripped proof result summaries across repeated calls.
  const runId = '20261101-100000-model-ab12';
  const runDir = join(root, 'proofs', runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'result.json'), JSON.stringify({
    id: runId, project: 'app', outcome: 'holds', finished: '2026-11-01T10:05:00.000Z', graph: 'huge'.repeat(1000),
  }));
  const m1 = workMetrics(root, { days: 7, now });
  assert.equal(m1.all.days.reduce((sum, day) => sum + day.proofsHold, 0), 1);
  const origReadFile = fs.readFileSync;
  let resultReads = 0;
  fs.readFileSync = (p, ...rest) => {
    if (String(p).endsWith('result.json')) resultReads += 1;
    return origReadFile(p, ...rest);
  };
  try {
    const m2 = workMetrics(root, { days: 7, now });
    assert.equal(m2.all.days.reduce((sum, day) => sum + day.proofsHold, 0), 1);
  } finally {
    fs.readFileSync = origReadFile;
  }
  assert.equal(resultReads, 0, 'workMetrics should not re-read unchanged proof result.json files');
});
