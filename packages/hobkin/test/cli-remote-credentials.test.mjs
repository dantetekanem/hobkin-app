import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { attemptEnroll, checkBaseUrl, credentialsFile, DEFAULT_BASE_URL, enroll, enrollment, parseRetryAfterMs, readCredentials } from '../src/cli/remote/credentials.mjs';
import { provision, TEST_CREDENTIALS } from './fixtures/hobkin-api/fake-server.mjs';

function dataRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-remote-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const secretsIn = text => [TEST_CREDENTIALS.secret, TEST_CREDENTIALS.installation_id, TEST_CREDENTIALS.key_id].filter(value => text.includes(value));

test('a machine with no remote.json is not enrolled, and looking creates nothing', t => {
  const root = dataRoot(t);

  assert.equal(readCredentials(root), null);
  assert.deepEqual(enrollment(root), { enrolled: false });
  assert.equal(existsSync(join(root, 'runtime')), false);
});

test('provisioned credentials read back, and none of them shows in JSON or inspection', t => {
  const root = dataRoot(t);
  provision(root);

  const credentials = readCredentials(root);

  assert.equal(credentials.installationId, TEST_CREDENTIALS.installation_id);
  assert.equal(credentials.keyId, TEST_CREDENTIALS.key_id);
  assert.equal(credentials.secret, TEST_CREDENTIALS.secret);
  assert.equal(credentials.baseUrl, 'https://api.example.test');
  assert.deepEqual(secretsIn(JSON.stringify(credentials)), []);
  assert.deepEqual(secretsIn(inspect(credentials, { showHidden: true, depth: 5 })), []);
  assert.deepEqual(enrollment(root), { enrolled: true, sendsTo: 'https://api.example.test' });
});

test('without a base_url the server is the live one', t => {
  const root = dataRoot(t);
  const { base_url, ...withoutBase } = TEST_CREDENTIALS;
  provision(root, withoutBase);

  assert.equal(DEFAULT_BASE_URL, 'https://api.hobkin.dev');
  assert.equal(readCredentials(root).baseUrl, DEFAULT_BASE_URL);
});

test('a remote.json others can read is refused, and so is one that is not a plain file', t => {
  const root = dataRoot(t);
  const file = provision(root);
  chmodSync(file, 0o644);

  assert.throws(() => readCredentials(root), /0600/);
  assert.equal(enrollment(root).enrolled, false);
  assert.match(enrollment(root).problem, /0600/);

  rmSync(file);
  const elsewhere = join(root, 'elsewhere.json');
  writeFileSync(elsewhere, JSON.stringify(TEST_CREDENTIALS), { mode: 0o600 });
  symlinkSync(elsewhere, file);
  assert.throws(() => readCredentials(root), /regular file/);
});

test('malformed credentials are refused, and no error repeats what the file holds', t => {
  const root = dataRoot(t);
  const broken = [
    `{"secret":"${TEST_CREDENTIALS.secret}", oops`,
    { ...TEST_CREDENTIALS, installation_id: 'AAAAAAAA-1111-4111-8111-111111111111' },
    { ...TEST_CREDENTIALS, key_id: 'not-a-uuid' },
    { ...TEST_CREDENTIALS, secret: TEST_CREDENTIALS.secret.slice(2) },
    { ...TEST_CREDENTIALS, secret: TEST_CREDENTIALS.secret.toUpperCase() },
    { ...TEST_CREDENTIALS, extra: true },
    { installation_id: TEST_CREDENTIALS.installation_id, key_id: TEST_CREDENTIALS.key_id },
    [],
  ];
  for (const value of broken) {
    provision(root, value);
    assert.throws(() => readCredentials(root), error => /remote\.json/.test(error.message) && !secretsIn(error.message).length
      && !error.message.includes(TEST_CREDENTIALS.secret.slice(2)) && !error.message.includes('not-a-uuid'));
  }
});

