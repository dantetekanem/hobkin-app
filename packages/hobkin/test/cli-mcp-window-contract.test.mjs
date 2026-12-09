import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMcpWindowArgs, matchesMcpWindow, isMcpWindowView } from '../src/cli/mcp-window-contract.mjs';

test('parseMcpWindowArgs supports open, close, remove-arm and remove-cancel with exact server name', () => {
  assert.deepEqual(parseMcpWindowArgs(['--server', 'docs']), { action: { kind: 'mcp-window', op: 'open', server: 'docs' }, json: false });
  assert.deepEqual(parseMcpWindowArgs(['--server', 'docs', '--close', '--json']), { action: { kind: 'mcp-window', op: 'close', server: 'docs' }, json: true });
  assert.deepEqual(parseMcpWindowArgs(['--server', 'docs', '--remove']), { action: { kind: 'mcp-window', op: 'remove-arm', server: 'docs' }, json: false });
  assert.deepEqual(parseMcpWindowArgs(['--server', 'docs', '--remove', '--cancel', '--json']), { action: { kind: 'mcp-window', op: 'remove-cancel', server: 'docs' }, json: true });
  for (const bad of [[], ['--server', '-bad'], ['--server', 'docs', '--cancel'], ['--server', 'docs', '--close', '--remove']]) {
    assert.throws(() => parseMcpWindowArgs(bad));
  }
});

test('matchesMcpWindow validates detail overlay vs closed overlay cleanly', () => {
  const openView = { screen: 'integrations', revision: 1, visible: true, focus: null, overlay: 'detail', selection: null, overlayStack: ['detail'], mcpWindow: { server: 'docs', status: 'open' } };
  const closeView = { screen: 'integrations', revision: 2, visible: true, focus: null, overlay: null, selection: null, overlayStack: [], mcpWindow: { server: 'docs', status: 'closed' } };
  assert.equal(matchesMcpWindow({ kind: 'mcp-window', op: 'open', server: 'docs' }, openView), true);
  assert.equal(isMcpWindowView(openView), true);
  assert.equal(matchesMcpWindow({ kind: 'mcp-window', op: 'close', server: 'docs' }, closeView), true);
  assert.equal(isMcpWindowView(closeView), true);
  assert.equal(matchesMcpWindow({ kind: 'mcp-window', op: 'open', server: 'other' }, openView), false);
});
