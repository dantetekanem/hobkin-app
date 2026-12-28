import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeItem } from '../src/cli/work/controls.mjs';
import { updateItem } from '../src/cli/work/store.mjs';
import { setApproval } from '../src/cli/work/verification/catalog.mjs';
import { writeVerification } from '../src/cli/work/verification/evidence.mjs';
import { holdOf, holdsOf, whyItAsks, yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { writeYoloReports, yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { readReport } from '../src/cli/reports.mjs';
import { git } from './helpers/work-fixture.mjs';
import { finished, makeReady, NOW, scored, stateOf, survey, workspace } from './helpers/yolo-fixture.mjs';

const DIGEST = 'f'.repeat(64);
const onMain = (h, { head }) => git(h.checkouts.api, 'branch', '--contains', head, '--format=%(refname:short)').split('\n').includes('main');

const seedApproved = (root, slug, head, rows) => {
  for (const row of rows) {
    setApproval(root, slug, { id: row.id, engine: 'hegel', digest: row.digest ?? DIGEST }, true);
  }
  writeVerification(
    root,
    slug,
    head,
    rows.map(row => ({
      id: row.id,
      digest: row.digest ?? DIGEST,
      state: row.state,
      ...(row.state === 'violated' ? { trace: row.trace ?? ['restart'] } : {}),
      ...(row.durationMs != null ? { durationMs: row.durationMs } : {}),
    })),
  );
};

test('holdsOf blocks automatic merge ONLY for confirmed exact-head property violations', () => {
  const head = 'a'.repeat(40);
  const otherHead = 'b'.repeat(40);
  const base = 'c'.repeat(40);
  const asked = (properties, sha = head, reviewExtra = {}) => ({
    yolo: { on: true, rate: 8 },
    on: true,
    project: {},
    readiness: { ready: true, holds: [] },
    landable: true,
    row: { holds: 0 },
    unit: { kind: 'branch', sha, diffBase: base, paths: ['src/app.mjs'], size: { files: 1, additions: 5, deletions: 0 }, conflict: false, area: 'src' },
    item: { state: 'branch', kind: 'fix', review: { by: 'change-review', kind: 'bug-fix', head: sha, base, scores: scored(), ...reviewExtra } },
    properties,
    now: NOW,
  });

  // Confirmed violation for exact full SHA holds automatic merge (even with 10/10 scores & unexpired exception).
  const waivedDecision = {
    policyVersion: 1,
    candidate: { base, head },
    risk: 'safe',
    proof: 'demonstrated',
    eligibility: 'eligible',
    requirements: [],
    evidenceIds: [],
    blockingReasons: [],
    nextAction: null,
    exception: { by: 'leo', scope: 'all', reason: 'waive review', expiresAt: new Date(NOW + 3600000).toISOString() },
  };
  const held = holdOf(asked({ head, rows: [{ id: 'retry', state: 'violated', durationMs: 20 }] }, head, { decision: waivedDecision }));
  assert.deepEqual(held, { why: 'its property retry is violated at this commit', setting: null, raise: true });

  // Non-violated states never hold automatic merge.
  for (const state of ['pending', 'running', 'stalled', 'interrupted', 'unavailable', 'passed']) {
    assert.equal(whyItAsks(asked({ head, rows: [{ id: 'retry', state }] })), null, `state ${state} must not hold automatic merge`);
  }
  assert.equal(whyItAsks(asked({ head, rows: [] })), null);

  // Violation for a DIFFERENT head must not hold this head.
  assert.equal(whyItAsks(asked({ head: otherHead, rows: [{ id: 'retry', state: 'violated' }] })), null);

  // Non-full SHA never matches exact-head property evidence.
  const shortSha = head.slice(0, 12);
  assert.equal(
    [...holdsOf(asked({ head: shortSha, rows: [{ id: 'retry', state: 'violated' }] }, shortSha))].some(h => /property/.test(h.why)),
    false,
  );
});

test('yoloPass prevents automatic merge of exact-head confirmed violation while preserving explicit manual merge', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = finished(h, 'Fix retry');
  await survey(h);

  seedApproved(h.root, 'api', change.head, [{ id: 'retry', state: 'violated', trace: ['step1', 'boom'] }]);

  // YOLO status and report surface the confirmed violation and do not ask for a new LLM review.
  const status = yoloStatus(h.root, NOW);
  const row = status.projects[0].changes.find(c => c.item === change.id);
  assert.equal(row.why, 'its property retry is violated at this commit');
  assert.equal(row.reviewHead, undefined);
  const reports = writeYoloReports(h.root, { slug: 'api', now: NOW });
  assert.equal(reports.length, 1);
  assert.match(readReport(h.root, reports[0].id, ''), /its property retry is violated at this commit/);

  // YOLO automatic merge is held, and the change goes back to its agent, which can make the property hold.
  assert.deepEqual(await yoloPass(h.root, { now: NOW }), []);
  assert.equal(onMain(h, change), false);
  assert.equal(stateOf(h, change), 'open');
  updateItem(h.root, 'api', change.id, { state: 'branch', raiseAsked: null }, NOW);

  // Explicit/manual merge is completely preserved even with a confirmed property violation.
  const manual = await mergeItem(h.root, 'api', change.id, { route: 'chat', head: change.head, now: NOW });
  assert.ok(manual.target);
  assert.equal(stateOf(h, change), 'merged');
  assert.equal(onMain(h, change), true);
});

test('yoloPass proceeds when property evidence is pending, running, interrupted, unavailable, passed, unapproved, or for another commit', async t => {
  const h = workspace(t);
  makeReady(h);
  const pendingChange = finished(h, 'Fix pending');
  const otherHead = git(h.checkouts.api, 'rev-parse', 'main');
  await survey(h);

  // Seed non-violated approved rows on exact head AND a violated row on another commit (main) AND an unapproved violation on exact head.
  setApproval(h.root, 'api', { id: 'p-pending', engine: 'hegel', digest: DIGEST }, true);
  setApproval(h.root, 'api', { id: 'p-interrupted', engine: 'hegel', digest: DIGEST }, true);
  setApproval(h.root, 'api', { id: 'p-unavailable', engine: 'hegel', digest: DIGEST }, true);
  setApproval(h.root, 'api', { id: 'p-passed', engine: 'hegel', digest: DIGEST }, true);
  setApproval(h.root, 'api', { id: 'old-viol', engine: 'hegel', digest: DIGEST }, true);
  writeVerification(h.root, 'api', otherHead, [{ id: 'old-viol', digest: DIGEST, state: 'violated', trace: ['old'] }]);
  writeVerification(h.root, 'api', pendingChange.head, [
    { id: 'p-pending', digest: DIGEST, state: 'pending' },
    { id: 'p-interrupted', digest: DIGEST, state: 'interrupted' },
    { id: 'p-unavailable', digest: DIGEST, state: 'unavailable' },
    { id: 'p-passed', digest: DIGEST, state: 'passed', durationMs: 12 },
    { id: 'unapproved-viol', digest: 'e'.repeat(64), state: 'violated', trace: ['ignored'] },
  ]);

  const merged = await yoloPass(h.root, { now: NOW });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].head, pendingChange.head);
  assert.equal(stateOf(h, pendingChange), 'merged');
  assert.equal(onMain(h, pendingChange), true);
});

test('yoloPass supports injected readProperties seam and passes exact full git SHA', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = finished(h, 'Fix seam');
  await survey(h);

  const calls = [];
  const held = await yoloPass(h.root, {
    now: NOW,
    readProperties: (root, slug, head) => {
      calls.push({ root, slug, head });
      return [{ id: 'invariants', state: 'violated' }];
    },
  });
  assert.deepEqual(held, []);
  assert.deepEqual(calls, [{ root: h.root, slug: 'api', head: change.head }]);
  assert.equal(stateOf(h, change), 'open', 'its agent can make it hold');
  updateItem(h.root, 'api', change.id, { state: 'branch', raiseAsked: null }, NOW);

  // Stalled state via seam does NOT hold automatic merge.
  const allowed = await yoloPass(h.root, {
    now: NOW,
    readProperties: () => [{ id: 'invariants', state: 'stalled' }],
  });
  assert.equal(allowed.length, 1);
  assert.equal(stateOf(h, change), 'merged');
});
