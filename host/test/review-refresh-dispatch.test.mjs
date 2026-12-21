import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { runWorkCommand } from 'hobkin/src/cli/work/commands.mjs';
import { HobkinApplication } from 'hobkin/src/cli/application.mjs';
import { cardActionsToPost } from 'hobkin/src/cli/work/card-actions.mjs';
import { fileItem, readItems, readMode, readProject, setProjectPaused, updateItem } from 'hobkin/src/cli/work/store.mjs';
import { director, studied } from '../../packages/hobkin/test/helpers/work-director.mjs';
import { branched, commit, git } from '../../packages/hobkin/test/helpers/work-fixture.mjs';
import { hostReviews, reviewHandlers } from '../src/review/seat.ts';
import { createVerdictChoices } from '../../ui/src/features/review/verdict.ts';

// The two commands from the review confirmation, over a real checkout, Work director and item store.
// Only the main model's inbox and application repaint are stand-ins; no provider or code host is contacted.
test('a conflicting merge cannot dispatch an update; a separate Work request on a paused project comes back for new approval', async t => {
  const h = director(t, { drain: true });
  h.clock = Date.now();
  const repo = studied(h, 'shop');
  const { id: item } = fileItem(h.root, 'shop', { key: 'round', kind: 'fix', title: 'Round totals', brief: 'Preserve cents.' }, h.clock);
  const branch = `hobkin/${item}-round`;
  branched(repo, branch, 'app.txt', 'branch side\n');
  commit(repo, 'app.txt', 'base side\n');
  const head = git(repo, 'rev-parse', branch);
  const base = git(repo, 'rev-parse', 'main');
  updateItem(h.root, 'shop', item, { state: 'branch', branch, proof: 'Passed before main changed.' }, h.clock);
  setProjectPaused(h.root, 'shop', true);
  const sent = [];
  const app = Object.assign(new HobkinApplication(), {
    now: () => h.clock, director: h.director, moods: { react() {} }, refresh: async () => {},
    runtime: { directory: h.root, mainFree: false, send: async text => { sent.push(JSON.parse(text.split('\n')[1])); } },
  });
  const id = `change:shop:${item}`;
  const change = { slug: 'shop', project: 'shop', item, title: 'Round totals', branch, head, pr: null, landing: 'refreshMerge' };
  const merges = [];
  const reviews = hostReviews({ root: h.root, data: () => h.root, live: false, work: () => ({ finished: [{ changes: [change] }] }), app: () => app, runtime: async () => undefined, merged: target => merges.push(target) });
  t.after(() => reviews.close());
  reviews.prepare(id);
  await reviews.settled(id);
  const handlers = reviewHandlers(reviews);
  const panel = createVerdictChoices({ id, head, current: () => true, saveNotes: async () => {}, command: (name, args) => handlers[name](args) });
  t.after(() => panel.dispose());
  const click = () => panel.press('approve-merge');
  await click();
  assert.equal(panel.getState().preview, null);
  assert.match(panel.getState().error, /conflicts with main.*review/i);
  assert.deepEqual(cardActionsToPost(h.root), [], 'the merge press starts nothing');
  const { message } = await app.workAction('refreshMerge', 'shop', item, { head });
  assert.match(message, /shop is paused/i);
  assert.match(message, /main agent/i);
  const read = () => readItems(h.root, 'shop').find(row => row.id === item);
  assert.equal(read().state, 'branch');
  assert.equal(readMode(h.root).queueNext.includes(`item:shop:${item}`), false);
  assert.equal(readProject(h.root, 'shop').paused, true);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(cardActionsToPost(h.root).map(row => row.line), [message]);
  assert.deepEqual(merges, [], 'a queued refresh does not publish a merge event');
  const status = reviews.status(id);
  assert.equal(status.mergeAsked, undefined);
  assert.equal(status.landing?.state, 'refreshing');
  assert.match(status.landing.message, /main agent/i);
  await click();
  await click();
  assert.match(panel.getState().error, /update is already under way/i);
  assert.equal(cardActionsToPost(h.root).length, 1);
  await app.tickWakes();
  assert.equal(sent.length, 0, 'the main agent is busy');
  app.runtime.mainFree = true;
  await app.tickWakes();
  assert.equal(sent.length, 1);
  const [job] = sent[0].handOff;
  assert.deepEqual([job.project, job.item, job.branch], ['shop', item, branch]);
  assert.match(job.asked, /proof.*fresh review and approval.*do not merge/i);
  assert.equal(git(repo, 'rev-parse', 'main'), base, 'an old proof and a receipt are not a merge');
  assert.equal(app.handOffs.length, 0);

  // Script the receiving session, which is authorized to update but not to merge. Both sides of the conflict must survive on the new head.
  git(repo, 'switch', '-q', job.branch);
  git(repo, 'rebase', '-X', 'theirs', 'main');
  commit(repo, 'app.txt', 'base side\nbranch side\n');
  const fresh = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', 'main');
  assert.equal(git(repo, 'merge-base', base, fresh), base);
  assert.equal(git(repo, 'show', `${fresh}:app.txt`), 'base side\nbranch side');
  const proof = `Both sides verified on ${fresh}.`;
  await runWorkCommand(h.root, ['item', job.project], Readable.from([JSON.stringify({ id: job.item, state: 'branch', proof })]));
  assert.equal(read().proof, proof);
  assert.equal(reviews.status(id).landing, undefined);
  assert.equal(git(repo, 'rev-parse', 'main'), base);
  await assert.rejects(reviews.preview(id, 'approve-merge', '', head), /moved|review/i);
  change.head = fresh;
  await handlers['review.again']({ id, head: fresh });
  await reviews.settled(id);
  assert.equal(reviews.get(id).review.change.head, fresh);
  const preview = await reviews.preview(id, 'approve-merge', '', fresh);
  await reviews.verdict(id, 'approve-merge', '', preview.confirm, fresh);
  assert.equal(git(repo, 'merge-base', 'main', fresh), fresh);
  assert.equal(reviews.status(id).landing.state, 'merged');
  assert.equal(reviews.status(id).mergeAsked, undefined);
});
