import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportReadStates, Telemetry } from '../src/cli/telemetry.mjs';

// ReportReadState.tla: all two-receipt traces, including repeated receipts.
test('saved report receipts preserve read precedence', t => {
  const root = mkdtempSync(join(tmpdir(), 'report-state-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const telemetry = Telemetry.open(root);
  const actions = {
    Read: id => telemetry.recordReportRead({ id, dwellMs: 3000 }),
    Cover: id => telemetry.recordCaughtUp([id], 'digest'),
    Glance: id => telemetry.recordReportRead({ id, dwellMs: 2999 }),
  };
  const next = (state, action) => action === 'Read' ? 'read'
    : action === 'Cover' && state === 'unread' ? 'caught-up' : state;
  for (const first of Object.keys(actions)) {
    for (const second of Object.keys(actions)) {
      const id = `${first}-${second}`;
      let state = 'unread';
      for (const action of [first, second]) {
        actions[action](id);
        state = next(state, action);
        assert.equal(reportReadStates(root).get(id) ?? 'unread', state);
        assert.equal(telemetry.signals().read.has(id), state === 'read');
      }
    }
  }
  assert.throws(() => assert.equal(next('read', 'Cover'), 'caught-up'));
});
