import test from 'node:test';
import assert from 'node:assert/strict';
import { splitRoutineAlert, currentRoutineAlerts } from '../src/cli/routine-alerts.mjs';

const request = { kind: 'background', definition: 'fingerprint', scheduleId: 'focus-check' };
const alert = { blockId: 'release-am', driftId: 'away', title: 'Still working on the release notes?', body: 'Is this part of the work?' };
const report = data => ({ status: 'completed', text: `Useful: Check the draft.\n\n\`\`\`hobkin-alert\n${JSON.stringify(data)}\n\`\`\`` });

test('only an admitted routine can request attention; text cannot select a sender, permission, sound, or action', () => {
  const result = report({ type: 'routine', ...alert, routineId: 'approved', chime: true, command: 'open' });
  for (const other of [{ ...request, work: {} }, { ...request, hobkin: 'h' }, { ...request, kind: 'main' }, { ...request, definition: undefined }]) {
    assert.equal(splitRoutineAlert(other, result), result);
  }
  assert.deepEqual(splitRoutineAlert(request, result), { status: 'completed', text: 'Useful: Check the draft.', routineAlert: { ...alert, kind: 'routine' } });
  for (const patch of [{ blockId: '' }, { driftId: 'x\ny' }, { title: 'a'.repeat(81) }, { body: 'line\nbreak' }, { type: 'new-action' }]) {
    const invalid = report({ type: 'focus-check', ...alert, ...patch });
    assert.equal(splitRoutineAlert(request, invalid), invalid);
  }
});

test('disabling a routine or deleting its report withdraws its signal without reviving an older receipt', () => {
  const routine = { id: request.scheduleId, enabled: true };
  const first = { ...request, id: 'first', status: 'completed', finishedAt: '2026-12-01T10:00:00Z', result: { routineAlert: alert } };
  const later = { ...first, id: 'later', finishedAt: '2026-12-01T10:05:00Z' };
  assert.deepEqual(currentRoutineAlerts([first, later], [routine], new Set(['later'])), []);
  assert.deepEqual(currentRoutineAlerts([first], [{ ...routine, enabled: false }], new Set()), []);
});
