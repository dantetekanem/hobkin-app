import { removeAfterTests } from './helpers/fixture-home.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinApplication } from '../src/cli/application.mjs';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { openPiSession } from '../src/cli/pi-session.mjs';
import { dialog, fakePiRpc } from './helpers/fake-rpc-pi.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const launcher = { command: ['my-pi-launcher', 'pi'], env: { EXAMPLE_MODE: '1' }, managedExtensions: true };

function fixture(t, withLauncher, more = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-launcher-app-')));
  removeAfterTests(root);
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main = { cwd: root, model: 'fixture/local', effort: 'medium' };
  if (withLauncher) config.launcher = launcher;
  atomicJson(join(root, 'config.json'), { ...config, ...more });
  const schedule = {
    id: 'email', title: 'Email follow-up', enabled: false, window: { start: '09:00', end: '10:00', everyMinutes: 60 },
    timezone: 'UTC', cwd: root, harness: 'pi', model: 'fixture/local', effort: 'high', context: [],
  };
  writeFileSync(join(root, 'routines/daily/email.md'), `---\n${JSON.stringify(schedule)}\n---\nCheck fixture only.\n`);
  const requests = [];
  const runHarness = async request => {
    requests.push(request);
    return { status: 'completed', text: 'Nothing new', sessionId: request.id, freshSession: true, cost: null };
  };
  return { root, requests, runHarness };
}

test('with a launcher the main chat is an RPC child and a schedule it starts runs its job through the same launcher', async t => {
  const h = fixture(t, true);
  const pi = fakePiRpc();
  const app = await HobkinApplication.open(h.root, {
    now: () => new Date('2026-04-27T23:00:00Z'),
    intervalMs: 60000,
    runHarness: h.runHarness,
    createMain: options => openPiSession(options, { spawnProcess: pi.spawnProcess, graceMs: 50 }),
  });
  t.after(() => app.close());
  assert.equal(pi.spawned.length, 1);
  assert.equal(pi.spawned[0].command, 'my-pi-launcher');
  assert.deepEqual(app.snapshot.main, { harness: 'pi', model: 'fixture/local', effort: 'medium' });

  const id = dialog(pi.children[0], {
    method: 'input',
    title: 'hobkin/bridge',
    placeholder: JSON.stringify({ op: 'tool', name: 'run_routine', id: 'call-1', params: { routineId: 'email' } }),
  });
  while (!pi.received.some(record => record.id === id)) await new Promise(resolve => setImmediate(resolve));
  const answer = JSON.parse(pi.received.find(record => record.id === id).value);
  assert.equal(answer.ok, true);
  assert.equal(answer.result.details.status, 'running');
  await app.runtime.idle();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0].launcher, launcher);
  assert.equal(h.requests[0].harness, 'pi');
  assert.equal(h.requests[0].model, 'fixture/local');
  assert.equal(h.requests[0].effort, 'high');

  pi.children[0].exit(3, 'my-pi-launcher: session ended');
  while (!app.runtime.mainFault) await new Promise(resolve => setImmediate(resolve));
  await app.refresh();
  assert.match(app.snapshot.error, /^Main chat stopped: .*session ended.* Your next message opens it again; scheduled checks keep running\.$/);
  assert.equal(app.snapshot.connection, 'connected');
  assert.equal((await app.runner.trigger('email', 'request-2')).status, 'running');
  await app.runtime.idle();
  assert.equal(h.requests.length, 2, 'a schedule still runs after the chat stopped');

  const conversation = (await app.runtime.state()).main;
  await app.send('are you there?');
  await app.runtime.idle();
  assert.equal(pi.spawned.length, 2, 'the next message opened the chat again');
  assert.deepEqual((await app.runtime.state()).main, conversation, 'in the same conversation');
  await app.refresh();
  assert.equal(app.snapshot.error ?? null, null);
  assert.match(app.runtime.messages().at(-1).content[0].text, /^Reply: .*are you there\?$/);
});

test('with a launcher each run is handed the tools the user leaves out there, for hobkin to leave out by its kind', async t => {
  const excluded = { main: ['delegate_task'], routine: ['delegate_task', 'queue_*'] };
  const h = fixture(t, true, { launcherExcludeTools: excluded });
  const pi = fakePiRpc();
  const app = await HobkinApplication.open(h.root, {
    now: () => new Date('2026-04-27T23:00:00Z'),
    intervalMs: 60000,
    runHarness: h.runHarness,
    createMain: options => openPiSession(options, { spawnProcess: pi.spawnProcess, graceMs: 50 }),
  });
  t.after(() => app.close());
  assert.equal((await app.runner.trigger('email', 'request-1')).status, 'running');
  await app.runtime.idle();
  assert.deepEqual(h.requests[0].launcher, launcher);
  assert.deepEqual(h.requests[0].launcherExcludeTools, excluded);
});

test("with a launcher hobkin does not copy Pi's AGENTS.md into Your directions, since Pi loads that file into every run itself", async t => {
  const h = fixture(t, true);
  const agentDir = join(h.root, 'pi-agent');
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, 'AGENTS.md'), '# Pi\n\n- Prove claims.\n');
  const pi = fakePiRpc();
  const app = await HobkinApplication.open(h.root, {
    now: () => new Date('2026-04-27T23:00:00Z'),
    intervalMs: 60000,
    runHarness: h.runHarness,
    piAgentDir: agentDir,
    createMain: options => openPiSession(options, { spawnProcess: pi.spawnProcess, graceMs: 50 }),
  });
  t.after(() => app.close());
  assert.equal(app.piDirections, null);
  assert.equal(h.requests.some(request => request.purpose === 'pi-directions'), false);
});

test('closing the application quits a main Pi that does not answer its stop', { timeout: 10000 }, async t => {
  const h = fixture(t, true);
  const pi = fakePiRpc({ script: { abort: () => {} } });
  const app = await HobkinApplication.open(h.root, {
    now: () => new Date('2026-04-27T23:00:00Z'),
    intervalMs: 60000,
    runHarness: h.runHarness,
    createMain: options => openPiSession(options, { spawnProcess: pi.spawnProcess, graceMs: 50 }),
  });
  const quits = [];
  const quit = app.runtime.quitMain?.bind(app.runtime);
  app.runtime.quitMain = () => { quits.push('quit'); return quit(); };
  await app.close();
  assert.ok(quits.length >= 1, 'the application quits the main chat through the runtime');
  assert.ok(pi.children[0].signals.includes('SIGTERM'), 'the unanswered stop ended the process');
});

test('without a launcher the main chat stays in process and job requests are exactly as before', async t => {
  const h = fixture(t, false);
  const fake = fakePi(h.root);
  const app = await HobkinApplication.open(h.root, {
    now: () => new Date('2026-04-27T23:00:00Z'),
    intervalMs: 60000,
    runHarness: h.runHarness,
    createMain: fake.createMain,
  });
  t.after(() => app.close());
  assert.equal(fake.opened.length, 1, 'the SDK session opened in this process');
  assert.equal((await app.runner.trigger('email', 'request-1')).status, 'running');
  await app.runtime.idle();
  assert.equal(h.requests.length, 1);
  assert.equal('launcher' in h.requests[0], false);
});
