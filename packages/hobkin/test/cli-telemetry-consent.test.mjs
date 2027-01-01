import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { atomicJson, initialize, loadConfig, setTelemetryUpload, telemetryUploadEnabled } from '../src/cli/config.mjs';
import { readEvents, recordEvent } from '../src/cli/events.mjs';
import { credentialsFile } from '../src/cli/remote/credentials.mjs';
import { runUploadCommand, sendTelemetry, uploadNotice, uploadStatus } from '../src/cli/telemetry/sender.mjs';
import { fakeServer, provision, reply, TEST_CREDENTIALS } from './fixtures/hobkin-api/fake-server.mjs';

const NOW = Date.parse('2026-11-03T12:00:00Z');

function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-consent-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  return root;
}

const enrolled = reply(201, {
  installation_id: TEST_CREDENTIALS.installation_id,
  key_id: TEST_CREDENTIALS.key_id,
  secret: TEST_CREDENTIALS.secret,
});
const received = call => reply(201, { id: '77777777-7777-4777-8777-777777777777', batch_id: call.headers['Idempotency-Key'], status: 'received', received_at: '2026-11-03T12:00:01Z' });
const options = server => ({ fetch: server.fetch, now: () => NOW, sleep: async () => {} });

test('a new home sends nothing and enrolls nothing until the user says yes', async t => {
  const root = home(t);
  const server = fakeServer(enrolled);

  assert.equal(telemetryUploadEnabled(root), false);
  recordEvent(root, 'app_opened', {}, NOW);
  assert.deepEqual(await sendTelemetry(root, options(server)), { sent: 0 });
  assert.deepEqual(server.calls, [], 'not even an enrollment');
  assert.equal(existsSync(credentialsFile(root)), false);
  assert.equal(uploadStatus(root).upload, 'off');
  assert.equal(uploadNotice(root, NOW), null, 'Chat is told nothing');

  // The yes: the next pass enrolls, and upload begins from then.
  setTelemetryUpload(root, true);
  assert.equal(telemetryUploadEnabled(root), true);
  await sendTelemetry(root, options(server));
  assert.deepEqual(server.calls.map(call => call.url), ['https://api.hobkin.dev/api/v1/enrollments']);
  assert.equal(existsSync(credentialsFile(root)), true);
});

test('enrollment is not consent: local events remain available until and after an explicit yes or no', async t => {
  const root = home(t);
  provision(root);
  const server = fakeServer(received);
  assert.equal(telemetryUploadEnabled(root), false);
  assert.equal(uploadStatus(root).upload, 'off');
  assert.equal(uploadStatus(root).enrolled, true);
  assert.match(uploadStatus(root).message, /off by default/i);
  assert.match(uploadStatus(root).message, /local.*hobkin telemetry/i);
  assert.equal(uploadNotice(root, NOW), null);
  await sendTelemetry(root, options(server));
  recordEvent(root, 'app_opened', {}, NOW);
  assert.deepEqual(await sendTelemetry(root, options(server)), { sent: 0 });
  assert.deepEqual(server.calls, []);
  assert.deepEqual(readEvents(root).map(event => event.type), ['app_opened']);

  runUploadCommand(root, ['on']);
  await sendTelemetry(root, options(server));
  recordEvent(root, 'question_shown', {}, NOW);
  assert.deepEqual(await sendTelemetry(root, options(server)), { sent: 1 });
  assert.deepEqual(JSON.parse(server.calls[0].body).events.map(event => event.type), ['question_shown']);

  runUploadCommand(root, ['off']);
  assert.equal(telemetryUploadEnabled(root), false);
  recordEvent(root, 'tab_opened', { tab: 'reports' }, NOW);
  assert.deepEqual(await sendTelemetry(root, options(server)), { sent: 0 });
  assert.equal(server.calls.length, 1);
  assert.deepEqual(readEvents(root).map(event => event.type), ['app_opened', 'question_shown', 'tab_opened']);
});

test('opting in before the first pass never resumes an old cursor or batch from an unanswered home', async t => {
  const root = home(t);
  provision(root);
  const server = fakeServer(received);
  recordEvent(root, 'app_opened', {}, NOW);
  atomicJson(join(root, 'telemetry', 'state.json'), {
    version: 1, salt: 'a'.repeat(64), cursor: { file: '2026-11.jsonl', offset: 0 },
    batch: { id: 'old', events: 1, body: '{}' },
  });
  runUploadCommand(root, ['on']);
  assert.equal(uploadStatus(root).waiting, null);
  assert.deepEqual(await sendTelemetry(root, options(server)), { sent: 0 });
  assert.deepEqual(server.calls, []);
  assert.deepEqual(readEvents(root).map(event => event.type), ['app_opened']);
});

test('a configuration Hobkin cannot read sends nothing, enrolled or not', async t => {
  for (const withKey of [false, true]) {
    const root = home(t);
    if (withKey) provision(root);
    const server = fakeServer(enrolled, received);
    const file = join(root, 'config.json');
    const config = loadConfig(root);
    for (const setting of [null, true, { enabled: 'true' }, { enabled: 1 }, {}]) {
      atomicJson(file, { ...config, telemetryUpload: setting });
      assert.equal(telemetryUploadEnabled(root), false);
      await sendTelemetry(root, options(server));
    }
    writeFileSync(file, '{ not json');
    assert.equal(telemetryUploadEnabled(root), false);
    await sendTelemetry(root, options(server));
    assert.deepEqual(server.calls, []);
  }
});
