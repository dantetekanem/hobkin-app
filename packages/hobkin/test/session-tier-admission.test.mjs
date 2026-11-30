import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertTier } from '../src/cli/tiers.mjs';

// SessionTierAdmission.tla: the public tier gate, not session execution.
const allowed = new Set(['fast', 'mid', 'high', 'max']);
const choices = [...allowed, undefined, 'unsupported'];
const conforms = (requested, admitted) => admitted === allowed.has(requested);

function admitted(requested) {
  try {
    assertTier(requested);
    return true;
  } catch {
    return false;
  }
}

test('tier validation matches the admission model, including rejected choices', () => {
  for (const requested of choices) {
    assert.ok(conforms(requested, admitted(requested)), String(requested));
  }
  assert.equal(conforms('unsupported', true), false, 'detects incompatible admission');
});
