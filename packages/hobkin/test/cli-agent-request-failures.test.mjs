import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportRequestFailure, withRequestFailures } from '../src/cli/agent-request-failures.mjs';

const failed = { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'private' } };
const unrelated = [
  { type: 'auto_retry_start' }, { type: 'auto_retry_end', success: false },
  { type: 'message_end', message: { role: 'assistant', stopReason: 'aborted' } },
  { type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } },
  { type: 'message_end', message: { role: 'toolResult', stopReason: 'error' } },
  { type: 'tool_execution_end', isError: true }, { type: 'agent_end' }, { type: 'agent_settled' },
];

test('only terminal failed assistant requests notify, every attempt, with no payload', () => {
  const notices = [];
  const notify = (...args) => notices.push(args);
  for (const event of [...unrelated, failed, ...unrelated, failed]) reportRequestFailure(event, notify);
  assert.deepEqual(notices, [[], []]);
});

test('all harness requests receive the live observer whether the caller reads activity or not', async () => {
  const notices = [], received = [];
  const original = async (request, { onEvent }) => {
    for (const event of [failed, ...unrelated, failed]) onEvent(event);
    return request.id;
  };
  const run = withRequestFailures(original, () => notices.push('failure'));
  assert.equal(await run({ id: 'unselected' }), 'unselected');
  assert.equal(await run({ id: 'selected' }, { onEvent: event => received.push(event) }), 'selected');
  assert.equal(notices.length, 4);
  assert.deepEqual(received, [failed, ...unrelated, failed]);
  assert.equal(await withRequestFailures(original, () => { throw Error('observer'); })({ id: 'resilient' }), 'resilient');
});
