import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAgentNewArgs, matchesAgentNewWindow, isAgentNewAction, isAgentNewView } from '../src/cli/agent-new-window-contract.mjs';

test('parseAgentNewArgs accepts open and cancel with optional --json and rejects stray arguments', () => {
  assert.deepEqual(parseAgentNewArgs([]), { action: { kind: 'agent-new-window', op: 'open' }, json: false });
  assert.deepEqual(parseAgentNewArgs(['--json']), { action: { kind: 'agent-new-window', op: 'open' }, json: true });
  assert.deepEqual(parseAgentNewArgs(['--cancel', '--json']), { action: { kind: 'agent-new-window', op: 'cancel' }, json: true });
  assert.throws(() => parseAgentNewArgs(['--cancel', '--cancel']));
  assert.throws(() => parseAgentNewArgs(['extra']));
  assert.equal(isAgentNewAction({ kind: 'agent-new-window', op: 'open' }), true);
  assert.equal(isAgentNewAction({ kind: 'agent-new-window', op: 'submit' }), false);
});

test('matchesAgentNewWindow enforces exact dialog overlay for open and null overlay for cancel', () => {
  const openView = { screen: 'home', revision: 1, visible: true, focus: null, overlay: 'dialog', selection: null, overlayStack: ['dialog'], agentNewWindow: { status: 'open' } };
  const cancelView = { screen: 'home', revision: 2, visible: true, focus: null, overlay: null, selection: null, overlayStack: [], agentNewWindow: { status: 'cancelled' } };
  assert.equal(matchesAgentNewWindow({ kind: 'agent-new-window', op: 'open' }, openView), true);
  assert.equal(isAgentNewView(openView), true);
  assert.equal(matchesAgentNewWindow({ kind: 'agent-new-window', op: 'cancel' }, cancelView), true);
  assert.equal(isAgentNewView(cancelView), true);
  assert.equal(matchesAgentNewWindow({ kind: 'agent-new-window', op: 'open' }, { ...openView, overlay: null, overlayStack: [] }), false);
  assert.equal(matchesAgentNewWindow({ kind: 'agent-new-window', op: 'cancel' }, openView), false);
});
