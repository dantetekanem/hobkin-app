import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGY_APPROVAL_TITLE, agyApprovalRelay } from '../src/cli/teams-agy-approval.mjs';

const request = (id, target = {}) => ({ id, method: 'input', title: AGY_APPROVAL_TITLE, placeholder: JSON.stringify({ name: 'writer', runId: 'run-a', file: '/fixture/source.txt', ...target }) });
const cancelled = id => ({ type: 'extension_ui_response', id, cancelled: true });
const allowed = id => ({ type: 'extension_ui_response', id, value: 'allow-once' });

function fixture() {
  const owner = new Map([['writer', 'run-a']]);
  const end = new AbortController();
  const byId = new Map();
  const replyFor = id => {
    if (!byId.has(id)) byId.set(id, Promise.withResolvers());
    return byId.get(id);
  };
  const answer = Promise.withResolvers();
  const questions = [];
  const replies = [];
  const { receive, revoke } = agyApprovalRelay({ signal: end.signal,
    owns: target => owner.get(target.name) === target.runId,
    confirm: (target, signal) => { questions.push({ target, signal }); return answer.promise; },
    send: value => { replies.push(value); replyFor(value.id).resolve(value); },
  });
  return { receive, revoke, owner, end, replyFor, answer, questions, replies };
}

test('relays a native approval for the exact admitted writer and declines ordinary or malformed calls', async () => {
  const f = fixture();
  assert.equal(f.receive({ ...request('normal'), title: 'ordinary extension dialog' }), false);
  assert.equal(f.receive(request('wrong-run', { runId: 'old' })), true);
  assert.equal(f.receive(request('unsafe-path', { file: '/fixture/../outside.txt' })), true);
  assert.equal(f.receive(request('yes')), true);
  await Promise.resolve();
  assert.deepEqual(f.questions.map(q => q.target), [{ name: 'writer', runId: 'run-a', file: '/fixture/source.txt' }]);
  f.answer.resolve(true);
  await f.replyFor('yes').promise;
  assert.deepEqual(f.replies, [cancelled('wrong-run'), cancelled('unsafe-path'), allowed('yes')]);
});

test('a stopped writer or ended turn withdraws the native question and ignores a late Yes', async () => {
  for (const stop of [f => f.revoke('writer', 'run-a'), f => f.end.abort()]) {
    const f = fixture();
    f.receive(request('pending'));
    await Promise.resolve();
    stop(f);
    assert.deepEqual(await f.replyFor('pending').promise, cancelled('pending'));
    f.answer.resolve(true);
    await f.answer.promise;
    await Promise.resolve();
    assert.equal(f.questions[0].signal.aborted, true);
    assert.deepEqual(f.replies, [cancelled('pending')]);
  }
});

test('a replacement cannot receive the old writer’s answer, and a second open dialog fails closed', async () => {
  const f = fixture();
  f.receive(request('pending'));
  f.receive(request('duplicate'));
  await Promise.resolve();
  assert.equal(f.questions.length, 1);
  f.owner.set('writer', 'replacement');
  f.answer.resolve(true);
  await f.replyFor('pending').promise;
  assert.deepEqual(f.replies, [cancelled('duplicate'), cancelled('pending')]);
});
