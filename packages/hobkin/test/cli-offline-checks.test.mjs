import assert from 'node:assert/strict';
import test from 'node:test';
import { pinnedVerifierBun, verificationEnvironment, productionConfigs, successfulTlc } from '../src/cli/work/offline-checks.mjs';

test('the verifier runs the exact project-pinned Bun', () => {
  assert.equal(pinnedVerifierBun(process.versions.bun), process.versions.bun);
  assert.throws(() => pinnedVerifierBun('0.0.0'), /pinned Bun/);
  assert.throws(() => pinnedVerifierBun(undefined), /pinned Bun/);
});

test('verification children receive only scratch directories and trusted executable paths', () => {
  const env = verificationEnvironment('/scratch', '/trusted/bin/node');
  assert.deepEqual(Object.keys(env).sort(), ['CI', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'HOME', 'LANG', 'PATH', 'TMPDIR', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'].sort());
  assert.equal(env.HOME, '/scratch/home');
  assert.equal(env.TMPDIR, '/scratch/tmp');
  assert.equal(env.PATH.split(':')[0], '/trusted/bin');
});

test('production TLC configurations include nested specs but exclude fixture configurations', () => {
  assert.deepEqual(productionConfigs(['_specs/tla/a.cfg', '_specs/tla/review/b.cfg', 'packages/hobkin/test/fixtures/a.cfg', '_specs/tla/a.tla']), ['_specs/tla/a.cfg', '_specs/tla/review/b.cfg']);
  assert.throws(() => productionConfigs(['packages/hobkin/test/fixtures/a.cfg']), /no production TLC/);
});

test('TLC evidence must report a completed successful model check', () => {
  assert.equal(successfulTlc('Model checking completed. No error has been found.\nFinished in 1s'), true);
  assert.equal(successfulTlc('Finished in 1s'), false);
  assert.equal(successfulTlc('Model checking completed. No error has been found.'), false);
});
