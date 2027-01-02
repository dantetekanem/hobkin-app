import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runPoolCommand } from '../src/cli/pool/pool-command.mjs';
import { parseUiDrive } from '../src/cli/ui-drive.mjs';
import { SETTINGS_SECTION_LABELS } from '../src/cli/settings-window-client.mjs';

test('the supported Settings section opens the exact External compute tile', () => {
  const parsed = parseUiDrive('open', ['settings', '--section', 'compute']);
  assert.deepEqual(parsed, { action: { kind: 'open-settings', section: 'compute' }, json: false });
  assert.equal(SETTINGS_SECTION_LABELS[parsed.action.section], 'External compute');
  const legacy = parseUiDrive('open', ['settings', '--section', 'external-compute']);
  assert.deepEqual(legacy, { action: { kind: 'open-settings', section: 'external-compute' }, json: false });
  assert.equal(SETTINGS_SECTION_LABELS[legacy.action.section], 'External compute');
});

test('pool help documents only dispatched management commands and safe compute distinctions', async () => {
  const output = { text: '', write(chunk) { this.text += chunk; return true; } };

  assert.equal(await runPoolCommand('/unused-fixture-home', ['help'], { output }), 0);
  assert.match(output.text, /pair \[name\] --ssh <destination> \[--slots n\]/);
  assert.match(output.text, /makes the code over SSH/);
  assert.match(output.text, /update <name>/);
  assert.match(output.text, /slots <name> <n>/);
  assert.ok(output.text.includes('line <name> <n>') && output.text.includes('0 to 64'));
  assert.match(output.text, /remove <name>/);
  assert.match(output.text, /session --machine <name\|any>/);
  assert.match(output.text, /open settings --section compute/);
  assert.match(output.text, /Cancel does not remove a machine/);
  assert.match(output.text, /~\/Projects/);
  assert.doesNotMatch(output.text, /Poetry|proxmox-1/);
  assert.doesNotMatch(output.text, /\ballow\b|\bdeny\b/);
  await assert.rejects(() => runPoolCommand('/unused-fixture-home', ['pair']), /worker-1/);
});
