import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { provision } from './fixtures/hobkin-api/fake-server.mjs';
import { main } from '../src/cli/main.mjs';
import { projectPrivacyControl } from '../src/cli/privacy-controls-projection.mjs';

// Opposing stores, deliberately initialized entirely on disk; only the native
// local opt-out commands and the read-only projections are exercised.
test('saved mirrors and independent upload/outbox policy never imply delivery', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-privacy-projection-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root });
  const config = join(root, 'config.json');
  const window = join(root, 'ui-settings.json');
  const before = JSON.parse(readFileSync(config));
  const remote = join(root, 'runtime', 'remote.json');
  const initial = { ...before, telemetryUpload: { enabled: true }, feedback: { enabled: true } };
  const telemetry = join(root, 'telemetry', 'state.json');
  atomicJson(config, initial);
  const queuedState = { version: 1, toldAt: '2026-01-01T00:00:00Z', cursor: { file: '2026-01.jsonl', offset: 0 }, salt: 'synthetic-state-salt', batch: { events: 1 } };
  atomicJson(telemetry, queuedState);
  atomicJson(window, { usageEvents: false, feedback: false });
  const saved = readFileSync(window);
  let networkCalls = 0;
  const run = async (...args) => {
    let text = '';
    const code = await main([...args, '--home', root], { write: chunk => { text += chunk; } }, { fetch: () => { networkCalls++; throw Error('network forbidden'); } });
    assert.equal(code, 0);
    return JSON.parse(text);
  };
  const usage = () => projectPrivacyControl(root, 'usageEvents');
  const feedback = () => projectPrivacyControl(root, 'feedback');
  assert.equal(usage().value, true);
  assert.equal(usage().enrollment, 'not-enrolled');
  assert.equal(usage().effective, 'not-enrolled');
  assert.equal(feedback().effective, 'not-enrolled');
  assert.deepEqual(feedback().outbox.counts, { draft: 0, waiting: 0, refused: 0, void: 0, sent: 0 });
  assert.equal((await run('telemetry', 'upload', 'status')).enrolled, false);
  assert.deepEqual((await run('feedback', 'list')).reports, []);
  // Synthetic local draft: only aggregate state may appear in the projection.
  const privateId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const draftFile = join(root, 'feedback', 'outbox', `${privateId}.json`);
  atomicJson(draftFile, { version: 1, id: privateId, kind: 'chat', body: '{"message":"PRIVATE_SYNTHETIC_REPORT"}' });
  const draftBefore = readFileSync(draftFile);
  const projection = feedback();
  assert.equal(projection.outbox.counts.draft, 1);
  assert.ok(!JSON.stringify(projection).includes(privateId));
  assert.ok(!JSON.stringify(projection).includes('PRIVATE_SYNTHETIC_REPORT'));
  assert.deepEqual(JSON.parse(readFileSync(config)), initial);
  assert.deepEqual(JSON.parse(readFileSync(telemetry)), queuedState);
  assert.equal((await run('telemetry', 'upload', 'off')).upload, 'off');
  assert.deepEqual(JSON.parse(readFileSync(config)), { ...initial, telemetryUpload: { enabled: false } });
  assert.deepEqual(JSON.parse(readFileSync(telemetry)), { version: 1, toldAt: queuedState.toldAt });
  assert.equal(usage().effective, 'disabled');
  assert.equal(usage().enrollment, 'not-enrolled');
  assert.equal(feedback().value, true);
  assert.equal((await run('feedback', 'off')).feedback, 'off');
  assert.deepEqual(JSON.parse(readFileSync(config)), { ...initial, telemetryUpload: { enabled: false }, feedback: { enabled: false } });
  assert.equal(feedback().effective, 'disabled');
  assert.equal(feedback().outbox.counts.draft, 1);
  assert.deepEqual(readFileSync(draftFile), draftBefore);
  assert.deepEqual(readFileSync(window), saved);
  assert.equal(existsSync(remote), false);
  // Malformed non-credential evidence is not an observed opt-out or an enrolled machine.
  mkdirSync(join(root, 'runtime'), { recursive: true });
  writeFileSync(remote, 'invalid fixture', { mode: 0o600 });
  assert.equal(usage().enrollment, 'unknown');
  assert.equal(usage().effective, 'disabled');
  atomicJson(config, { ...before, telemetryUpload: { enabled: true } });
  assert.equal(usage().effective, 'unknown');
  assert.equal(feedback().effective, 'unknown');
  // Credentials and a saved window mirror are not an opt-in.
  rmSync(remote);
  atomicJson(window, { usageEvents: true });
  atomicJson(config, before);
  assert.equal(usage().effective, 'disabled');
  assert.equal(usage().policySource, 'default');
  provision(root);
  for (const setting of [undefined, { enabled: 'true' }]) {
    atomicJson(config, { ...before, telemetryUpload: setting });
    assert.equal(usage().enrollment, 'enrolled');
    assert.equal(usage().value, false);
    assert.equal(usage().effective, 'disabled');
    assert.equal(usage().policySource, 'default');
    assert.equal(feedback().effective, 'eligible');
  }
  assert.equal(networkCalls, 0);
});
