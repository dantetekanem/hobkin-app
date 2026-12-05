import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryOutAnswer } from '../src/cli/answer.mjs';
import { initialize } from '../src/cli/config.mjs';
import { answerDecision, fileActionItem, openDecisions, recordedDecision } from '../src/cli/decisions.mjs';
import { RISK_NOTE, fixRisk, riskStays, whyProjectWaits } from '../src/cli/work/controls.mjs';
import { chooseProject, fileItem, readItems, readMode, readProject, setProjectPaused, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { offerRiskChecks, riskComparison } from '../src/cli/work/risk-check.mjs';
import { branched, git, repository } from './helpers/work-fixture.mjs';

const NOW = Date.parse('2026-11-21T12:00:00Z');
const FINDINGS = '1 part can break.\n\n1. `total` rounds 2.675 down to 2.67.';

function workspace(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-risk-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', NOW);
  writeMode(root, { enabled: true });
  return { root, checkout };
}

function finished(h, branch, change = {}) {
  branched(h.checkout, branch);
  const { id } = fileItem(h.root, 'api', { key: branch, kind: 'fix', title: `Fix ${branch}`, brief: 'Round the total.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'branch', branch, ...change }, NOW);
  return { id, head: git(h.checkout, 'rev-parse', branch) };
}

const read = (h, id) => readItems(h.root, 'api').find(item => item.id === id);

test("hobkin's review sends an agent back to its own risky change with the findings, in hobkin's words and first in the queue", async t => {
  const h = workspace(t);
  const { id, head } = finished(h, 'hobkin/4c9e21-round');

  const answer = await fixRisk(h.root, 'api', id, { head, findings: FINDINGS }, NOW);

  const item = read(h, id);
  assert.equal(item.state, 'open', 'it goes round again from its branch');
  assert.equal(item.branch, 'hobkin/4c9e21-round');
  assert.ok(item.workNote.startsWith(RISK_NOTE), 'the note opens with the words work mode reads as hobkin\'s own');
  assert.match(item.workNote, new RegExp(`at ${head.slice(0, 7)}\\b`));
  assert.match(item.workNote, /not the user's words/);
  assert.match(item.workNote, /a test that fails/);
  assert.match(item.workNote, /`left`/);
  assert.ok(item.workNote.endsWith(FINDINGS));
  assert.deepEqual(readMode(h.root).queueNext, [`item:api:${id}`], 'it goes ahead of new work, as a note does');
  // The user said nothing: nothing counts against its pattern, and nothing is told as their doing.
  assert.equal(item.pushbacks, undefined);
  assert.equal(answer.told, undefined);
  assert.equal(answer.handOff, undefined);
  assert.match(answer.message, /An agent goes back to "Fix hobkin\/4c9e21-round" on api next, to make it safe to deploy\./);
});

test('no agent goes back to a branch that moved since its review, one an agent is already going back to, or one that is not finished', async t => {
  const h = workspace(t);
  const moved = finished(h, 'hobkin/moved');
  git(h.checkout, 'switch', '-q', 'hobkin/moved');
  git(h.checkout, 'commit', '-q', '--allow-empty', '-m', 'later');
  git(h.checkout, 'switch', '-q', 'main');
  await assert.rejects(fixRisk(h.root, 'api', moved.id, { head: moved.head, findings: FINDINGS }, NOW), /moved since the review of/);

  const noted = finished(h, 'hobkin/noted', { workNote: 'Rename the flag.' });
  await assert.rejects(fixRisk(h.root, 'api', noted.id, { head: noted.head, findings: FINDINGS }, NOW), /An agent is already going back/);
  assert.equal(read(h, noted.id).workNote, 'Rename the flag.', 'the user\'s own note stays');

  const merged = finished(h, 'hobkin/merged', { state: 'merged' });
  await assert.rejects(fixRisk(h.root, 'api', merged.id, { head: merged.head, findings: FINDINGS }, NOW), /is merged, so there is no finished branch to fix/);
  assert.deepEqual(readMode(h.root).queueNext, []);
});

test('with work mode off or paused, everywhere or on the project, nothing is sent and nothing goes to the main agent', async t => {
  const h = workspace(t);
  const { id, head } = finished(h, 'hobkin/held');
  const project = () => readProject(h.root, 'api');

  assert.equal(whyProjectWaits(h.root, project(), NOW), null);
  setProjectPaused(h.root, 'api', true);
  assert.equal(whyProjectWaits(h.root, project(), NOW), 'api is paused');
  await assert.rejects(fixRisk(h.root, 'api', id, { head, findings: FINDINGS }, NOW), /Nothing starts while api is paused/);
  setProjectPaused(h.root, 'api', false);
  writeMode(h.root, { pausedAt: new Date(NOW).toISOString() });
  assert.equal(whyProjectWaits(h.root, project(), NOW), 'work mode is paused');
  writeMode(h.root, { enabled: false, pausedAt: null });
  assert.equal(whyProjectWaits(h.root, project(), NOW), 'work mode is off');
  await assert.rejects(fixRisk(h.root, 'api', id, { head, findings: FINDINGS }, NOW), /Nothing starts while work mode is off/);

  const item = read(h, id);
  assert.equal(item.state, 'branch');
  assert.equal(item.workNote, undefined);
  assert.equal(item.withMainAgent, undefined, 'no session is handed it');
  assert.deepEqual(readMode(h.root).queueNext, []);
});

test('a change still risky after its rounds is the user\'s: one Action Item for it, with what remains, the same one when asked again', async t => {
  const h = workspace(t);
  const { id, head } = finished(h, 'hobkin/still');

  const first = await riskStays(h.root, 'api', id, { head, rounds: 2, why: 'rounds', findings: FINDINGS }, NOW);
  const again = await riskStays(h.root, 'api', id, { head, rounds: 2, why: 'rounds', findings: FINDINGS }, NOW + 1000);

  const items = openDecisions(h.root).filter(({ key }) => key === `risk:api:${id}`);
  assert.equal(items.length, 1);
  const [filed] = items;
  assert.equal(first.action, filed.id);
  assert.equal(again.action, filed.id, 'asked again, it is the one still open');
  assert.equal(filed.tldr, 'Still risky to deploy: Fix hobkin/still');
  assert.deepEqual(filed.workContext, { project: 'api', branch: 'hobkin/still' });
  assert.equal(filed.at, new Date(NOW).toISOString());
  assert.match(filed.question, /still finds "Fix hobkin\/still" on api risky to deploy at [0-9a-f]{7}, after 2 rounds of fixes\./);
  assert.match(filed.question, /What remains: 1 part can break\./);
  assert.deepEqual(filed.answerTo, { kind: 'action', risk: { slug: 'api', item: id, head } });
  assert.deepEqual(filed.choices.map(({ value }) => value), ['done', 'hobkin', 'drop']);
  assert.equal(read(h, id).state, 'branch', 'the change stays where it is');

  const { id: other, head: otherHead } = finished(h, 'hobkin/unchanged');
  await riskStays(h.root, 'api', other, { head: otherHead, rounds: 1, why: 'unchanged', findings: FINDINGS }, NOW);
  const unchanged = openDecisions(h.root).find(({ key }) => key === `risk:api:${other}`);
  assert.match(unchanged.question, /its agent went back to it and left it as it was\./);
});

test('a late risk callback cannot retry or refile findings after integration; the survey retires only the obsolete open card', async t => {
  const h = workspace(t);
  const landed = finished(h, 'hobkin/landed');
  const other = finished(h, 'hobkin/other');
  const ask = async ({ id, head }) => riskStays(h.root, 'api', id, { head, rounds: 2, findings: FINDINGS }, NOW);
  const { action } = await ask(landed);
  const { action: keep } = await ask(other);
  const { id: sameIdElsewhere } = fileActionItem(h.root, {
    key: `risk:web:${landed.id}`, title: 'Unrelated review',
    answerTo: { kind: 'action', risk: { slug: 'web', item: landed.id, head: landed.head } },
  }, NOW);
  git(h.checkout, 'update-ref', 'refs/remotes/origin/main', landed.head);
  const before = read(h, landed.id);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(ask(landed), /pending comparison/);
    await assert.rejects(fixRisk(h.root, 'api', landed.id, { head: landed.head, findings: FINDINGS }, NOW), /pending comparison/);
    await offerRiskChecks(h.root, 'api', h.checkout, { open: [], readAt: {} }, NOW);
  }
  assert.deepEqual(read(h, landed.id), before);
  assert.deepEqual(readMode(h.root).queueNext, []);
  assert.deepEqual(openDecisions(h.root).map(({ id }) => id), [keep, sameIdElsewhere]);
  assert.ok(recordedDecision(h.root, action).retiredAt);
  assert.equal(recordedDecision(h.root, action).answer, undefined);
  answerDecision(h.root, keep, 'typed', NOW, { typed: 'Investigate the risk separately' });
  const answered = recordedDecision(h.root, keep);
  git(h.checkout, 'update-ref', 'refs/remotes/origin/main', other.head);
  await assert.rejects(ask(other), /pending comparison/);
  await offerRiskChecks(h.root, 'api', h.checkout, { open: [], readAt: {} }, NOW);
  assert.deepEqual(recordedDecision(h.root, keep), answered);
});

test('an outdated survey cannot keep or recreate a walkthrough offer after integration', async t => {
  const h = workspace(t);
  const branch = 'hobkin/walkthrough';
  const { head } = finished(h, branch);
  const diffBase = git(h.checkout, 'rev-parse', 'main');
  const snapshot = { open: [{ kind: 'branch', branch, sha: head, diffBase, safety: { grade: 'risky' } }] };
  const process = () => offerRiskChecks(h.root, 'api', h.checkout, snapshot, NOW);
  await process();
  const [offer] = openDecisions(h.root);
  assert.equal(offer.answerTo.check.commit, head);

  git(h.checkout, 'update-ref', 'refs/remotes/origin/main', head);
  await process();
  await process();
  assert.deepEqual(openDecisions(h.root), []);
  assert.ok(recordedDecision(h.root, offer.id).retiredAt);
  assert.equal(recordedDecision(h.root, offer.id).answer, undefined);
});

test('unknown ancestry cannot send a retry, refile, dispatch or retire an existing offer', async t => {
  const h = workspace(t);
  const { id, head } = finished(h, 'hobkin/unknown');
  const review = { head, rounds: 2, findings: FINDINGS };
  const { action } = await riskStays(h.root, 'api', id, review, NOW);
  git(h.checkout, 'branch', '-m', 'unrecognized-default');
  await assert.rejects(riskStays(h.root, 'api', id, review, NOW), /pending comparison/);
  await assert.rejects(fixRisk(h.root, 'api', id, review, NOW), /pending comparison/);
  await assert.rejects(carryOutAnswer(h.root, action, { typed: 'Use the findings' }), /Nothing was sent/);
  await offerRiskChecks(h.root, 'api', h.checkout, { open: [] }, NOW);
  assert.deepEqual(openDecisions(h.root).map(card => card.id), [action]);
});

test('published risk follows its open PR, even if a local branch of the same name has landed', async () => {
  const pr = 'https://github.com/acme/shop/pull/7';
  const head = 'b'.repeat(40);
  const read = details => riskComparison('.', { pr }, async () => JSON.stringify({ url: pr, state: 'OPEN', headRefOid: head, ...details }));
  assert.deepEqual(await read({ changedFiles: 3 }), { head, status: 'pending' });
  assert.equal((await read({ changedFiles: 0 })).status, 'empty');
  assert.equal((await read({ state: 'MERGED' })).status, 'closed');
  assert.equal((await read({})).status, 'unknown');
});

test('a stale risk card click before sync never reaches Chat, and a new head gets its own decision', async t => {
  const h = workspace(t);
  const branch = 'hobkin/late-click';
  const { id, head } = finished(h, branch);
  const ask = head => riskStays(h.root, 'api', id, { head, rounds: 2, findings: FINDINGS }, NOW);
  const { action } = await ask(head);
  git(h.checkout, 'update-ref', 'refs/remotes/origin/main', head);
  await assert.rejects(carryOutAnswer(h.root, action, { value: 'hobkin', deliverMain: () => assert.fail('obsolete risk dispatched') }), /Nothing was sent/);
  assert.equal(recordedDecision(h.root, action).answer, undefined);
  git(h.checkout, 'switch', '-q', branch);
  git(h.checkout, 'revert', '--no-edit', head);
  const next = git(h.checkout, 'rev-parse', branch);
  const { action: fresh } = await ask(next);
  assert.notEqual(fresh, action);
  await carryOutAnswer(h.root, fresh, { typed: 'Investigate separately' });
  await ask(next);
  assert.deepEqual(openDecisions(h.root), [], 'repeating the same findings does not recreate an answered card');
});
