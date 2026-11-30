import assert from 'node:assert/strict';
import test from 'node:test';
import { teamControlChannel } from '../src/cli/team-control.mjs';

const offer = (id, receipt) => ({ type: 'extension_ui_request', method: 'input', title: 'pi-extended-teams:control:v1', id, placeholder: JSON.stringify(receipt ?? {}) });
test('controls consume one Pi reply slot and resolve only on its matching receipt', async () => {
  const sent = [];
  const channel = teamControlChannel(record => sent.push(record));
  const target = { action: 'message', name: 'reader', lifecycle: 'one', text: 'keep going' };
  await assert.rejects(channel.act(target), /not available/);
  assert.equal(channel.accept(offer('first')), true);
  const pending = channel.act(target);
  await assert.rejects(channel.act(target), /in progress/);
  assert.deepEqual(sent, [{ type: 'extension_ui_response', id: 'first', value: JSON.stringify({ ...target, requestId: 'first' }) }]);
  channel.accept(offer('next', { replyTo: 'first', message: 'Delivered' }));
  assert.deepEqual(await pending, { message: 'Delivered' });
  const interrupted = channel.act({ ...target, action: 'interrupt' });
  channel.close();
  await assert.rejects(interrupted, /closed/);
});
