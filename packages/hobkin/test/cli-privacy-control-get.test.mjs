import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { initialize } from '../src/cli/config.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));

function files(root, directory = root) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    const path = join(directory, item.name);
    return item.isDirectory() ? files(root, path) : [relative(root, path)];
  }).sort();
}

function snapshot(root) {
  return Object.fromEntries(files(root).map(path => [path, readFileSync(join(root, path)).toString('base64')]));
}

test('public settings get projects local mirrors and privacy policy without exposing outbox or credentials', async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-privacy-control-get-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const home = join(directory, 'home');
  initialize(home, { cwd: directory });
  const configPath = join(home, 'config.json');
  const settingsPath = join(home, 'ui-settings.json');
  const config = JSON.parse(readFileSync(configPath));
  writeFileSync(configPath, JSON.stringify({ ...config, telemetryUpload: { enabled: true }, feedback: { enabled: true } }), { mode: 0o600 });
  writeFileSync(settingsPath, JSON.stringify({ usageEvents: false, feedback: false }), { mode: 0o600 });

  let transmissions = 0;
  const server = createServer((request, response) => {
    transmissions++;
    request.resume();
    response.writeHead(500).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const credential = {
    base_url: endpoint,
    installation_id: '11111111-2222-4333-8444-555555555555',
    key_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    secret: 'abcdef0123456789'.repeat(4),
  };
  const privateId = '12345678-90ab-4cde-8f01-234567890abc';
  const draftMarker = 'PRIVATE_SYNTHETIC_OUTBOX_DRAFT';
  const draftBody = JSON.stringify({ message: draftMarker });
  const outbox = join(home, 'feedback', 'outbox');
  mkdirSync(outbox, { recursive: true, mode: 0o700 });
  const draftPath = join(outbox, `${privateId}.json`);
  writeFileSync(draftPath, JSON.stringify({ version: 1, id: privateId, kind: 'chat', body: draftBody }), { mode: 0o600 });

  const invoke = (key, json = true) => {
    const args = [entry, 'settings', 'get', key, ...(json ? ['--json'] : []), '--home', home];
    const result = spawnSync(process.execPath, args, {
      cwd: directory, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, HOME: directory, HOBKIN_HOME: home },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout;
  };
  const assertPrivate = output => {
    for (const secret of [home, endpoint, credential.installation_id, credential.key_id, credential.secret, privateId, draftBody, draftMarker]) {
      assert.ok(!output.includes(secret), `public output disclosed ${secret}`);
    }
  };
  const assertControls = (enrollment, effective) => {
    for (const [key, source] of [['usageEvents', 'telemetry upload policy'], ['feedback', 'feedback outbox policy']]) {
      const raw = invoke(key);
      assertPrivate(raw);
      const result = JSON.parse(raw);
      assert.equal(result.status, 'saved');
      assert.equal(result.value, false);
      assert.deepEqual(result.configured, { source: 'local-mirror', value: false });
      assert.equal(result.canonical.source, source);
      assert.equal(result.canonical.value, true);
      assert.equal(result.canonical.policySource, 'configured');
      assert.equal(result.canonical.enrollment, enrollment);
      assert.equal(result.canonical.effective, effective);
      assert.deepEqual(result.effective, { status: 'not observed' });
      if (key === 'usageEvents') assert.match(result.canonical.note, /not server verification/);
      if (key === 'feedback') {
        assert.match(result.canonical.note, /never authorize submission/);
        assert.equal(result.canonical.outbox.status, 'local inventory');
        assert.deepEqual(result.canonical.outbox.counts, { draft: 1, waiting: 0, refused: 0, void: 0, sent: 0 });
      }
    }
  };

  let before = snapshot(home);
  assertControls('not-enrolled', 'not-enrolled');
  assert.deepEqual(snapshot(home), before);

  mkdirSync(join(home, 'runtime'), { recursive: true, mode: 0o700 });
  const remotePath = join(home, 'runtime', 'remote.json');
  writeFileSync(remotePath, JSON.stringify(credential), { mode: 0o600 });
  before = snapshot(home);
  assertControls('enrolled', 'eligible');
  const text = invoke('feedback', false);
  assertPrivate(text);
  assert.match(text, /feedback: saved false/);
  assert.match(text, /enrollment enrolled/);
  assert.match(text, /policy eligibility eligible/);
  assert.match(text, /"draft":1/);
  assert.deepEqual(snapshot(home), before);
  assert.equal(transmissions, 0);
});
