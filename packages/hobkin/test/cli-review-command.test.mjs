import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import lockfile from 'proper-lockfile';
import { answerRequest, takeRequests, TURN_TOKEN } from '../src/cli/hobkin-tell.mjs';
import { main, parseArguments } from '../src/cli/main.mjs';
import { REVIEW_REQUESTS, REVIEW_USAGE, runReviewCommand } from '../src/cli/review-command.mjs';

const TOKEN = 'a'.repeat(32);
const REVIEW = 'change:hobkin:7d02c9';
const IN_A_TURN = { [TURN_TOKEN]: TOKEN };

function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-review-command-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const requestsIn = root => join(root, 'runtime', REVIEW_REQUESTS);

/** A running hobkin whose host answers each review request with `answer`: by default, with the request it took. */
async function runningHobkin(t, root, answer = request => ({ ok: true, value: { took: request } })) {
  mkdirSync(join(root, 'runtime'), { recursive: true });
  const release = await lockfile.lock(join(root, 'runtime'), { stale: 300000 });
  const timer = setInterval(() => {
    for (const { id, request } of takeRequests(root, REVIEW_REQUESTS)) answerRequest(root, REVIEW_REQUESTS, id, answer(request));
  }, 10);
  t.after(async () => {
    clearInterval(timer);
    await release();
  });
}

test('hobkin review takes its own words, so its JSON, or - for standard input, reaches it as typed', () => {
  const map = parseArguments(['review', 'map', `{"id": "${REVIEW}"}`]);
  const note = parseArguments(['review', 'note', '-']);
  const elsewhere = parseArguments(['review', '--home', '/tmp/home', 'show', '{"step": 2}']);

  assert.deepEqual([map.command, map.args], ['review', ['map', `{"id": "${REVIEW}"}`]]);
  assert.deepEqual(note.args, ['note', '-']);
  assert.deepEqual([elsewhere.root, elsewhere.args], ['/tmp/home', ['show', '{"step": 2}']]);
});

test("outside a durable hobkin's turn it does nothing and says why", async t => {
  const root = home(t);

  await assert.rejects(runReviewCommand(root, ['map', `{"id": "${REVIEW}"}`], { env: {} }), /only inside a durable hobkin's turn/);
  await assert.rejects(runReviewCommand(root, ['map', `{"id": "${REVIEW}"}`], { env: { [TURN_TOKEN]: 'not-a-token' } }), /only inside a durable hobkin's turn/);

  assert.equal(existsSync(requestsIn(root)), false);
});

test('an action it does not have, and arguments that are not one JSON object, are refused with its usage', async t => {
  const root = home(t);
  const refused = [[], ['verdict', `{"id": "${REVIEW}"}`], ['map'], ['map', 'not json'], ['map', '[1]'], ['map', 'null']];

  for (const args of refused) {
    await assert.rejects(runReviewCommand(root, args, { env: IN_A_TURN }), error => error.message === REVIEW_USAGE, args.join(' '));
  }

  assert.equal(existsSync(requestsIn(root)), false);
});

test("inside a turn it hands the running hobkin the turn's token, the command and its arguments, and prints the answer", async t => {
  const root = home(t);
  await runningHobkin(t, root);
  const note = { id: REVIEW, intent: 'comment', node: 'n1', text: 'It retries "forever", with no limit.' };
  let printed = '';

  await main(['review', '--home', root, 'show', `{"id": "${REVIEW}", "step": 2}`], { write: chunk => { printed += chunk; } }, { env: IN_A_TURN });
  const fromInput = await runReviewCommand(root, ['note', '-'], { env: IN_A_TURN, input: Readable.from([JSON.stringify(note)]) });

  assert.deepEqual(JSON.parse(printed), { took: { token: TOKEN, command: 'review.show', args: { id: REVIEW, step: 2 } } });
  const code = { id: REVIEW, node: 'n1', startLine: 2 };
  assert.deepEqual(await runReviewCommand(root, ['show-code', JSON.stringify(code)], { env: IN_A_TURN }), { took: { token: TOKEN, command: 'review.show-code', args: code } });
  assert.deepEqual(await runReviewCommand(root, ['again', JSON.stringify({ id: REVIEW })], { env: IN_A_TURN }), { took: { token: TOKEN, command: 'review.again', args: { id: REVIEW } } });
  assert.deepEqual(await runReviewCommand(root, ['open', JSON.stringify({ id: REVIEW })], { env: IN_A_TURN }), { took: { token: TOKEN, command: 'review.open', args: { id: REVIEW } } });
  const action = { id: REVIEW, head: 'a'.repeat(40), verdict: 'approve-merge' };
  assert.deepEqual(await runReviewCommand(root, ['action', JSON.stringify(action)], { env: IN_A_TURN }), { took: { token: TOKEN, command: 'review.action', args: action } });
  assert.deepEqual(fromInput, { took: { token: TOKEN, command: 'review.note', args: note } });
});

test("the host's refusal comes back as the command's own, in the host's words", async t => {
  const root = home(t);
  await runningHobkin(t, root, () => ({ ok: false, error: "Nothing was done: you are not that review's agent." }));

  await assert.rejects(runReviewCommand(root, ['map', `{"id": "${REVIEW}"}`], { env: IN_A_TURN }), /you are not that review's agent/);
});
