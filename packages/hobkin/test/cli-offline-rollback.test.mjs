import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCheckoutRollback } from '../src/cli/work/offline-native.mjs';

const head = 'a'.repeat(40);

test('a candidate cannot be its own fallback and a branch name is not a recovery revision', async () => {
  for (const fallback of [head, 'HEAD^', undefined]) {
    await assert.rejects(nativeCheckoutRollback({ head, fallback }), /distinct, bound candidate and upstream commits/);
  }
});
