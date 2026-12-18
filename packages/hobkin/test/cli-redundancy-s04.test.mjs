import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { adoptedSession, migrationRecord, resolveDataRoot } from '../src/cli/migration/admission.mjs';
import { importStates } from '../src/cli/migration/state.mjs';
import { pinSession, pinSessionWithBytes } from '../src/cli/migration/ownership.mjs';
import { gatherPrivateMaterial, gatherSharedMaterial } from '../src/cli/dream/gather.mjs';
import { readDreamSettings } from '../src/cli/dream/config.mjs';
import { canDeliverRecalibration } from '../src/cli/dream/recalibration.mjs';
import { DreamStepQueue } from '../src/cli/dream/step-queue.mjs';
import { readOperatorDream } from '../src/cli/dream/operator-config.mjs';
import { telemetryView } from '../src/cli/telemetry/views.mjs';
import { sendTelemetry } from '../src/cli/telemetry/sender.mjs';
import { initialize, setFeedback, setTelemetryUpload } from '../src/cli/config.mjs';
import { deleteFeedback, draftFromChat, outboxFolder, sendApproved } from '../src/cli/feedback/outbox.mjs';
import { redact } from '../src/cli/feedback/draft.mjs';
import { saysBadWork } from '../src/cli/learning/judge.mjs';
import { learningNote, noteInContext } from '../src/cli/learning/note.mjs';
import { learningView } from '../src/cli/learning/commands.mjs';
import { parseDot } from '../src/cli/proof/values.mjs';
import { toUnicode } from '../src/cli/proof/spec.mjs';
import { proofFrom, readToolbox } from '../src/cli/proof/tlaps.mjs';
import { readSany } from '../src/cli/proof/sany.mjs';
import { askCancel, poolFolder, readJobs, writeJob } from '../src/cli/pool/jobs.mjs';
import { tickPool } from '../src/cli/pool/coordinator.mjs';
import { experimentGitIdentity, makeBundle } from '../src/cli/pool/source.mjs';
import { encodeRequest, PROTOCOL, readRequest, sha256 } from '../src/cli/pool/protocol.mjs';
import { occupiedCountsOf, place } from '../src/cli/pool/placement.mjs';
import { capabilitiesOf, detectTools } from '../src/cli/pool/worker-home.mjs';
import { listMachines, poolMachine } from '../src/cli/pool/machines.mjs';
import { systemPrompt } from '../src/cli/ludicrous/prompts.mjs';
import { planningTasks } from '../src/cli/ludicrous/planning.mjs';
import { lastError } from '../src/cli/ludicrous/agents.mjs';
import { packetAt } from '../src/cli/ludicrous/packet-scope.mjs';
import { checkoutTip } from '../src/cli/ludicrous/control-checkout.mjs';

function tempDir(t, prefix = 'hobkin-s04-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function initGitRepo(dir) {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' },
  }).trim();
  git('init', '-b', 'main');
  return git;
}

