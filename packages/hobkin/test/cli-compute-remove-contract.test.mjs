import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { isComputeRemoveAction, isComputeRemoveView, matchesComputeRemove, parseComputeRemove } from '../src/cli/compute-remove-contract.mjs';

const pairing = 'a'.repeat(64);
const otherPairing = 'b'.repeat(64);

test('parseComputeRemove accepts open and cancel with exact machine name and 64-hex pairing ID', () => {
  const opened = parseComputeRemove(['studio', '--pairing', pairing, '--json']);
  assert.deepEqual(opened, { action: { kind: 'compute-remove', op: 'open', name: 'studio', pairing }, json: true });
  const cancelled = parseComputeRemove(['studio', '--pairing', pairing, '--cancel']);
  assert.deepEqual(cancelled, { action: { kind: 'compute-remove', op: 'cancel', name: 'studio', pairing }, json: false });
  assert.equal(isComputeRemoveAction(opened.action), true);

  for (const bad of [
    ['studio'],
    ['studio', '--pairing', 'short'],
    ['Studio', '--pairing', pairing],
    ['studio', '--pairing', pairing, '--confirm'],
    ['studio', '--pairing', pairing, '--cancel', '--cancel'],
  ]) assert.throws(() => parseComputeRemove(bad), /open compute-remove/);
});

test('matchesComputeRemove enforces exact name, pairing ID and awaiting-user/cancelled status with null overlay', () => {
  const openAction = { kind: 'compute-remove', op: 'open', name: 'studio', pairing };
  const openView = { screen: 'settings', revision: 2, visible: true, focus: null, overlay: null, selection: null, computeRemove: { status: 'awaiting-user', name: 'studio', pairing } };
  assert.equal(isComputeRemoveView(openView), true);
  assert.equal(matchesComputeRemove(openAction, openView), true);
  assert.equal(matchesComputeRemove(openAction, { ...openView, computeRemove: { status: 'awaiting-user', name: 'studio', pairing: otherPairing } }), false);
  assert.equal(matchesComputeRemove(openAction, { ...openView, computeRemove: { status: 'cancelled', name: 'studio', pairing } }), false);
  assert.equal(matchesComputeRemove(openAction, { ...openView, overlay: 'dialog' }), false);

  const cancelAction = { kind: 'compute-remove', op: 'cancel', name: 'studio', pairing };
  const cancelView = { ...openView, computeRemove: { status: 'cancelled', name: 'studio', pairing } };
  assert.equal(matchesComputeRemove(cancelAction, cancelView), true);
});
