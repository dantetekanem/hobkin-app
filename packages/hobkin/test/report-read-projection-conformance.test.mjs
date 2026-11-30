import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Telemetry, reportReadStates } from '../src/cli/telemetry.mjs';
import { countsAsRead } from '../../../ui/src/features/reports/report.ts';

const actions = ['read', 'glance', 'catch-up'];
const next = (state, action) => action === 'read' ? 'read' : action === 'catch-up' && state === 'unread' ? 'caught-up' : state;
const compare = (observed, expected) => {
  assert.equal(observed ?? 'unread', expected);
  assert.equal(countsAsRead({ readState: observed }), expected !== 'unread');
};

test('ReportReadProjection: durable classification and window projection follow all length-three traces', () => {
  for (const a of actions) for (const b of actions) for (const c of actions) {
    const root = mkdtempSync(join(tmpdir(), 'report-read-projection-'));
    try {
      const telemetry = Telemetry.open(root);
      let state = 'unread';
      compare(reportReadStates(root).get('r'), state);
      for (const action of [a, b, c]) {
        if (action === 'catch-up') telemetry.recordCaughtUp(['r'], 'fixture');
        else telemetry.recordReportRead({ id: 'r', dwellMs: action === 'read' ? 3000 : 2999 });
        state = next(state, action);
        compare(reportReadStates(root).get('r'), state);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('ReportReadProjection: a catch-up downgrade of a durable read is incompatible', () => {
  assert.throws(() => compare('caught-up', next('read', 'catch-up')), assert.AssertionError);
});