function spyJsonParse(fn) {
  const orig = JSON.parse;
  const inputs = [];
  JSON.parse = (text, ...rest) => {
    inputs.push(String(text));
    return orig(text, ...rest);
  };
  const restore = () => { JSON.parse = orig; };
  try {
    const result = fn(inputs);
    if (result && typeof result.then === 'function') return result.finally(restore);
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

test('s04-01: resolveDataRoot caches verified migrated home by stat tuples and adoptedSession reads index once', t => {
  const base = tempDir(t);
  const root = join(base, 'home');
  const legacyControl = join(base, 'legacy');
  const migId = '11111111-1111-4111-8111-111111111111';
  const relative = `migration/${migId}/data`;
  const dataRoot = join(root, relative);
  mkdirSync(join(dataRoot, 'imported', 'sessions'), { recursive: true, mode: 0o700 });
  mkdirSync(legacyControl, { recursive: true, mode: 0o700 });
  for (const d of [root, join(root, 'migration'), join(root, 'migration', migId), dataRoot, join(dataRoot, 'imported'), join(dataRoot, 'imported', 'sessions'), legacyControl]) {
    chmodSync(d, 0o700);
  }

  const fingerprint = 'f'.repeat(64);
  const mainSha = 'c'.repeat(64);
  const indexBytes = Buffer.from(JSON.stringify({
    main: { sessionId: 'sess-1', sha256: mainSha, path: 'sessions/main.jsonl' },
  }));
  const indexSha = createHash('sha256').update(indexBytes).digest('hex');
  writeFileSync(join(dataRoot, 'imported', 'sessions', 'index.json'), indexBytes, { mode: 0o600 });

  const legacyMigration = { id: migId, destination: root, fingerprint };
  writeFileSync(join(legacyControl, 'fence.json'), JSON.stringify({ version: 1, ...legacyMigration }), { mode: 0o600 });

  const validationBody = {
    errors: [],
    ownership: { shutdownReceipt: 'rcpt-1', main: { sessionId: 'sess-1', sha256: mainSha } },
    artifacts: [{ path: 'imported/sessions/index.json', sha256: indexSha }],
    legacyFence: { controlRoot: legacyControl, migration: legacyMigration },
  };
  const validationId = createHash('sha256').update(JSON.stringify(validationBody)).digest('hex');
  const active = { version: 2, directory: relative, migrationId: migId, fingerprint, validationId };
  writeFileSync(join(root, 'active.json'), JSON.stringify(active), { mode: 0o600 });
  writeFileSync(join(root, 'migration', 'journal.json'), JSON.stringify({
    version: 1,
    id: migId,
    phase: 'verified',
    manifest: { fingerprint, files: [] },
    activation: active,
    validation: { id: validationId, ...validationBody },
    fence: { validationId, shutdownReceipt: 'rcpt-1' },
  }), { mode: 0o600 });

  // Cold call parses journal, active, and fence (3 JSON.parse calls).
  spyJsonParse(inputs => {
    assert.equal(resolveDataRoot(root), dataRoot);
    assert.equal(inputs.length, 3, 'cold resolveDataRoot should parse journal, active, and fence once');
  });

  // 10 warm calls hit the stat-tuple cache with 0 JSON.parse calls.
  spyJsonParse(inputs => {
    for (let i = 0; i < 10; i += 1) assert.equal(resolveDataRoot(root), dataRoot);
    assert.equal(inputs.length, 0, 'warm resolveDataRoot should perform 0 JSON.parse calls');
    const rec = migrationRecord(root);
    rec.phase = 'mutated';
    assert.equal(migrationRecord(root).phase, 'verified');
    assert.equal(inputs.length, 0);
  });

  // adoptedSession reads & parses index.json once (0 journal re-parses + 1 index parse).
  spyJsonParse(inputs => {
    const adopted = adoptedSession(root);
    assert.equal(adopted.sessionId, 'sess-1');
    assert.equal(inputs.length, 1, 'adoptedSession should parse index.json once');
  });

  // Mutating active.json invalidates immediately.
  writeFileSync(join(root, 'active.json'), JSON.stringify({ ...active, validationId: '0'.repeat(64) }), { mode: 0o600 });
  assert.throws(() => resolveDataRoot(root), /identity does not match/i);
});

test('s04-04, s04-05, s04-06, s04-22, s04-32: dream gather, recalibration clock short-circuit, step-queue observe, operator-config', t => {
  const root = tempDir(t);
  initialize(root, { cwd: root });
  mkdirSync(join(root, 'reports'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'runtime', 'events'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'memories'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'memories', 'sample.md'), `---\n${JSON.stringify({ name: 'sample', kind: 'user', description: 'Lives in London', addedAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', author: 'user', source: 'chat' })}\n---\nLives in London.\n`, { mode: 0o600 });

  const baseMs = Date.parse('2026-11-10T12:00:00Z');
  const monthLines = [
    JSON.stringify({ event_id: 'e1', at: '2026-11-10T10:00:00Z', type: 'user_seen', awayMs: 60000 }),
    JSON.stringify({ event_id: 'e2', at: '2026-11-10T11:00:00Z', type: 'decision_filed', id: 'd1', level: 'normal' }),
  ];
  writeFileSync(join(root, 'runtime', 'events', '2026-11.jsonl'), `${monthLines.join('\n')}\n`, { mode: 0o600 });

  for (let i = 0; i < 65; i += 1) {
    const id = `rep-${String(i).padStart(3, '0')}`;
    const isPriv = i >= 40;
    const at = new Date(baseMs - (65 - i) * 60000).toISOString();
    writeFileSync(join(root, 'reports', `${id}.md`), `---\nid: ${id}\nscheduleId: sched-${i}\ntitle: Report ${i}\ncategory: ${isPriv ? 'finances' : 'general'}\nat: ${at}\n---\nBody ${i}\n`, { mode: 0o600 });
  }

  // s04-04: gatherPrivateMaterial filters+slices to 20 before summarizing.
  const baseSettings = readDreamSettings(root);
  const settings = { ...baseSettings, sources: { ...baseSettings.sources, privateMemories: true } };
  const listedReports = Array.from({ length: 65 }, (_, i) => ({
    id: `rep-${String(i).padStart(3, '0')}`,
    scheduleId: `sched-${i}`,
    title: `Report ${i}`,
    category: i >= 40 ? 'finances' : 'general',
    at: new Date(baseMs - (65 - i) * 60000).toISOString(),
  }));
  const priv = gatherPrivateMaterial(root, { settings, now: baseMs, sinceMs: 0, listedReports });
  assert.equal(priv.payload.privateReports.length, 20);
  assert.ok(priv.payload.privateReports.every(r => r.category === 'finances'));
  assert.equal(priv.payload.privateReports[0].id, 'rep-045');
  assert.equal(priv.payload.privateReports[19].id, 'rep-064');

  // s04-05: standalone memory/autonomy telemetryView parses 0 event lines.
  spyJsonParse(inputs => {
    const memView = telemetryView(root, 'memory', { days: 7, now: baseMs });
    const autoView = telemetryView(root, 'autonomy', { days: 7, now: baseMs });
    assert.equal(memView.unused.length, 1);
    assert.ok(autoView);
    const eventParses = inputs.filter(s => s.includes('"event_id"')).length;
    assert.equal(eventParses, 0, 'memory and autonomy views should parse 0 event lines');
  });

  // s04-05: gatherSharedMaterial parses the 2 event lines once total (not 8x = 16).
  spyJsonParse(inputs => {
    const shared = gatherSharedMaterial(root, { settings, listedReports, now: baseMs, sinceMs: 0, days: 7 });
    assert.equal(shared.payload.memories.length, 1);
    const eventParses = inputs.filter(s => s.includes('"event_id"')).length;
    assert.equal(eventParses, 2, `expected 2 event-line parses (1 pass over 2 events), got ${eventParses}`);
  });

  // s04-06: canDeliverRecalibration short-circuits at 02:00 local with 0 JSON parses.
  spyJsonParse(inputs => {
    const night = new Date(2026, 10, 10, 2, 0, 0).getTime();
    assert.equal(canDeliverRecalibration(root, { presence: null, now: night }), false);
    assert.equal(inputs.length, 0, 'overnight recalibration check should not parse ui-settings or events');
  });

  // s04-22: DreamStepQueue.observe skips loadConfig when all reports are already considered.
  const queue = new DreamStepQueue(root, { runStep: async () => ({ candidates: [] }) });
  const reports = [{ id: 'r1', at: '2026-11-10T10:00:00Z' }];
  queue.observe(reports);
  spyJsonParse(inputs => {
    for (let i = 0; i < 10; i += 1) queue.observe(reports);
    assert.equal(inputs.length, 0, 'steady-state DreamStepQueue.observe should not parse config.json');
  });

  // s04-32: readOperatorDream parses config.json once (and reads once via single fd).
  spyJsonParse(inputs => {
    const opDream = readOperatorDream(root);
    assert.equal(typeof opDream.revision, 'string');
    const configParses = inputs.filter(s => s.includes('"initializedAt"')).length;
    assert.equal(configParses, 1, `expected 1 config.json parse in readOperatorDream, got ${configParses}`);
  });
});

test('s04-07, s04-08, s04-09, s04-10, s04-11, s04-12, s04-29: pool jobs, idle tickPool, bundle buffer, readRequest, placement, worker-home, machines', async t => {
  const root = tempDir(t);
  const pool = poolFolder(root);
  mkdirSync(join(pool, 'jobs', 'done'), { recursive: true, mode: 0o700 });
  writeFileSync(join(pool, 'machines.json'), JSON.stringify({
    studio: { name: 'studio', link: { kind: 'ssh', destination: 'studio' }, workerId: '11111111-1111-1111-1111-111111111111', token: 'a'.repeat(64), slots: 2, tools: ['git'], pairedAt: '2026-11-01T00:00:00Z', revokedAt: null },
    mini: { name: 'mini', link: { kind: 'ssh', destination: 'mini' }, workerId: '22222222-2222-2222-2222-222222222222', token: 'b'.repeat(64), slots: 1, tools: ['git'], pairedAt: '2026-11-01T00:00:00Z', revokedAt: null },
  }), { mode: 0o600 });

  for (let i = 0; i < 15; i += 1) {
    const id = `job-${i.toString(16).padStart(12, '0')}`;
    writeJob(root, { id, title: `Job ${i}`, state: 'finished', toldAt: '2026-11-01T00:00:00Z', createdAt: `2026-11-01T00:${String(i).padStart(2, '0')}:00Z`, machine: 'studio', cancel: null });
  }
  const activeId = 'job-ffffffffffff';
  writeJob(root, { id: activeId, title: 'Active', state: 'running', createdAt: '2026-11-01T01:00:00Z', machine: 'studio', cancel: null });
  askCancel(root, activeId, Date.parse('2026-11-01T01:01:00Z'));

  // s04-07: readJobs parses 16 jobs + 1 cancel = 17 JSON.parse calls (NOT 32+ double-reads).
  spyJsonParse(inputs => {
    const allJobs = readJobs(root);
    assert.equal(allJobs.length, 16);
    assert.equal(allJobs.find(j => j.id === activeId).cancel.state, 'pending');
    assert.equal(inputs.length, 17, `expected 17 JSON.parse calls (16 jobs + 1 cancel), got ${inputs.length}`);
  });

  // s04-08: idle tickPool performs 0 JSON.parse calls and 0 lock acquisitions; held lock still returns null.
  writeJob(root, { id: activeId, title: 'Active', state: 'finished', toldAt: '2026-11-01T01:02:00Z', createdAt: '2026-11-01T01:00:00Z', machine: 'studio', cancel: null });
  rmSync(join(pool, 'cancel'), { recursive: true, force: true });
  await spyJsonParse(async inputs => {
    const idleResult = await tickPool({ root });
    assert.deepEqual(idleResult, { visited: [], sent: [], ended: [] });
    assert.equal(inputs.length, 0, 'idle tickPool should not parse machines/contact/coordinator JSON');
  });
  const release = await lockfile.lock(pool, { lockfilePath: join(pool, 'tick.lock'), realpath: false, retries: 0 });
  try {
    assert.equal(await tickPool({ root }), null);
  } finally {
    await release();
  }

  // s04-09 & s04-29: makeBundle returns buffer + experimentGitIdentity works on branch & detached HEAD.
  const repo = tempDir(t, 'hobkin-s04-git-');
  const git = initGitRepo(repo);
  writeFileSync(join(repo, 'a.txt'), 'hello\n');
  git('add', '.');
  git('commit', '-m', 'init');
  const head = git('rev-parse', 'HEAD');
  assert.equal(experimentGitIdentity(repo)[2], 'refs/heads/main');
  const bundle = await makeBundle({ top: repo, revision: head });
  try {
    assert.ok(Buffer.isBuffer(bundle.buffer));
    assert.equal(bundle.buffer.length, bundle.bytes);
    assert.equal(sha256(bundle.buffer), bundle.sha256);
    assert.ok(bundle.buffer.equals(fs.readFileSync(bundle.file)));
  } finally {
    bundle.cleanup();
  }
  git('checkout', '--detach', head);
  assert.equal(experimentGitIdentity(repo)[2], 'HEAD');

  // s04-10: readRequest scans header with 1 Buffer.concat + 1 final Buffer.concat (not O(K^2)).
  const payload = Buffer.from('source-bytes-'.repeat(500));
  const rawReq = encodeRequest({
    v: PROTOCOL,
    op: 'accept',
    coordinator: { id: '11111111-1111-1111-1111-111111111111', token: 'a'.repeat(64) },
    job: { id: 'job-0123456789ab', title: 'Test', brief: 'Do work', tools: [], revision: head },
    source: { bytes: payload.length, sha256: sha256(payload) },
  }, payload);
  const pieces = [];
  for (let i = 0; i < rawReq.length; i += 25) pieces.push(rawReq.subarray(i, i + 25));
  const origConcat = Buffer.concat;
  let concats = 0;
  Buffer.concat = (...args) => { concats += 1; return origConcat(...args); };
  try {
    const parsed = await readRequest((async function* () { for (const p of pieces) yield p; })());
    assert.equal(parsed.header.op, 'accept');
    assert.ok(parsed.source.equals(payload));
    assert.equal(concats, 2, `expected 2 Buffer.concat calls (1 for header + 1 for final payload), got ${concats}`);
  } finally {
    Buffer.concat = origConcat;
  }

  // s04-11: placement with occupiedCounts matches baseline.
  const machinesObj = {
    a: { name: 'a', slots: 2, tools: ['git'] },
    b: { name: 'b', slots: 2, tools: ['git'] },
  };
  const runningJobs = [{ machine: 'a', state: 'running' }];
  const counts = occupiedCountsOf(runningJobs);
  assert.deepEqual(place({ tools: ['git'] }, machinesObj, runningJobs, { occupiedCounts: counts }), { kind: 'send', machine: 'b' });

  // s04-12: capabilitiesOf memoizes pinnedSdkInstalled (0 package.json parses on repeat calls).
  capabilitiesOf({ profiles: 'sdk' });
  spyJsonParse(inputs => {
    for (let i = 0; i < 5; i += 1) capabilitiesOf({ profiles: 'sdk' });
    assert.equal(inputs.length, 0, 'capabilitiesOf should memoize pinnedSdkInstalled');
  });
  assert.deepEqual(detectTools({ PATH: '/usr/bin:/usr/bin:/usr/bin:/bin:/bin' }), detectTools({ PATH: '/usr/bin:/bin' }));

  // s04-29: listMachines + poolMachine.
  assert.equal(listMachines(root).length, 2);
  assert.equal(poolMachine(root, 'studio').name, 'studio');
  assert.equal(poolMachine(root, 'missing'), null);
});

test('s04-13, s04-18, s04-19, s04-20, s04-25, s04-31, s04-33, s04-34: telemetry, feedback, migration, learning, proof', async t => {
  const root = tempDir(t);
  initialize(root, { cwd: root });
  mkdirSync(join(root, 'runtime', 'events'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'telemetry'), { recursive: true, mode: 0o700 });
  setTelemetryUpload(root, true);
  writeFileSync(join(root, 'runtime', 'remote.json'), JSON.stringify({
    base_url: 'https://telemetry.example.test',
    installation_id: '11111111-1111-4111-8111-111111111111',
    key_id: '22222222-2222-4222-8222-222222222222',
    secret: 'a'.repeat(64),
  }), { mode: 0o600 });
  writeFileSync(join(root, 'telemetry', 'state.json'), JSON.stringify({
    version: 1,
    cursor: { file: '2026-11.jsonl', offset: 0 },
    salt: 'b'.repeat(64),
  }), { mode: 0o600 });

  const month1Lines = Array.from({ length: 105 }, (_, i) => JSON.stringify({
    event_id: `ev-${i}`,
    at: `2026-11-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
    type: 'tab_opened',
    tab: 'work',
  }));
  month1Lines.splice(5, 0, month1Lines[4]);
  writeFileSync(join(root, 'runtime', 'events', '2026-11.jsonl'), `${month1Lines.join('\n')}\n`, { mode: 0o600 });
  writeFileSync(join(root, 'runtime', 'events', '2026-12.jsonl'), `${JSON.stringify({ event_id: 'dec-1', at: '2026-12-01T00:00:00Z', type: 'tab_opened', tab: 'work' })}\n`, { mode: 0o600 });

  const sentBodies = [];
  const origStringify = JSON.stringify;
  let stringifies = 0;
  JSON.stringify = (...args) => { stringifies += 1; return origStringify(...args); };
  await spyJsonParse(async inputs => {
    try {
      const res = await sendTelemetry(root, {
        now: () => Date.parse('2026-11-02T00:00:00Z'),
        fetch: async (_url, init) => {
          sentBodies.push(init.body);
          return { ok: true, status: 200, json: async () => ({ accepted: 100 }), text: async () => '' };
        },
      });
      assert.equal(res.sent, 100);
      assert.ok(stringifies < 250, `expected O(K) JSON.stringify calls, got ${stringifies}`);
      assert.equal(inputs.some(s => s.includes('dec-1')), false, 'nextBatch generator should not read 2026-12.jsonl when 2026-11 fills the batch');
      const parsed = JSON.parse(sentBodies[0]);
      assert.equal(parsed.events.length, 100);
    } finally {
      JSON.stringify = origStringify;
    }
  });

  // s04-25: telemetryView('interruptions') formats localDay once per event, not O(D * E).
  const deskRoot = tempDir(t);
  mkdirSync(join(deskRoot, 'runtime', 'events'), { recursive: true, mode: 0o700 });
  const deskLines = Array.from({ length: 30 }, (_, i) => JSON.stringify({
    event_id: `d-${i}`,
    at: `2026-11-${String((i % 15) + 1).padStart(2, '0')}T12:00:00Z`,
    type: i % 3 === 0 ? 'desk_held' : i % 3 === 1 ? 'desk_posted' : 'digest_posted',
    level: 'normal',
    items: 2,
  }));
  writeFileSync(join(deskRoot, 'runtime', 'events', '2026-11.jsonl'), `${deskLines.join('\n')}\n`, { mode: 0o600 });
  const origLocaleDate = Date.prototype.toLocaleDateString;
  let localeCalls = 0;
  Date.prototype.toLocaleDateString = function (...args) {
    localeCalls += 1;
    return origLocaleDate.apply(this, args);
  };
  try {
    const view = telemetryView(deskRoot, 'interruptions', { days: 30, now: Date.parse('2026-11-20T00:00:00Z') });
    assert.equal(view.desk.held, 10);
    assert.equal(view.desk.interruptions, 10);
    assert.equal(view.desk.digests, 10);
    assert.equal(view.desk.digested, 20);
    assert.equal(localeCalls, 30, `expected 1 toLocaleDateString per event (30), got ${localeCalls}`);
  } finally {
    Date.prototype.toLocaleDateString = origLocaleDate;
  }

  // s04-18: feedback sendApproved & deleteFeedback do O(1) direct reads by UUID (not scanning all 25 drafts).
  const fbRoot = tempDir(t);
  initialize(fbRoot, { cwd: fbRoot });
  setFeedback(fbRoot, true);
  mkdirSync(join(fbRoot, 'runtime'), { recursive: true, mode: 0o700 });
  writeFileSync(join(fbRoot, 'runtime', 'remote.json'), JSON.stringify({
    base_url: 'https://feedback.example.test',
    installation_id: '11111111-1111-4111-8111-111111111111',
    key_id: '22222222-2222-4222-8222-222222222222',
    secret: 'a'.repeat(64),
  }), { mode: 0o600 });
  const drafts = [];
  mkdirSync(outboxFolder(fbRoot), { recursive: true, mode: 0o700 });
  for (let i = 0; i < 25; i += 1) {
    const d = draftFromChat(fbRoot, `Bug report ${i}`);
    writeFileSync(join(outboxFolder(fbRoot), `${d.id}.json`), JSON.stringify({
      version: 1,
      id: d.id,
      kind: 'chat',
      body: d.body,
      createdAt: '2026-11-01T00:00:00Z',
      approvedSha256: null,
      approvedAt: null,
      attempts: 0,
      nextAttemptAt: null,
      receipt: null,
      lastError: null,
    }), { mode: 0o600 });
    drafts.push(d);
  }
  const target = drafts[12];
  const receiptId = '33333333-3333-4333-8333-333333333333';
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ id: receiptId, deleted: true }),
    text: async () => JSON.stringify({ id: receiptId, deleted: true }),
  });
  await spyJsonParse(async inputs => {
    const sent = await sendApproved(fbRoot, { id: target.id, body: target.body, sha256: target.sha256 }, { fetch: mockFetch });
    assert.equal(sent.id, target.id);
    const reportParses = inputs.filter(s => s.includes('Bug report ')).length;
    assert.equal(reportParses, 2, `expected 2 parses (body + 1 direct outbox file out of 25), got ${reportParses}`);
  });
  await spyJsonParse(async inputs => {
    const deleted = await deleteFeedback(fbRoot, target.id, { fetch: mockFetch });
    assert.equal(deleted.deleted, target.id);
    const reportParses = inputs.filter(s => s.includes('Bug report ')).length;
    assert.equal(reportParses, 1, `expected 1 direct feedback record parse in deleteFeedback, got ${reportParses}`);
  });

  // s04-19 & s04-20: importStates/validateExperience linear indexing + pinSessionWithBytes matches pinSession.
  const evidence = [];
  for (let i = 0; i < 200; i += 1) {
    evidence.push({ id: `d-${i}`, kind: 'delivery', provider: 'p', taskId: `t${i}`, runId: `r${i}`, at: '2026-11-01T00:00:00Z', text: 'ok' });
    evidence.push({ id: `o-${i}`, kind: 'outcome', provider: 'p', taskId: `t${i}`, runId: `r${i}`, at: '2026-11-01T00:01:00Z', text: 'ok' });
  }
  const makeState = ev => ({
    version: 1,
    items: [],
    paused: [],
    experience: { version: 1, enabled: true, generation: 1, evidence: ev, questions: [], decisions: [], lessons: [], assessments: [], reviews: [] },
  });
  const okStateFile = join(root, 'state-ok.json');
  const badStateFile = join(root, 'state-bad.json');
  writeFileSync(okStateFile, JSON.stringify(makeState(evidence)), { mode: 0o600 });
  writeFileSync(badStateFile, JSON.stringify(makeState([{ id: 'o-bad', kind: 'outcome', provider: 'p', taskId: 'missing', runId: 'r', at: '2026-11-01T00:01:00Z', text: 'x' }])), { mode: 0o600 });
  const stubJournal = file => ({
    record: { phase: 'staged', manifest: { files: [{ category: 'state', origin: 'main', path: file, sha256: 'a'.repeat(64) }] } },
    verifyArchive() {},
    sourcePath() { return file; },
    writeData(rel) { return { path: rel }; },
  });
  assert.equal(importStates(stubJournal(okStateFile)).errors.length, 0);
  const badRes = importStates(stubJournal(badStateFile));
  assert.equal(badRes.errors.length, 1);
  assert.match(badRes.errors[0].problem, /no delivery/i);

  const sessFile = join(root, 'sess.jsonl');
  writeFileSync(sessFile, `${JSON.stringify({ type: 'session', version: 3, id: 's-123', cwd: root })}\n`, { mode: 0o600 });
  const pinned = pinSession(sessFile);
  const pinnedWithBytes = pinSessionWithBytes(sessFile);
  assert.deepEqual(pinnedWithBytes.pin, pinned);
  assert.equal(pinnedWithBytes.bytes.toString('utf8'), fs.readFileSync(sessFile, 'utf8'));

  // s04-31 & s04-33 & s04-34: proof parsers + feedback redact + learning helpers.
  const dot = parseDot('digraph G {\n1 [label="x = \\"a\\\\\\""];\n2 [label="y = 2"];\n1 -> 2 [label="Step"];\n}\nsubgraph cluster_legend {\n99 [label="ignored"];\n}');
  assert.equal(dot.nodes.length, 2);
  assert.equal(dot.edges.length, 1);
  assert.equal(toUnicode('a /\\ b => c =<<1>>'), 'a ∧ b ⇒ c =⟨1⟩');
  const blocks = readToolbox('@!!BEGIN\n@!!type:obligation\n@!!id:1\n@!!loc:2:1:2:10\n@!!status:proved\n@!!prover:zenon\n@!!END\n@!!BEGIN\n@!!type:obligation\n@!!id:2\n@!!loc:3:1:3:10\n@!!status:proved\n@!!prover:zenon\n@!!END\n');
  const tlaps = proofFrom(blocks, { source: 'THEOREM T == TRUE\n<1>1. TRUE\n  OBVIOUS\n<1>2. TRUE\n  OBVIOUS\n', exitCode: 0, strict: true });
  assert.equal(tlaps.proved, true);
  assert.equal(tlaps.obligations.length, 2);
  assert.equal(tlaps.obligations[0].id, '<1>1');
  const sanyErr = readSany('Parsing file Foo.tla\nEncountered "x" at line 5, column 1', 1);
  assert.equal(sanyErr.file, 'Foo.tla');
  assert.equal(sanyErr.line, 5);
  assert.equal(redact('/Users/alice/app/file.js', '/Users/alice'), '~/app/file.js');
  assert.equal(saysBadWork('This report is useless noise'), true);
  const note = learningNote({ lines: ['Keep it short'] });
  assert.equal(noteInContext([{ role: 'user', content: `${note}hello` }]), note);
  assert.match(learningView(root), /Learning is (on|off)/);
});

test('s04-14, s04-26: ludicrous prompt cache, planningTasks zero plan parses in drafts, lastError reverse scan, packetAt batching, checkoutTip', t => {
  // s04-26: systemPrompt caches via readVersioned.
  const firstPrompt = systemPrompt('ludicrous-planner');
  assert.ok(firstPrompt.length > 0);
  for (let i = 0; i < 5; i += 1) assert.equal(systemPrompt('ludicrous-planner'), firstPrompt);

  // s04-26: planningTasks in drafts step does 0 plan.json parses even when plan.json exists on disk.
  const workDir = tempDir(t);
  mkdirSync(join(workDir, '_specs', 'ludicrous'), { recursive: true });
  writeFileSync(join(workDir, '_specs', 'ludicrous', 'plan.json'), JSON.stringify({ areas: [{ id: 'foundation', name: 'Foundation' }] }));
  spyJsonParse(inputs => {
    const pt = planningTasks(workDir, { idea: 'Build something', name: 'App', tier: 30, step: 'drafts' });
    assert.equal(pt.tasks.length, 5);
    assert.equal(inputs.length, 0, 'planningTasks in drafts step should not parse plan.json');
  });

  // s04-26: lastError parses only the last matching assistant line in reverse.
  const sessFile = join(workDir, 'agent.jsonl');
  const noiseLines = Array.from({ length: 400 }, (_, i) => JSON.stringify({ type: 'tool', index: i, payload: 'data' }));
  noiseLines.push(JSON.stringify({ type: 'message', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Rate limit reached' } }));
  writeFileSync(sessFile, `${noiseLines.join('\n')}\n`);
  spyJsonParse(inputs => {
    assert.equal(lastError(sessFile), 'Rate limit reached');
    assert.equal(inputs.length, 1, `expected 1 JSON.parse in lastError reverse scan, got ${inputs.length}`);
  });

  // s04-14 & s04-03: packetAt batched UTF-8 blob reads + checkoutTip on branch vs detached HEAD.
  const repo = tempDir(t, 'hobkin-s04-packet-');
  const git = initGitRepo(repo);
  mkdirSync(join(repo, '_specs', 'ludicrous', 'trails', 'foundation'), { recursive: true });
  mkdirSync(join(repo, '_specs', 'ludicrous', 'trails', 'api'), { recursive: true });
  mkdirSync(join(repo, '_specs', 'foundation'), { recursive: true });
  mkdirSync(join(repo, '_specs', 'api'), { recursive: true });
  writeFileSync(join(repo, '_specs', 'ludicrous', 'plan.json'), JSON.stringify({
    areas: [
      { id: 'foundation', name: 'Foundation' },
      { id: 'api', name: 'API → Core', depends: ['foundation'] },
    ],
  }));
  writeFileSync(join(repo, '_specs', 'foundation', 'spec.md'), '# Foundation — résumé\n');
  writeFileSync(join(repo, '_specs', 'api', 'spec.md'), '# API — café → naïve\n');
  writeFileSync(join(repo, '_specs', 'ludicrous', 'trails', 'foundation', 'status.json'), JSON.stringify({ contracts: true }));
  writeFileSync(join(repo, '_specs', 'ludicrous', 'trails', 'api', 'queue.jsonl'), `${JSON.stringify({ id: 'api-01', title: 'Add route → v1', paths: ['src/api.js'] })}\n`);
  git('add', '.');
  git('commit', '-m', 'Add UTF-8 plan and packet');
  const rev = git('rev-parse', 'HEAD');

  assert.deepEqual(checkoutTip(repo), { branch: 'main', head: rev });
  const resolved = packetAt(repo, rev, 'api', 'api-01');
  assert.equal(resolved.packet.id, 'api-01');
  assert.equal(resolved.packet.title, 'Add route → v1');
  assert.equal(resolved.plan.areas.length, 2);

  git('checkout', '--detach', rev);
  assert.throws(() => checkoutTip(repo), /unavailable/);
});