test('HTTPS is required, except plain HTTP on this machine', () => {
  for (const [given, origin] of [
    ['https://api.example.test', 'https://api.example.test'],
    ['https://api.example.test/', 'https://api.example.test'],
    ['https://api.example.test:8443', 'https://api.example.test:8443'],
    ['http://127.0.0.1:3100', 'http://127.0.0.1:3100'],
    ['http://127.8.9.10:3100/', 'http://127.8.9.10:3100'],
    ['http://localhost:3100', 'http://localhost:3100'],
    ['http://[::1]:3100', 'http://[::1]:3100'],
  ]) assert.equal(checkBaseUrl(given), origin);

  for (const refused of [
    'http://api.example.test',
    'http://192.168.1.20:3100',
    'http://127.0.0.1.example.test',
    'https://user:pass@api.example.test',
    'https://api.example.test/hobkin',
    'https://api.example.test/?key=1',
    'https://api.example.test/#x',
    'ftp://api.example.test',
    'not a url',
    42,
  ]) assert.throws(() => checkBaseUrl(refused), /base_url/);
});

test('an insecure base_url keeps the machine unenrolled', t => {
  const root = dataRoot(t);
  provision(root, { ...TEST_CREDENTIALS, base_url: 'http://api.example.test' });

  assert.throws(() => readCredentials(root), /HTTPS/);
  assert.equal(enrollment(root).enrolled, false);
  assert.equal(credentialsFile(root), join(root, 'runtime', 'remote.json'));
});

test('attemptEnroll cancels non-201 response bodies and parses delta-seconds and HTTP-date Retry-After', async t => {
  const root = dataRoot(t);
  const now = Date.parse('2026-11-03T12:00:00Z');
  let cancelled = 0;

  const makeResponse = (status, retryAfter) => ({
    status,
    headers: new Headers(retryAfter ? { 'retry-after': retryAfter } : {}),
    body: {
      cancel: async () => {
        cancelled += 1;
      },
    },
    json: async () => {
      throw Error('non-201 body should not be parsed as JSON');
    },
  });

  const delta = await attemptEnroll(root, {
    now: () => now,
    fetch: async () => makeResponse(429, '120'),
  });
  assert.deepEqual(delta, { ok: false, enrolled: false, status: 429, retryable: true, retryAfterMs: 120000 });
  assert.equal(cancelled, 1, 'non-201 response body is cancelled');

  const httpDate = new Date(now + 90000).toUTCString();
  const dateResult = await attemptEnroll(root, {
    now: () => now,
    fetch: async () => makeResponse(503, httpDate),
  });
  assert.deepEqual(dateResult, { ok: false, enrolled: false, status: 503, retryable: true, retryAfterMs: 90000 });
  assert.equal(cancelled, 2);

  const clientErr = await attemptEnroll(root, {
    now: () => now,
    fetch: async () => makeResponse(403, null),
  });
  assert.deepEqual(clientErr, { ok: false, enrolled: false, status: 403, retryable: false, retryAfterMs: null });
  assert.equal(cancelled, 3);
  assert.equal(parseRetryAfterMs('45', now), 45000);
  assert.equal(parseRetryAfterMs(httpDate, now), 90000);
  assert.equal(parseRetryAfterMs('', now), null);
});

test('enroll respects signal and re-checks shouldContinue before writing runtime/remote.json', async t => {
  const root = dataRoot(t);
  let allowed = true;
  const gate = Promise.withResolvers();
  let seenSignal = null;

  const racing = enroll(root, {
    shouldContinue: () => allowed,
    fetch: async (_url, init) => {
      seenSignal = init.signal;
      await gate.promise;
      return new Response(JSON.stringify({
        installation_id: TEST_CREDENTIALS.installation_id,
        key_id: TEST_CREDENTIALS.key_id,
        secret: TEST_CREDENTIALS.secret,
      }), { status: 201, headers: { 'content-type': 'application/json' } });
    },
  });

  // Opt out while the 201 response is still in flight.
  allowed = false;
  gate.resolve();
  assert.equal(await racing, false, 'returns false when opted out mid-flight');
  assert.equal(existsSync(credentialsFile(root)), false, 'never writes runtime/remote.json after opt-out');
  assert.ok(seenSignal);

  // An aborted signal stops the request before fetch even runs.
  const controller = new AbortController();
  controller.abort();
  let fetched = 0;
  const aborted = await attemptEnroll(root, {
    signal: controller.signal,
    fetch: async () => {
      fetched += 1;
      return new Response(null, { status: 201 });
    },
  });
  assert.equal(aborted.aborted, true);
  assert.equal(fetched, 0);
  assert.equal(existsSync(credentialsFile(root)), false);
});
